use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;
use crate::deployer::limits::DeployClock;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct CommitInfo {
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub date: i64,
    pub message: String,
}

pub struct Git;

/// True when a project has no Git remote and its files are managed through the Files tab
/// (the panel stores `local` as the repository URL for these projects).
pub fn is_local_source(repo_url: &str) -> bool {
    let t = repo_url.trim();
    t.is_empty() || t.eq_ignore_ascii_case("local")
}

/// Commit metadata recorded for a deployment of manually managed files.
pub fn local_snapshot_commit(now: i64) -> CommitInfo {
    CommitInfo {
        sha: format!("local-{now}"),
        short_sha: "local".to_string(),
        author: "Files tab".to_string(),
        date: now,
        message: "Snapshot of files uploaded in the Files tab".to_string(),
    }
}

/// Copy the manually managed `app/` folder into a release directory.
pub fn snapshot_local_files(app_dir: &Path, destination_dir: &Path) -> Result<(), String> {
    let has_files = std::fs::read_dir(app_dir)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false);
    if !has_files {
        return Err(
            "No files to deploy yet. This project has no Git repository: upload your files in the Files tab, then deploy again."
                .to_string(),
        );
    }
    // The app's own code may have put symlinks in app/: never follow them (see fs_safe).
    crate::fs_safe::copy_tree(app_dir, destination_dir, true)
}

/// Like `Command::output`, but ends the command (and the programs it started) when the deployment
/// runs out of time or is cancelled.
fn output_until(cmd: &mut Command, clock: Option<&DeployClock>) -> std::io::Result<std::process::Output> {
    use std::io::Read;
    let Some(clock) = clock else { return cmd.output() };
    std::os::unix::process::CommandExt::process_group(cmd, 0);
    let mut child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()?;
    fn reader(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            buf
        })
    }
    let (out, err) = (reader(child.stdout.take()), reader(child.stderr.take()));
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if let Err(why) = clock.check() {
            if let Ok(group) = libc::pid_t::try_from(child.id()) {
                // SAFETY: the child leads its own group and has not been waited for yet.
                unsafe { libc::kill(-group, libc::SIGKILL) };
            }
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::other(why));
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    };
    Ok(std::process::Output { status, stdout: out.join().unwrap_or_default(), stderr: err.join().unwrap_or_default() })
}

