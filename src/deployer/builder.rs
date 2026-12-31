use std::fs;
use super::build_share::{ended_by_system, BuildShare};
use super::limits::{DeployClock, TimeLimit};
use std::path::{Path, PathBuf};
use crate::logs::Logs;

/// Recursively copy `src` into `dst`, overwriting same-named files but never deleting anything in `dst`.
/// The `.git` folder is skipped.
/// Merges a release into the app's folder, which the app's own code may have filled with
/// symlinks: see `fs_safe` for why this never follows one.
pub fn merge_copy_dir(src: &Path, dst: &Path) -> Result<(), String> {
    crate::fs_safe::copy_tree(src, dst, true)
}

pub fn switch_current(current_link: &Path, target_dir: &Path) {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let abs_link = if current_link.is_absolute() {
        current_link.to_path_buf()
    } else {
        let stripped = current_link.to_string_lossy();
        let clean = stripped.strip_prefix("./").or_else(|| stripped.strip_prefix(".\\")).unwrap_or(&stripped);
        cwd.join(clean)
    };
    let abs_target = std::fs::canonicalize(target_dir).unwrap_or_else(|_| {
        if target_dir.is_absolute() {
            target_dir.to_path_buf()
        } else {
            let stripped = target_dir.to_string_lossy();
            let clean = stripped.strip_prefix("./").or_else(|| stripped.strip_prefix(".\\")).unwrap_or(&stripped);
            cwd.join(clean)
        }
    });
    // Strip Windows \\?\ extended-length prefix if canonicalize added it, and ensure clean backslashes for cmd.exe
    #[cfg(windows)]
    let target_str = abs_target.to_string_lossy().replace('/', "\\").trim_start_matches(r"\\?\").to_string();
    #[cfg(windows)]
    let link_str = abs_link.to_string_lossy().replace('/', "\\").trim_start_matches(r"\\?\").to_string();

    if abs_link.exists() || fs::symlink_metadata(&abs_link).is_ok() {
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("cmd")
                .args(["/C", "rmdir", &link_str])
                .output();
        }
        let _ = fs::remove_file(&abs_link);
        let _ = fs::remove_dir_all(&abs_link);
    }
    #[cfg(windows)]
    {
        // Try mklink /J (NTFS junction, does not require admin rights) with absolute paths
        let out = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J", &link_str, &target_str])
            .output();
        if out.map(|o| !o.status.success()).unwrap_or(true) {
            let _ = std::os::windows::fs::symlink_dir(&abs_target, &abs_link);
        }
    }
    #[cfg(unix)]
    {
        let _ = std::os::unix::fs::symlink(&abs_target, &abs_link);
    }
}

pub async fn run_shell_cmd(
    cmd_str: &str,
    cwd: &Path,
    logs: &Logs,
    project_id: i64,
    dep_id: i64,
    limit: TimeLimit,
) -> Result<(), String> {
    let logs_ref = logs.clone();
    run_shell_cmd_with_logger(cmd_str, cwd, Some(limit), move |channel, level, line| {
        logs_ref.add(Some(project_id), Some(dep_id), channel, level, line);
    })
    .await
}

/// Runs a command in the app's folder. One that takes longer than `limit` is ended together with
/// everything it started. Builds run side by side: one that ran out of memory next to others is
/// tried once more when there is room again.
pub async fn run_shell_cmd_with_logger<F>(
    cmd_str: &str,
    cwd: &Path,
    limit: Option<TimeLimit>,
    log_fn: F,
) -> Result<(), String>
where
    F: Fn(&str, &str, &str) + Send + Sync,
{
    let share = BuildShare::take();
    let started = std::time::Instant::now();
    let crowded = share.others() > 0;
    let out_of_memory = match run_once(cmd_str, cwd, limit.clone(), &log_fn, &share).await {
        Ok(()) => return Ok(()),
        Err(StepError::Failed(e)) => return Err(e),
        Err(StepError::Ended(e)) => e,
    };
    if !crowded && share.others() == 0 {
        return Err(out_of_memory);
    }
    log_fn("system", "warn", "The server ran out of memory with several builds running. Trying this step again when there is room.");
    let day = std::time::Duration::from_secs(86_400);
    let left = |limit: &TimeLimit| limit.max.saturating_sub(started.elapsed());
    let room = share.wait_for_room(limit.as_ref().map_or(day, left));
    match &limit {
        Some(l) => tokio::select! {
            () = room => {}
            message = l.cancel.cancelled() => return Err(message),
        },
        None => room.await,
    }
    let rest = limit.map(|l| TimeLimit { max: left(&l), ..l });
    run_once(cmd_str, cwd, rest, &log_fn, &share).await.map_err(|e| match e {
        StepError::Failed(e) | StepError::Ended(e) => e,
    })
}

enum StepError {
    Failed(String),
    /// The system ended it, most likely because memory ran out.
    Ended(String),
}

async fn run_once<F>(
    cmd_str: &str,
    cwd: &Path,
    limit: Option<TimeLimit>,
    log_fn: &F,
    share: &BuildShare,
) -> Result<(), StepError>
where
    F: Fn(&str, &str, &str) + Send + Sync,
{
    #[cfg(windows)]
    let mut cmd = tokio::process::Command::new("cmd");
    #[cfg(windows)]
    {
        cmd.arg("/C");
        cmd.raw_arg(cmd_str);
    }

    #[cfg(unix)]
    let mut resolved_shell_cmd = cmd_str.to_string();
    #[cfg(unix)]
    {
        let has_python = std::path::Path::new("/usr/bin/python").exists()
            || std::path::Path::new("/usr/local/bin/python").exists()
            || cwd.join(".venv/bin/python").exists()
            || cwd.join("venv/bin/python").exists();

        if !has_python && resolved_shell_cmd.contains("python") {
            let parts: Vec<&str> = resolved_shell_cmd.split(' ').collect();
            resolved_shell_cmd = parts
                .into_iter()
                .map(|token| if token == "python" { "python3" } else { token })
                .collect::<Vec<_>>()
                .join(" ");
        }
    }

    // Build scripts run user code too: same optional isolation as the running app.
    #[allow(unused_mut)]
    let mut build_isolated = false;
    #[allow(unused_mut)]
    let mut app_home: Option<std::path::PathBuf> = None;
    #[cfg(target_os = "linux")]
    {
        use crate::runtime::isolation;
        if isolation::configured().is_some() && isolation::unavailable_reason().is_none() {
            // Created before `prepare` so it is handed to the app user with the rest of the folder.
            app_home = Some(isolation::ensure_app_home(cwd));
        }
        let (inner, dir) = (resolved_shell_cmd.clone(), cwd.to_path_buf());
        if let Ok(prep) = tokio::task::spawn_blocking(move || {
            crate::runtime::isolation::prepare(&inner, &dir, &dir, &format!("build-{}", dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()))
        })
        .await
        {
            if let Some(w) = prep.warning {
                log_fn("system", "warn", &w);
            }
            resolved_shell_cmd = prep.command;
            build_isolated = prep.isolated;
        }
    }

    #[cfg(unix)]
    let mut cmd = tokio::process::Command::new("sh");
    #[cfg(unix)]
    cmd.args(["-c", &resolved_shell_cmd]);

    crate::config::Config::scrub_control_plane_env(&mut cmd);

    cmd.current_dir(cwd)
        .env("CI", "true")
        .env("npm_config_jobs", "1")
        .env("npm_config_audit", "false")
        .env("npm_config_fund", "false")
        .env("npm_config_progress", "false")
        .env("PIP_BREAK_SYSTEM_PACKAGES", "1");
    if build_isolated {
        // A home in the app's own folder: installs under `~` must outlive this process.
        match &app_home {
            Some(home) => cmd.env("HOME", home),
            None => cmd.env("HOME", "/tmp"),
        };
    }
    if std::env::var("NODE_OPTIONS").is_err() {
        cmd.env("NODE_OPTIONS", "--max-old-space-size=448");
    }
    if let Some((_, ref java_home)) = crate::runtime::detect_java_exe() {
        let bin_dir = java_home.join("bin");
        let cur_path = std::env::var("PATH").unwrap_or_default();
        #[cfg(windows)]
        let new_path = format!("{};{}", bin_dir.display(), cur_path);
        #[cfg(unix)]
        let new_path = format!("{}:{}", bin_dir.display(), cur_path);

        cmd.env("PATH", new_path);
        cmd.env("JAVA_HOME", java_home);
    }

    // Auto-detect virtualenv (.venv or venv) in workspace and route python/pip to it
    let venv_dir = if cwd.join(".venv").is_dir() {
        Some(cwd.join(".venv"))
    } else if cwd.join("venv").is_dir() {
        Some(cwd.join("venv"))
    } else {
        None
    };
    if let Some(ref venv) = venv_dir {
        #[cfg(windows)]
        let venv_bin = venv.join("Scripts");
        #[cfg(not(windows))]
        let venv_bin = venv.join("bin");

        if venv_bin.exists() {
            let cur_path = std::env::var("PATH").unwrap_or_default();
            #[cfg(windows)]
            let new_path = format!("{};{}", venv_bin.display(), cur_path);
            #[cfg(not(windows))]
            let new_path = format!("{}:{}", venv_bin.display(), cur_path);

            cmd.env("PATH", new_path);
            cmd.env("VIRTUAL_ENV", venv);
        }
    }
    // Without a virtualenv, Python packages go to the app's own `.python-packages` folder (see
    // deps::python_user_base): PIP_USER makes every pip install a user install into it, whether or
    // not this process could write the system packages, so all apps behave the same.
    if let Some(base) = crate::deps::python_user_base(cwd) {
        let current_path = cmd
            .as_std()
            .get_envs()
            .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
            .and_then(|(_, v)| v.map(|v| v.to_os_string()))
            .or_else(|| std::env::var_os("PATH"))
            .unwrap_or_default();
        cmd.env("PATH", crate::deps::path_with_user_bin(&base, &current_path));
        cmd.env("PYTHONUSERBASE", &base).env_remove("PYTHONNOUSERSITE");
        let picks_own_target = ["--target", "--prefix", "--root", "-t "].iter().any(|f| cmd_str.contains(f));
        if !picks_own_target {
            cmd.env("PIP_USER", "1");
        }
    }

    // Stream output line by line so long installs show progress in the build logs as it happens.
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    // Its own process group, so that a time limit reaches the programs it started as well.
    #[cfg(unix)]
    cmd.process_group(0);
    share.apply(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| StepError::Failed(e.to_string()))?;
    let pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let log_ref = log_fn;

    let out_task = async {
        if let Some(s) = stdout {
            stream_lines(s, |line| log_ref("build", "info", line)).await;
        }
    };
    // stderr is kept (last lines only) as the error message when the command fails.
    let err_task = async {
        let mut tail: std::collections::VecDeque<String> = std::collections::VecDeque::new();
        if let Some(s) = stderr {
            stream_lines(s, |line| {
                log_ref("build", "info", line);
                if tail.len() == STDERR_TAIL_LINES {
                    tail.pop_front();
                }
                tail.push_back(line.to_string());
            })
            .await;
        }
        tail.into_iter().collect::<Vec<_>>().join("\n")
    };
    let run = async { tokio::join!(out_task, err_task, child.wait()) };
    let finished = match &limit {
        Some(l) => tokio::select! {
            ended = tokio::time::timeout(l.max, run) => ended.map_err(|_| l.message.clone()),
            message = l.cancel.cancelled() => Err(message),
        },
        None => Ok(run.await),
    };
    let (_, stderr_tail, status) = match finished {
        Ok(result) => result,
        Err(message) => {
            if let Some(pid) = pid {
                crate::runtime::Runtime::kill_pid_tree(pid).await;
            }
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), child.wait()).await;
            return Err(StepError::Failed(message));
        }
    };
    let status = status.map_err(|e| StepError::Failed(e.to_string()))?;

    if status.success() {
        Ok(())
    } else if ended_by_system(status) {
        Err(StepError::Ended(
            "The system ended this step, most likely because the server ran out of memory. Free up memory or add swap, then deploy again.".into(),
        ))
    } else if stderr_tail.is_empty() {
        Err(StepError::Failed(format!("command exited with {status}")))
    } else {
        Err(StepError::Failed(stderr_tail))
    }
}

