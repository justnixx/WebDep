//! Dependency report for an app: what its manifest asks for (`package.json`,
//! `requirements.txt`) next to the version actually installed in the app's folder.
//! Read-only: nothing is installed or changed here.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Dependency {
    pub name: String,
    /// Version the manifest asks for ("any" when it gives none).
    pub wanted: String,
    /// Installed version, or `None` when it is not installed.
    pub installed: Option<String>,
    pub dev: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DependencyGroup {
    pub manager: &'static str,
    pub file: &'static str,
    pub packages: Vec<Dependency>,
    /// Why installed versions could not be read, when that happened.
    pub note: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct DependencyReport {
    pub groups: Vec<DependencyGroup>,
}

/// Per-app Python package folder inside the app's own folder.
pub const PY_PACKAGES_DIR: &str = ".python-packages";

/// Where an app's Python packages live when it has no virtualenv of its own: `PYTHONUSERBASE`
/// pointed at `<app folder>/.python-packages`. Installs put packages there (pip's user install)
/// and the app imports from there, ahead of the system packages. It lives in the app's folder, so it
/// survives the throwaway `/tmp` of an isolated install, is writable by the unprivileged app user,
/// and is private to the app. `None` when the app has a `.venv`/`venv`, which then owns its packages.
pub fn python_user_base(dir: &Path) -> Option<PathBuf> {
    if [".venv", "venv"].iter().any(|v| dir.join(v).is_dir()) {
        return None;
    }
    let abs = std::path::absolute(dir).unwrap_or_else(|_| dir.to_path_buf());
    Some(abs.join(PY_PACKAGES_DIR))
}

/// The scripts folder pip writes for a user base (`bin` on Unix, `Scripts` on Windows; on
/// Windows pip adds a `PythonXY` level, so both spots are listed).
pub fn python_user_bin_dirs(base: &Path) -> Vec<PathBuf> {
    if cfg!(windows) {
        let mut dirs = vec![base.join("Scripts")];
        if let Ok(entries) = std::fs::read_dir(base) {
            dirs.extend(entries.flatten().map(|e| e.path().join("Scripts")).filter(|p| p.is_dir()));
        }
        dirs
    } else {
        vec![base.join("bin")]
    }
}

/// `PATH` with the user base's scripts folders in front of `current`.
pub fn path_with_user_bin(base: &Path, current: &std::ffi::OsStr) -> std::ffi::OsString {
    let mut parts = python_user_bin_dirs(base);
    parts.extend(std::env::split_paths(current));
    std::env::join_paths(parts).unwrap_or_else(|_| current.to_os_string())
}

/// Folder the app runs from: services run from `app/`, websites from the live `current` release.
pub fn app_dir(deploy_dir: &Path, is_service: bool) -> PathBuf {
    if !is_service {
        let current = deploy_dir.join("current");
        if current.exists() {
            return current;
        }
    }
    deploy_dir.join("app")
}

pub async fn report(dir: &Path) -> DependencyReport {
    let mut groups = Vec::new();
    if let Ok(text) = tokio::fs::read_to_string(dir.join("package.json")).await {
        groups.push(npm_group(dir, &text).await);
    }
    if let Ok(text) = tokio::fs::read_to_string(dir.join("requirements.txt")).await {
        groups.push(pip_group(dir, &text).await);
    }
    DependencyReport { groups }
}

async fn npm_group(dir: &Path, manifest: &str) -> DependencyGroup {
    let mut group = DependencyGroup { manager: "npm", file: "package.json", packages: Vec::new(), note: None };
    let json: serde_json::Value = match serde_json::from_str(manifest) {
        Ok(v) => v,
        Err(e) => {
            group.note = Some(format!("package.json could not be read: {e}"));
            return group;
        }
    };
    let modules = dir.join("node_modules");
    if !modules.is_dir() {
        group.note = Some("node_modules not found: dependencies are not installed. Deploy the app to install them.".into());
    }
    for (key, dev) in [("dependencies", false), ("devDependencies", true)] {
        let Some(map) = json.get(key).and_then(|v| v.as_object()) else { continue };
        for (name, wanted) in map {
            let installed = tokio::fs::read_to_string(modules.join(name).join("package.json"))
                .await
                .ok()
                .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
                .and_then(|v| v.get("version").and_then(|v| v.as_str()).map(str::to_string));
            group.packages.push(Dependency {
                name: name.clone(),
                wanted: wanted.as_str().unwrap_or("any").to_string(),
                installed,
                dev,
            });
        }
    }
    group
}

async fn pip_group(dir: &Path, manifest: &str) -> DependencyGroup {
    let mut group = DependencyGroup { manager: "pip", file: "requirements.txt", packages: Vec::new(), note: None };
    let installed = match pip_list(dir).await {
        Ok(map) => map,
        Err(e) => {
            group.note = Some(format!("Could not read installed versions: {e}"));
            HashMap::new()
        }
    };
    group.packages = parse_requirements(manifest)
        .into_iter()
        .map(|(name, wanted)| Dependency {
            installed: installed.get(&normalize_name(&name)).cloned(),
            name,
            wanted,
            dev: false,
        })
        .collect();
    group
}

/// Installed Python packages (normalized name -> version), using the app's virtualenv when it has one.
async fn pip_list(dir: &Path) -> Result<HashMap<String, String>, String> {
    let venv_python = [".venv", "venv"].iter().find_map(|v| {
        #[cfg(windows)]
        let py = dir.join(v).join("Scripts").join("python.exe");
        #[cfg(not(windows))]
        let py = dir.join(v).join("bin").join("python");
        py.exists().then_some(py)
    });
    let candidates: Vec<PathBuf> = match venv_python {
        Some(py) => vec![py],
        None => vec![PathBuf::from("python3"), PathBuf::from("python")],
    };
    let mut last_err = String::from("Python was not found");
    let user_base = python_user_base(dir);
    for py in candidates {
        let mut cmd = tokio::process::Command::new(&py);
        cmd.args(["-m", "pip", "list", "--format=json", "--disable-pip-version-check"])
            .current_dir(dir)
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        crate::config::Config::scrub_control_plane_env(&mut cmd);
        // See the app's own package folder first, exactly as the app does at run time.
        if let Some(base) = &user_base {
            cmd.env("PYTHONUSERBASE", base).env_remove("PYTHONNOUSERSITE");
        }
        match tokio::time::timeout(Duration::from_secs(30), cmd.output()).await {
            Err(_) => return Err("pip list timed out".into()),
            Ok(Err(e)) => last_err = format!("{}: {e}", py.display()),
            Ok(Ok(out)) if !out.status.success() => {
                last_err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            }
            Ok(Ok(out)) => return parse_pip_list(&String::from_utf8_lossy(&out.stdout)),
        }
    }
    Err(last_err)
}

fn parse_pip_list(json: &str) -> Result<HashMap<String, String>, String> {
    #[derive(serde::Deserialize)]
    struct Row {
        name: String,
        version: String,
    }
    let rows: Vec<Row> = serde_json::from_str(json.trim()).map_err(|e| format!("unexpected pip output: {e}"))?;
    Ok(rows.into_iter().map(|r| (normalize_name(&r.name), r.version)).collect())
}

/// PEP 503 name: case-insensitive, runs of `-`, `_`, `.` are the same.
fn normalize_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut sep = false;
    for c in name.trim().chars() {
        if matches!(c, '-' | '_' | '.') {
            sep = true;
        } else {
            if sep && !out.is_empty() {
                out.push('-');
            }
            sep = false;
            out.extend(c.to_lowercase());
        }
    }
    out
}