impl Git {
    pub fn write_project_deploy_key(
        data_dir: &Path,
        project_id: i64,
        public_key: &str,
        private_key: &str,
    ) -> Result<(), String> {
        let key_dir = data_dir.join("keys");
        std::fs::create_dir_all(&key_dir).map_err(|e| e.to_string())?;
        let key_path = key_dir.join(format!("deploy_key_{project_id}"));
        let pub_path = key_dir.join(format!("deploy_key_{project_id}.pub"));
        if !private_key.trim().is_empty() {
            std::fs::write(&key_path, private_key).map_err(|e| e.to_string())?;
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o600));
            }
        }
        if !public_key.trim().is_empty() {
            std::fs::write(&pub_path, format!("{}\n", public_key.trim())).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// WebDep moved from `ded-lmfao/WebDep`. Installs made before still name it (git origin, saved
    /// settings). Whoever registers the old name could serve them code, so it is never used.
    pub fn current_webdep_slug(slug: &str) -> String {
        if slug.eq_ignore_ascii_case("ded-lmfao/WebDep") {
            "justnixx/WebDep".to_string()
        } else {
            slug.to_string()
        }
    }

    pub fn extract_github_slug(repo_url: &str) -> Option<String> {
        let s = repo_url.trim().trim_end_matches('/');
        if s.is_empty() {
            return None;
        }
        let rest = if let Some(idx) = s.find("github.com/") {
            &s[idx + "github.com/".len()..]
        } else if let Some(idx) = s.find("github.com:") {
            &s[idx + "github.com:".len()..]
        } else if !s.contains("://")
            && !s.contains('@')
            && !s.contains('\\')
            && !s.starts_with('.')
            && !s.starts_with('/')
            && s.matches('/').count() == 1
            && !Path::new(s).exists()
        {
            s
        } else {
            return None;
        };
        let clean = rest
            .trim_start_matches('/')
            .trim_end_matches('/')
            .trim_end_matches(".git");
        let parts: Vec<&str> = clean.split('/').filter(|p| !p.is_empty()).collect();
        if parts.len() >= 2 {
            Some(format!("{}/{}", parts[0], parts[1]))
        } else {
            None
        }
    }

    /// Removes the token (raw or inside the Basic auth header) from git's error output.
    fn sanitize_err(err: &str, token: Option<&str>) -> String {
        let mut out = err.to_string();
        if let Some(t) = token.map(str::trim).filter(|t| !t.is_empty()) {
            out = out.replace(t, "***").replace(&Self::basic_auth(t), "***");
        }
        out
    }

    fn basic_auth(token: &str) -> String {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{}", token.trim()))
    }

    /// True for an http(s) URL with a user or token before the host (`https://ghp_x@github.com/...`).
    /// Such URLs are refused: anyone who can view the app would see the token.
    pub fn url_has_credentials(repo_url: &str) -> bool {
        let lower = repo_url.trim().to_ascii_lowercase();
        let Some(rest) = ["https://", "http://"].iter().find_map(|s| lower.strip_prefix(s)) else {
            return false;
        };
        rest.split(['/', '?', '#']).next().unwrap_or("").contains('@')
    }

    /// URL stored as `origin`: GitHub repositories always use the plain HTTPS URL, so no token is
    /// ever written into `.git/config` (older versions put it there; this also cleans them up).
    fn remote_url(repo_url: &str) -> String {
        match Self::extract_github_slug(repo_url) {
            Some(slug) => format!("https://github.com/{slug}.git"),
            None => repo_url.trim().to_string(),
        }
    }

    /// `git` with prompts and credential helpers off. A token is passed as an HTTP header through
    /// git's environment config (git 2.31+), scoped to github.com: it never reaches the command
    /// line, `.git/config`, or the app's build and run environment.
    fn git_cmd(token: Option<&str>) -> Command {
        let mut cmd = Command::new("git");
        cmd.env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "never");
        // Slot 0 always carries `safe.directory=*` (also set process-wide in main.rs): isolated apps
        // own their folders, including the clone, so without it git refuses with "detected dubious
        // ownership". The token, when there is one, goes in slot 1 so it never replaces it.
        cmd.env("GIT_CONFIG_KEY_0", "safe.directory").env("GIT_CONFIG_VALUE_0", "*");
        match token.map(str::trim).filter(|t| !t.is_empty()) {
            Some(t) => {
                cmd.env("GIT_CONFIG_COUNT", "2")
                    .env("GIT_CONFIG_KEY_1", "http.https://github.com/.extraheader")
                    .env("GIT_CONFIG_VALUE_1", format!("AUTHORIZATION: basic {}", Self::basic_auth(t)));
            }
            None => {
                cmd.env("GIT_CONFIG_COUNT", "1");
            }
        }
        // Repository hooks and fsmonitor run programs. The panel never uses them, and a clone the
        // app could have touched must not get to run anything (see `ensure_trusted_clone`).
        cmd.args(["-c", "credential.helper=", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]);
        // Never unencrypted, also not for a submodule or after a redirect.
        // (The tests serve a repository on this computer.)
        let http = if cfg!(test) { "protocol.http.allow=always" } else { "protocol.http.allow=never" };
        cmd.args(["-c", http, "-c", "protocol.git.allow=never"]);
        cmd
    }

    /// Makes sure the clone in `repo_dir` is safe for the panel to run git in, as root.
    ///
    /// With app isolation the app's unprivileged code owns its deploy folder, which holds the
    /// clone. Anything it could write in `.git` (hooks, `config` with `core.fsmonitor`, filter
    /// drivers or `include.path`, `commondir`...) would run its commands as root on the next fetch
    /// or deploy. The clone is therefore kept root-owned (isolation does not hand `repo/` over),
    /// and is only used while `repo/` and every entry of its `.git` are owned by root, are not
    /// writable by others and include no symlink. Otherwise it is deleted, and the next fetch
    /// clones it again from the remote. Does nothing unless the panel runs as root on Unix.
    pub fn ensure_trusted_clone(repo_dir: &Path) {
        // SAFETY: geteuid has no preconditions.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let Ok(meta) = std::fs::symlink_metadata(repo_dir) else { return };
        if !Self::root_owned_tree(repo_dir, &meta, false) {
            tracing::warn!(
                "Git clone at {} was changed by a non-root user; removing it so it is cloned again",
                repo_dir.display()
            );
            let _ = if meta.is_dir() { std::fs::remove_dir_all(repo_dir) } else { std::fs::remove_file(repo_dir) };
        }
    }

    /// True when `p` (already `lstat`ed as `meta`) is a root-owned entry that others cannot write
    /// and, for `repo/` itself, its `.git` tree is too. `deep` walks every entry below `p`.
    fn root_owned_tree(p: &Path, meta: &std::fs::Metadata, deep: bool) -> bool {
        use std::os::unix::fs::MetadataExt;
        if meta.file_type().is_symlink() || meta.uid() != 0 || meta.mode() & 0o002 != 0 {
            return false;
        }
        if !meta.is_dir() {
            return true;
        }
        let children: Box<dyn Iterator<Item = std::path::PathBuf>> = if deep {
            match std::fs::read_dir(p) {
                Ok(rd) => Box::new(rd.flatten().map(|e| e.path())),
                Err(_) => return false,
            }
        } else {
            // repo/ itself: only its .git matters (the working tree is the remote's content).
            Box::new(std::iter::once(p.join(".git")))
        };
        for child in children {
            match std::fs::symlink_metadata(&child) {
                Ok(m) => {
                    if !Self::root_owned_tree(&child, &m, true) {
                        return false;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && !deep => {}
                Err(_) => return false,
            }
        }
        true
    }

    pub fn resolve_head(repo_dir: &Path) -> Result<String, String> {
        Self::ensure_trusted_clone(repo_dir);
        let out = Self::git_cmd(None)
            .current_dir(repo_dir)
            .args(["rev-parse", "HEAD"])
            .output()
            .map_err(|e| format!("Failed to run git rev-parse: {}", e))?;

        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).to_string())
        }
    }

    fn validate_git_ref(branch: &str) -> Result<String, String> {
        let b = branch.trim();
        if b.is_empty() {
            return Ok(String::new());
        }
        if b.starts_with('-')
            || b.contains("..")
            || b.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '~' | '^' | ':' | '\\' | '\0'))
        {
            return Err(format!("Invalid git branch/ref: '{}'", b));
        }
        Ok(b.to_string())
    }

    fn validate_git_url(repo_url: &str) -> Result<(), String> {
        let u = repo_url.trim();
        if u.is_empty()
            || u.starts_with('-')
            || u.contains("::")
            || u.chars().any(|c| c.is_control() || c == '\0')
        {
            return Err("Invalid repository URL".to_string());
        }
        // Only remote repositories: a local path or file:// URL would let a user copy another app's
        // folder (or any git repository on this server) into their own app.
        let lower = u.to_ascii_lowercase();
        // `http://github.com/...` is fetched over https, see `remote_url`.
        let in_test = cfg!(test) && lower.starts_with("http://127.0.0.1:");
        if !in_test && ((lower.starts_with("http://") && Self::extract_github_slug(u).is_none()) || lower.starts_with("git://")) {
            return Err("This repository address is not encrypted. Use its https:// or ssh address.".to_string());
        }
        let remote_scheme = ["https://", "http://", "ssh://"].iter().any(|s| lower.starts_with(s));
        let scp_like = !lower.contains("://")
            && lower.split_once(':').is_some_and(|(host, path)| {
                host.len() > 1 && !host.contains('/') && !host.contains('\\') && !path.is_empty()
            });
        if !remote_scheme && !scp_like {
            return Err("Repository URL must be https://, ssh:// or user@host:path".to_string());
        }
        Ok(())
    }

    fn fetch(repo_dir: &Path, branch: &str, token: Option<&str>, clock: Option<&DeployClock>) -> Result<(), String> {
        Self::ensure_trusted_clone(repo_dir);
        let clean_branch = Self::validate_git_ref(branch)?;
        let target_branch = if clean_branch.is_empty() { "main" } else { &clean_branch };
        let refspec = format!(
            "+refs/heads/{}:refs/remotes/origin/{}",
            target_branch, target_branch
        );

        let out = output_until(Self::git_cmd(token)
            .current_dir(repo_dir)
            .args(["fetch", "--prune", "--force", "origin", &refspec]), clock)
            .map_err(|e| format!("Failed to run git fetch: {}", e))?;

        if !out.status.success() {
            // Fallback: fetch all remote branches (handles repos whose default branch differs or when branch is a tag/SHA)
            let fallback = output_until(Self::git_cmd(token)
                .current_dir(repo_dir)
                .args(["fetch", "--prune", "--force", "origin"]), clock)
                .map_err(|e| format!("Failed to run git fetch: {}", e))?;

            if !fallback.status.success() {
                return Err(Self::sanitize_err(&String::from_utf8_lossy(&out.stderr), token));
            }
        }

        // Advance repo_dir HEAD and working tree to the newly fetched remote tip so resolve_head & list_commits always see the latest pull
        let remote_ref = format!("origin/{}", target_branch);
        let reset = Self::git_cmd(None)
            .current_dir(repo_dir)
            .args(["reset", "--hard", &remote_ref])
            .output();
        if reset.map(|o| !o.status.success()).unwrap_or(true) {
            let _ = Self::git_cmd(None)
                .current_dir(repo_dir)
                .args(["reset", "--hard", "FETCH_HEAD"])
                .output();
        }

        Ok(())
    }

    /// Clones `repo_url` into `target_dir`, or fetches it when already cloned. `token` is the
    /// app's linked GitHub token (src/git_credentials.rs); `None` pulls anonymously.
    pub fn clone_or_fetch(repo_url: &str, target_dir: &Path, branch: &str, token: Option<&str>) -> Result<(), String> {
        Self::clone_or_fetch_until(repo_url, target_dir, branch, token, None)
    }

    /// `clone_or_fetch` that gives up when the deployment does.
    pub fn clone_or_fetch_until(
        repo_url: &str,
        target_dir: &Path,
        branch: &str,
        token: Option<&str>,
        clock: Option<&DeployClock>,
    ) -> Result<(), String> {
        Self::validate_git_url(repo_url)?;
        let clean_branch = Self::validate_git_ref(branch)?;
        let url = Self::remote_url(repo_url);

        Self::ensure_trusted_clone(target_dir);
        if target_dir.join(".git").exists() {
            let _ = Self::git_cmd(None)
                .current_dir(target_dir)
                .args(["remote", "set-url", "origin", &url])
                .output();
            return Self::fetch(target_dir, &clean_branch, token, clock).map_err(|e| Self::friendly_err(&e, token));
        }

        // Clean any partial non-git directory before cloning
        if target_dir.exists() {
            let _ = std::fs::remove_dir_all(target_dir);
        }
        if let Some(parent) = target_dir.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let target = target_dir.to_str().unwrap_or(".");

        let clone = |with_branch: bool| {
            let _ = std::fs::remove_dir_all(target_dir);
            let mut cmd = Self::git_cmd(token);
            cmd.arg("clone");
            if with_branch && !clean_branch.is_empty() {
                cmd.args(["--branch", &clean_branch]);
            }
            output_until(cmd.args(["--", &url, target]), clock)
                .map_err(|e| format!("Failed to run git clone: {}", e))
        };

        let out = clone(true)?;
        if out.status.success() {
            return Ok(());
        }
        let err_str = String::from_utf8_lossy(&out.stderr).to_string();
        // The branch may not exist (repo default branch differs): clone the default branch instead.
        if err_str.contains("Remote branch") && err_str.contains("not found") {
            if let Ok(out2) = clone(false) {
                if out2.status.success() {
                    return Ok(());
                }
            }
        }
        Err(Self::friendly_err(&Self::sanitize_err(&err_str, token), token))
    }

    /// Adds a hint when GitHub refuses access: private repositories need a token linked to the app.
    fn friendly_err(err: &str, token: Option<&str>) -> String {
        let lower = err.to_ascii_lowercase();
        let denied = lower.contains("repository not found")
            || lower.contains("authentication failed")
            || lower.contains("could not read username")
            || lower.contains("403");
        if !denied {
            return err.to_string();
        }
        if token.is_some() {
            format!("{err}\nGitHub refused the linked token: it may be expired or lack access to this repository. Its owner can add a new token under Profile > Git connections and link it in the app's settings.")
        } else {
            format!("{err}\nRepository not found or private: link a GitHub token to this app (Profile > Git connections, then the app's settings).")
        }
    }

    pub fn checkout(repo_dir: &Path, sha: &str, destination_dir: &Path) -> Result<(), String> {
        Self::ensure_trusted_clone(repo_dir);
        let clean_sha = Self::validate_git_ref(sha)?;
        if clean_sha.is_empty() {
            return Err("Missing commit SHA".to_string());
        }
        std::fs::create_dir_all(destination_dir).map_err(|e| e.to_string())?;

        let out = Self::git_cmd(None)
            .current_dir(repo_dir)
            .args(["checkout", "--force", &clean_sha, "--"])
            .output()
            .map_err(|e| format!("Git checkout error: {}", e))?;

        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }

        // Copy files recursively from repo_dir to release destination (excluding .git)
        crate::fs_safe::copy_tree(repo_dir, destination_dir, true)?;

        Ok(())
    }

    pub fn get_commit_info(repo_dir: &Path, sha: &str) -> Result<CommitInfo, String> {
        Self::ensure_trusted_clone(repo_dir);
        let out = Self::git_cmd(None)
            .current_dir(repo_dir)
            .args(["log", "-1", "--format=%H%n%an%n%at%n%B", sha])
            .output()
            .map_err(|e| format!("Failed to read commit log: {}", e))?;

        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }

        let raw = String::from_utf8_lossy(&out.stdout);
        let mut lines = raw.lines();
        let full_sha = lines.next().unwrap_or(sha).trim().to_string();
        let author = lines.next().unwrap_or("Unknown").trim().to_string();
        let date: i64 = lines.next().and_then(|d| d.trim().parse().ok()).unwrap_or(0);
        let message = lines.collect::<Vec<&str>>().join("\n").trim().to_string();

        let short_sha = if full_sha.len() >= 7 {
            full_sha[..7].to_string()
        } else {
            full_sha.clone()
        };

        Ok(CommitInfo {
            sha: full_sha,
            short_sha,
            author,
            date: date * 1000,
            message,
        })
    }

    pub fn list_commits(repo_dir: &Path, branch: &str, limit: usize) -> Vec<CommitInfo> {
        Self::ensure_trusted_clone(repo_dir);
        let target = if branch.trim().is_empty() {
            "HEAD".to_string()
        } else {
            format!("origin/{}", branch.trim())
        };
        let mut out = Self::git_cmd(None)
            .current_dir(repo_dir)
            .args([
                "log",
                &format!("-{}", limit),
                "--format=%H\x1f%h\x1f%an\x1f%at\x1f%s",
                &target,
            ])
            .output();

        if out.as_ref().map(|o| !o.status.success() || o.stdout.is_empty()).unwrap_or(true) {
            out = Self::git_cmd(None)
                .current_dir(repo_dir)
                .args([
                    "log",
                    &format!("-{}", limit),
                    "--format=%H\x1f%h\x1f%an\x1f%at\x1f%s",
                ])
                .output();
        }

        let mut list = Vec::new();
        if let Ok(o) = out {
            let text = String::from_utf8_lossy(&o.stdout);
            for line in text.lines() {
                let parts: Vec<&str> = line.split('\x1f').collect();
                if parts.len() >= 5 {
                    let date_s: i64 = parts[3].parse().unwrap_or(0);
                    list.push(CommitInfo {
                        sha: parts[0].to_string(),
                        short_sha: parts[1].to_string(),
                        author: parts[2].to_string(),
                        date: date_s * 1000,
                        message: parts[4].to_string(),
                    });
                }
            }
        }
        list
    }

    /// The repository's default branch and all its branches (default first), read over HTTPS.
    pub async fn remote_branches(repo_url: &str, token: Option<&str>) -> Result<(Option<String>, Vec<String>), String> {
        let url = Self::remote_url(repo_url);
        Self::validate_git_url(&url)?;
        let lower = url.to_ascii_lowercase();
        if !lower.starts_with("https://") {
            return Err("Branches can only be looked up for https:// repositories".to_string());
        }
        let mut cmd = Self::git_cmd(token);
        cmd.args(["ls-remote", "--symref", "--", &url, "HEAD", "refs/heads/*"]);
        let mut cmd = tokio::process::Command::from(cmd);
        cmd.stdin(std::process::Stdio::null()).kill_on_drop(true);
        let out = tokio::time::timeout(std::time::Duration::from_secs(12), cmd.output())
            .await
            .map_err(|_| "The repository took too long to answer".to_string())?
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            let err = Self::sanitize_err(&String::from_utf8_lossy(&out.stderr), token);
            return Err(Self::friendly_err(&err, token));
        }
        Ok(Self::parse_branches(&String::from_utf8_lossy(&out.stdout)))
    }

    fn parse_branches(ls_remote: &str) -> (Option<String>, Vec<String>) {
        let mut default = None;
        let mut branches = Vec::new();
        for line in ls_remote.lines() {
            let Some((left, name)) = line.split_once('\t') else { continue };
            if let Some(target) = left.strip_prefix("ref: refs/heads/").filter(|_| name == "HEAD") {
                default = Some(target.to_string());
            } else if let Some(branch) = name.strip_prefix("refs/heads/") {
                branches.push(branch.to_string());
            }
        }
        branches.sort_by_key(|b| (Some(b) != default.as_ref(), b.clone()));
        (default, branches)
    }

    pub fn ls_remote(repo_url: &str, branch: &str, token: Option<&str>) -> Result<String, String> {
        Self::validate_git_url(repo_url)?;
        let clean_branch = Self::validate_git_ref(branch)?;
        let url = Self::remote_url(repo_url);
        let ref_arg = if clean_branch.is_empty() {
            "HEAD".to_string()
        } else {
            format!("refs/heads/{}", clean_branch)
        };
        let first_sha = |out: &std::process::Output| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .and_then(|l| l.split_whitespace().next())
                .map(str::to_string)
        };

        let out = Self::git_cmd(token)
            .args(["ls-remote", "--", &url, &ref_arg])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            let err = Self::sanitize_err(&String::from_utf8_lossy(&out.stderr), token);
            return Err(Self::friendly_err(&err, token));
        }
        if let Some(sha) = first_sha(&out) {
            return Ok(sha);
        }
        // refs/heads/<branch> returned nothing: fall back to the remote HEAD.
        if let Ok(head_out) = Self::git_cmd(token).args(["ls-remote", "--", &url, "HEAD"]).output() {
            if head_out.status.success() {
                if let Some(sha) = first_sha(&head_out) {
                    return Ok(sha);
                }
            }
        }
        Ok(String::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hanging_git_command_ends_with_its_deployment() {
        let start = std::time::Instant::now();
        let limits = |deploy_timeout_s| crate::deployer::limits::DeployLimits { deploy_timeout_s, ..Default::default() };
        let soon = DeployClock::start(limits(1), Default::default());
        let err = output_until(Command::new("sh").args(["-c", "sleep 20"]), Some(&soon)).unwrap_err();
        assert!(err.to_string().contains("Deploy timeout"), "{err}");
        assert!(start.elapsed().as_secs() < 5);

        let cancel = std::sync::Arc::new(crate::deployer::cancel::CancelFlag::default());
        let later = DeployClock::start(limits(20), cancel.clone());
        let out = output_until(Command::new("sh").args(["-c", "echo out; echo err >&2; exit 3"]), Some(&later)).unwrap();
        assert_eq!((out.stdout.as_slice(), out.stderr.as_slice(), out.status.code()), (&b"out\n"[..], &b"err\n"[..], Some(3)));
        cancel.cancel("sam");
        let err = output_until(Command::new("sh").args(["-c", "sleep 20"]), Some(&later)).unwrap_err();
        assert_eq!(err.to_string(), "Cancelled by sam.");
    }

    #[test]
    fn the_default_branch_is_read_from_the_repository() {
        let out = "ref: refs/heads/master\tHEAD\naaa\tHEAD\nbbb\trefs/heads/dev\naaa\trefs/heads/master\nccc\trefs/heads/feat/x\n";
        let (default, branches) = Git::parse_branches(out);
        assert_eq!(default.as_deref(), Some("master"));
        assert_eq!(branches, ["master", "dev", "feat/x"]);
        assert_eq!(Git::parse_branches(""), (None, Vec::new()), "an empty repository has no branches");
    }

    #[tokio::test]
    async fn branches_are_never_read_from_this_server() {
        for url in ["/etc", "file:///srv/app", "ssh://host/x.git", "ext::sh -c id"] {
            assert!(Git::remote_branches(url, None).await.is_err(), "{url}");
        }
    }

    #[test]
    fn tokens_never_reach_urls_argv_or_errors() {
        // Token-in-URL is refused; the stored origin is always the plain URL.
        assert!(Git::url_has_credentials("https://ghp_x@github.com/acme/app"));
        assert!(Git::url_has_credentials("https://x-access-token:ghp_x@github.com/acme/app.git"));
        assert!(!Git::url_has_credentials("https://github.com/acme/app.git"));
        assert!(!Git::url_has_credentials("git@github.com:acme/app.git"));
        assert!(!Git::url_has_credentials("https://github.com/acme/app?ref=a@b"));
        assert_eq!(
            Git::remote_url("https://x-access-token:ghp_x@github.com/acme/app"),
            "https://github.com/acme/app.git"
        );

        // The token travels as an env-config header scoped to github.com, never as an argument.
        let cmd = Git::git_cmd(Some("ghp_secret"));
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert!(args.iter().all(|a| !a.contains("ghp_secret")), "{args:?}");
        let envs: std::collections::HashMap<String, String> = cmd
            .get_envs()
            .filter_map(|(k, v)| Some((k.to_string_lossy().to_string(), v?.to_string_lossy().to_string())))
            .collect();
        assert_eq!(envs["GIT_CONFIG_KEY_1"], "http.https://github.com/.extraheader");
        assert!(envs["GIT_CONFIG_VALUE_1"].contains(&Git::basic_auth("ghp_secret")));
        assert_eq!(envs["GIT_CONFIG_COUNT"], "2");

        // safe.directory is kept with and without a token: isolated apps own their clones, and
        // dropping it makes every fetch fail with "detected dubious ownership" (regression in 3.6.1).
        for c in [Git::git_cmd(Some("ghp_secret")), Git::git_cmd(None)] {
            let e: std::collections::HashMap<String, String> = c
                .get_envs()
                .filter_map(|(k, v)| Some((k.to_string_lossy().to_string(), v?.to_string_lossy().to_string())))
                .collect();
            assert_eq!(e["GIT_CONFIG_KEY_0"], "safe.directory");
            assert_eq!(e["GIT_CONFIG_VALUE_0"], "*");
        }
        let plain: std::collections::HashMap<String, String> = Git::git_cmd(None)
            .get_envs()
            .filter_map(|(k, v)| Some((k.to_string_lossy().to_string(), v?.to_string_lossy().to_string())))
            .collect();
        assert_eq!(plain["GIT_CONFIG_COUNT"], "1");

        let err = format!("fatal: auth {} failed for ghp_secret", Git::basic_auth("ghp_secret"));
        assert_eq!(Git::sanitize_err(&err, Some("ghp_secret")), "fatal: auth *** failed for ***");
    }

    #[test]
    fn repository_urls_must_be_remote() {
        for ok in [
            "https://github.com/acme/app.git",
            "http://github.com/acme/app",
            "ssh://git@host/acme/app.git",
            "git@github.com:acme/app.git",
        ] {
            assert!(Git::validate_git_url(ok).is_ok(), "{ok} should be accepted");
        }
        for bad in [
            "http://git.example.com/acme/app",
            "HTTP://git.example.com/acme/app",
            "git://host/acme/app.git",
            "/var/lib/webdep/data/deployments/other-app",
            "../other-app",
            "file:///var/lib/webdep",
            "C:\\apps\\other",
            "ext::sh -c id",
            "fd::3",
            "--upload-pack=id",
            "",
        ] {
            assert!(Git::validate_git_url(bad).is_err(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn test_extract_github_slug_and_pull_advances_head() {
        assert_eq!(
            Git::extract_github_slug("https://github.com/acme/webapp.git"),
            Some("acme/webapp".to_string())
        );
        assert_eq!(
            Git::extract_github_slug("https://x-access-token:ghp_abc123@github.com/acme/webapp"),
            Some("acme/webapp".to_string())
        );
        assert_eq!(
            Git::extract_github_slug("git@github.com:acme/webapp.git"),
            Some("acme/webapp".to_string())
        );
        assert_eq!(
            Git::extract_github_slug("acme/webapp"),
            Some("acme/webapp".to_string())
        );

        let tmp = std::path::PathBuf::from(format!("./target/test-git-mirror-{}", crate::db::now()));
        let mirror_dir = tmp.join("mirror_repo");
        let rel1_dir = tmp.join("rel1");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&mirror_dir).unwrap();

        let run_git = |dir: &Path, args: &[&str]| {
            let status = Command::new("git").current_dir(dir).args(args).status().unwrap();
            assert!(status.success(), "git {:?} failed", args);
        };

        run_git(&mirror_dir, &["init", "-b", "main"]);
        run_git(&mirror_dir, &["config", "user.email", "test@example.com"]);
        run_git(&mirror_dir, &["config", "user.name", "Tester"]);
        std::fs::write(mirror_dir.join("index.js"), "console.log('v1');").unwrap();
        run_git(&mirror_dir, &["add", "."]);
        run_git(&mirror_dir, &["commit", "-m", "Initial commit v1"]);
        let sha1 = Git::resolve_head(&mirror_dir).unwrap();
        run_git(&mirror_dir, &["update-ref", "refs/remotes/origin/main", &sha1]);

        // Create a second commit on origin/main while detaching HEAD at sha1 (simulating post-deploy state)
        std::fs::write(mirror_dir.join("index.js"), "console.log('v2');").unwrap();
        run_git(&mirror_dir, &["add", "."]);
        run_git(&mirror_dir, &["commit", "-m", "Second commit v2"]);
        let sha2 = Git::resolve_head(&mirror_dir).unwrap();
        run_git(&mirror_dir, &["update-ref", "refs/remotes/origin/main", &sha2]);

        // Simulate deployment checkout of sha1 (which detaches HEAD at sha1)
        Git::checkout(&mirror_dir, &sha1, &rel1_dir).unwrap();
        assert_eq!(Git::resolve_head(&mirror_dir).unwrap(), sha1);

        // Verify list_commits reads from origin/main (sha2) even when HEAD is detached at sha1,
        // and resetting to origin/main advances resolve_head to sha2
        let commits = Git::list_commits(&mirror_dir, "main", 10);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].sha, sha2);

        run_git(&mirror_dir, &["reset", "--hard", "origin/main"]);
        assert_eq!(Git::resolve_head(&mirror_dir).unwrap(), sha2);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