const STDERR_TAIL_LINES: usize = 200;

/// Calls `on_line` for each non-empty, trimmed line (invalid UTF-8 is replaced, not fatal).
async fn stream_lines<R, F>(reader: R, mut on_line: F)
where
    R: tokio::io::AsyncRead + Unpin,
    F: FnMut(&str),
{
    use tokio::io::AsyncBufReadExt;
    let mut reader = tokio::io::BufReader::new(reader);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf);
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    on_line(trimmed);
                }
            }
        }
    }
}

/// Install command for a deploy: the app's own setting, else one picked from the files present
/// (`package.json` -> npm, `requirements.txt` -> pip). `None` means there is nothing to install.
pub fn effective_install_cmd(dir: &Path, configured: &str) -> Option<String> {
    if !configured.trim().is_empty() {
        Some(configured.to_string())
    } else if dir.join("package.json").exists() {
        Some("npm install".to_string())
    } else if dir.join("requirements.txt").exists() {
        Some("pip install -r requirements.txt".to_string())
    } else {
        None
    }
}

/// Runs an install command, with the known retries: `npm ci` falls back to `npm install`, and pip
/// blocked by PEP 668 / Debian-managed packages retries with `--break-system-packages --ignore-installed`.
/// The failure is logged; the returned error is the command's stderr.
pub async fn run_install_cmd<F>(cmd: &str, dir: &Path, clock: Option<&DeployClock>, log_fn: F) -> Result<(), String>
where
    F: Fn(&str, &str, &str) + Send + Sync + Clone,
{
    let mut cmd = with_latest_versions(cmd);
    // Packages go to the app's own folder (deps::python_user_base): there `--ignore-installed` is
    // not needed (a user install never uninstalls system packages) and harmful, since pip then
    // installs over an older version without removing its metadata, so tools report the old one.
    let own_package_folder = crate::deps::python_user_base(dir).is_some();
    if own_package_folder {
        cmd = without_word(&cmd, "--ignore-installed");
    }
    let cmd = &cmd;
    log_fn("build", "info", &format!("Running install: {cmd}"));
    let limit = || clock.map(DeployClock::step);
    let mut result = run_shell_cmd_with_logger(cmd, dir, limit(), log_fn.clone()).await;
    // Another try after running out of time would only take as long again.
    if let Some(e) = result.as_ref().err().filter(|e| clock.is_none_or(|c| c.may_retry(e))) {
        let pip_blocked = ["externally-managed-environment", "break-system-packages", "uninstall-no-record-file", "RECORD"]
            .iter()
            .any(|s| e.contains(s));
        if cmd.contains("npm ci") && dir.join("package.json").exists() {
            log_fn("build", "warn", "npm ci failed, falling back to npm install...");
            result = run_shell_cmd_with_logger("npm install", dir, limit(), log_fn.clone()).await;
        } else if cmd.contains("pip") && pip_blocked {
            let flags = if own_package_folder { "--break-system-packages" } else { "--break-system-packages --ignore-installed" };
            log_fn("build", "warn", &format!("Pip hit Debian system package conflict or PEP 668. Retrying with {flags}..."));
            let retry = format!("{cmd} {flags}");
            result = run_shell_cmd_with_logger(&retry, dir, limit(), log_fn.clone()).await;
        }
    }
    if let Err(e) = &result {
        log_fn("build", "error", &format!("Install failed: {e}"));
    }
    result
}