/// `(name, wanted)` for each package line. Options (`-r`, `-e`, `--index-url`), comments and
/// URL/path-only lines are skipped; extras and environment markers are dropped.
fn parse_requirements(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let line = match raw.find(" #").or_else(|| raw.starts_with('#').then_some(0)) {
            Some(i) => &raw[..i],
            None => raw,
        };
        let line = line.split(';').next().unwrap_or("").trim();
        if line.is_empty() || line.starts_with('-') || line.contains("://") && !line.contains('@') {
            continue;
        }
        let end = line
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
            .unwrap_or(line.len());
        let name = &line[..end];
        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        let mut rest = line[end..].trim_start();
        if rest.starts_with('[') {
            rest = rest.find(']').map(|i| rest[i + 1..].trim_start()).unwrap_or("");
        }
        let wanted = if rest.is_empty() { "any" } else { rest };
        out.push((name.to_string(), wanted.to_string()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requirements_are_parsed() {
        let text = "# comment\n\
            discord.py==2.3.2\n\
            requests>=2.31  # http\n\
            uvicorn[standard]~=0.29\n\
            python-dotenv\n\
            pywin32; sys_platform == 'win32'\n\
            -r other.txt\n\
            --index-url https://example.invalid/simple\n\
            https://example.invalid/pkg.whl\n\
            mypkg @ git+https://example.invalid/mypkg.git\n";
        assert_eq!(
            parse_requirements(text),
            vec![
                ("discord.py".to_string(), "==2.3.2".to_string()),
                ("requests".to_string(), ">=2.31".to_string()),
                ("uvicorn".to_string(), "~=0.29".to_string()),
                ("python-dotenv".to_string(), "any".to_string()),
                ("pywin32".to_string(), "any".to_string()),
                ("mypkg".to_string(), "@ git+https://example.invalid/mypkg.git".to_string()),
            ]
        );
    }

    #[test]
    fn names_are_normalized_like_pip() {
        assert_eq!(normalize_name("Discord.py"), "discord-py");
        assert_eq!(normalize_name("python__dotenv"), "python-dotenv");
        let map = parse_pip_list(r#"[{"name":"discord.py","version":"2.3.2"},{"name":"PyYAML","version":"6.0.1"}]"#).unwrap();
        assert_eq!(map.get("discord-py").map(String::as_str), Some("2.3.2"));
        assert_eq!(map.get("pyyaml").map(String::as_str), Some("6.0.1"));
    }

    #[tokio::test]
    async fn npm_report_reads_installed_versions() {
        let dir = std::env::temp_dir().join(format!("webdep-deps-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("node_modules/express")).unwrap();
        std::fs::write(
            dir.join("package.json"),
            r#"{"dependencies":{"express":"^4.18.0","dotenv":"^16.0.0"},"devDependencies":{"nodemon":"^3.0.0"}}"#,
        )
        .unwrap();
        std::fs::write(dir.join("node_modules/express/package.json"), r#"{"version":"4.19.2"}"#).unwrap();

        let report = report(&dir).await;
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(report.groups.len(), 1);
        let g = &report.groups[0];
        assert!(g.note.is_none());
        let express = g.packages.iter().find(|p| p.name == "express").unwrap();
        assert_eq!(express.installed.as_deref(), Some("4.19.2"));
        assert_eq!(express.wanted, "^4.18.0");
        assert!(g.packages.iter().any(|p| p.name == "dotenv" && p.installed.is_none()));
        assert!(g.packages.iter().any(|p| p.name == "nodemon" && p.dev));
    }

    #[test]
    fn install_command_is_picked_from_files() {
        use crate::deployer::builder::effective_install_cmd;
        let dir = std::env::temp_dir().join(format!("webdep-install-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(effective_install_cmd(&dir, ""), None);
        std::fs::write(dir.join("requirements.txt"), "requests\n").unwrap();
        assert_eq!(effective_install_cmd(&dir, "").as_deref(), Some("pip install -r requirements.txt"));
        assert_eq!(effective_install_cmd(&dir, "make deps").as_deref(), Some("make deps"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