/// Every install (deploy, Start, Restart) takes the newest version the manifest allows, not just
/// whatever is already installed: `pip install` gets `--upgrade` (pinned `==` versions stay as
/// pinned), and a plain `npm install` is followed by `npm update` (newest within the semver
/// ranges). `npm ci` is left alone: it installs exactly what the lockfile says, by design.
pub fn with_latest_versions(cmd: &str) -> String {
    let mut out = String::with_capacity(cmd.len() + 32);
    let mut rest = cmd;
    loop {
        // Split on shell separators, keeping them, so each command is rewritten on its own.
        let cut = ["&&", "||", ";", "|"]
            .iter()
            .filter_map(|sep| rest.find(sep).map(|i| (i, sep.len())))
            .min_by_key(|(i, _)| *i);
        let (segment, sep) = match cut {
            Some((i, len)) => (&rest[..i], &rest[i..i + len]),
            None => (rest, ""),
        };
        out.push_str(&upgrade_segment(segment));
        out.push_str(sep);
        match cut {
            Some((i, len)) => rest = &rest[i + len..],
            None => break,
        }
    }
    out
}

/// `cmd` with every standalone occurrence of `word` removed (other text left as it is).
fn without_word(cmd: &str, word: &str) -> String {
    let mut out = String::with_capacity(cmd.len());
    let mut rest = cmd;
    while let Some(i) = rest.find(word) {
        let before_ok = i == 0 || rest[..i].ends_with(char::is_whitespace);
        let after = &rest[i + word.len()..];
        let after_ok = after.is_empty() || after.starts_with(char::is_whitespace);
        if before_ok && after_ok {
            out.push_str(rest[..i].trim_end_matches(' '));
            rest = after;
        } else {
            out.push_str(&rest[..i + word.len()]);
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

fn upgrade_segment(segment: &str) -> String {
    let words: Vec<&str> = segment.split_whitespace().collect();
    let Some(install_at) = words.windows(2).position(|w| {
        let tool = w[0].rsplit(['/', '\\']).next().unwrap_or(w[0]).trim_end_matches(".exe");
        matches!(tool, "pip" | "pip3" | "npm") && w[1] == "install"
    }) else {
        return segment.to_string();
    };
    let tool = words[install_at].rsplit(['/', '\\']).next().unwrap_or("").trim_end_matches(".exe");
    let args = &words[install_at + 2..];
    if tool == "npm" {
        // Only a whole-project install: `npm install express` installs a named package.
        if args.iter().all(|a| a.starts_with('-')) {
            return format!("{} && npm update ", segment.trim_end());
        }
        return segment.to_string();
    }
    if args.iter().any(|a| *a == "-U" || *a == "--upgrade") {
        return segment.to_string();
    }
    // Insert right after the `install` word, keeping the rest of the segment byte for byte.
    let mut search_from = 0;
    for w in &words[..=install_at] {
        search_from = segment[search_from..].find(w).map(|i| search_from + i + w.len()).unwrap_or(search_from);
    }
    let install_end = segment[search_from..].find("install").map(|i| search_from + i + "install".len()).unwrap_or(segment.len());
    format!("{} --upgrade{}", &segment[..install_end], &segment[install_end..])
}

/// Re-runs the app's install step in the folder it runs from, before a user Start/Restart, so
/// changed requirements are picked up. Nothing to install (or not deployed yet) is not an error.
pub async fn install_before_start<F>(dir: &Path, configured: &str, log_fn: F) -> Result<(), String>
where
    F: Fn(&str, &str, &str) + Send + Sync + Clone,
{
    if !dir.is_dir() {
        return Ok(());
    }
    let Some(cmd) = effective_install_cmd(dir, configured) else { return Ok(()) };
    // Logged on the `app` channel: that is what the app's Logs tab shows (deploy logs use `build`).
    let app_log = move |_channel: &str, level: &str, line: &str| log_fn("app", level, line);
    app_log("app", "info", "Reinstalling dependencies before start");
    run_install_cmd(&cmd, dir, None, app_log).await
}

pub const NO_INSTALL_MSG: &str =
    "No install command set and no package.json or requirements.txt found: skipping dependency install";



/// File inside a release recording the start command it last ran successfully with, so a failed
/// deploy that also changed the command can restore the previous release with *its* command.
const RELEASE_START_CMD_FILE: &str = ".webdep-start-cmd";

pub fn record_release_start_cmd(release_dir: &Path, start_cmd: &str) {
    let _ = std::fs::write(release_dir.join(RELEASE_START_CMD_FILE), start_cmd);
}

pub fn recorded_release_start_cmd(release_dir: &Path) -> Option<String> {
    std::fs::read_to_string(release_dir.join(RELEASE_START_CMD_FILE))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::with_latest_versions as latest;

    #[cfg(unix)]
    #[tokio::test]
    async fn a_build_that_ran_out_of_memory_next_to_others_is_tried_again() {
        use super::{run_shell_cmd_with_logger, BuildShare};
        let dir = std::env::temp_dir().join(format!("webdep-oom-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let other = BuildShare::take();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            drop(other);
        });
        let cmd = "if [ -f again ]; then exit 0; fi; touch again; kill -9 $$";
        run_shell_cmd_with_logger(cmd, &dir, None, |_, _, _| {}).await.expect("works the second time");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_command_over_its_time_limit_is_ended_with_everything_it_started() {
        use super::{run_shell_cmd_with_logger, TimeLimit};
        let dir = std::env::temp_dir().join(format!("webdep-step-limit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let limit = TimeLimit { max: std::time::Duration::from_millis(700), message: "too long".into(), cancel: Default::default() };
        let started = std::time::Instant::now();
        // The program in the background would write the file 2 seconds later.
        let cmd = "(sleep 2; touch survived) & sleep 30";
        let result = run_shell_cmd_with_logger(cmd, &dir, Some(limit), |_, _, _| {}).await;
        assert_eq!(result.unwrap_err(), "too long");
        assert!(started.elapsed().as_secs() < 5);
        tokio::time::sleep(std::time::Duration::from_millis(2200)).await;
        assert!(!dir.join("survived").exists(), "a program it started kept running");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ignore_installed_is_dropped_cleanly() {
        use super::without_word;
        assert_eq!(
            without_word("pip install --upgrade -r requirements.txt --break-system-packages --ignore-installed", "--ignore-installed"),
            "pip install --upgrade -r requirements.txt --break-system-packages"
        );
        assert_eq!(
            without_word("pip install --ignore-installed -r r.txt && python3 x.py", "--ignore-installed"),
            "pip install -r r.txt && python3 x.py"
        );
        assert_eq!(without_word("pip install --ignore-installed-foo", "--ignore-installed"), "pip install --ignore-installed-foo");
        assert_eq!(without_word("npm install", "--ignore-installed"), "npm install");
    }

    #[test]
    fn installs_take_the_newest_allowed_versions() {
        assert_eq!(latest("pip install -r requirements.txt"), "pip install --upgrade -r requirements.txt");
        assert_eq!(
            latest("pip install -r requirements.txt --break-system-packages --ignore-installed"),
            "pip install --upgrade -r requirements.txt --break-system-packages --ignore-installed"
        );
        assert_eq!(
            latest(r"(if not exist .venv\Scripts\python.exe python -m venv .venv) && .venv\Scripts\python -m pip install -r requirements.txt"),
            r"(if not exist .venv\Scripts\python.exe python -m venv .venv) && .venv\Scripts\python -m pip install --upgrade -r requirements.txt"
        );
        assert_eq!(latest("venv/bin/pip3 install -r req.txt"), "venv/bin/pip3 install --upgrade -r req.txt");
        // Already upgrading, or not an install: unchanged.
        assert_eq!(latest("pip install -U -r requirements.txt"), "pip install -U -r requirements.txt");
        assert_eq!(latest("pip install --upgrade -r r.txt"), "pip install --upgrade -r r.txt");
        assert_eq!(latest("make deps"), "make deps");
        // npm: a whole-project install is followed by `npm update`; ci and named installs are not.
        assert_eq!(latest("npm install"), "npm install && npm update ");
        assert_eq!(latest("npm install --omit=dev"), "npm install --omit=dev && npm update ");
        assert_eq!(latest("npm ci"), "npm ci");
        assert_eq!(latest("npm install express"), "npm install express");
        assert_eq!(latest("npm install && npm run build"), "npm install && npm update && npm run build");
    }
}
