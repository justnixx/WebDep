//! Updates for built-in VPS modules (Java, Node.js, Git...).
//!
//! A module can be updated from the panel when its binary belongs to an OS package: the package
//! manager says which package owns the file and whether its index has a newer version. Tools
//! installed another way (tarballs, nvm, rustup, SDKMAN...) show no update; their own updater
//! handles them.
//!
//! Supported: apt-get (dpkg), dnf/yum (rpm) and apk. pacman is left out on purpose: Arch does
//! not support upgrading one package against a refreshed database (partial upgrades break
//! systems), so it is updated with a full `pacman -Syu` outside the panel.
//!
//! Every query reads the local package index, which is refreshed on Rescan
//! ([`refresh_package_index`], at most every few minutes) and before each update.

// The parsers run only on Unix nodes; Windows builds keep them for the tests.
#![cfg_attr(not(unix), allow(dead_code))]

use super::modules::{ModuleInstallResult, NodeModuleStatus};

/// Version as shown in the panel: epoch and distro revision removed
/// (`1:21.0.5-1ubuntu1` -> `21.0.5`, `2.45.3-r0` -> `2.45.3`).
pub fn display_version(v: &str) -> String {
    let v = v.trim();
    let v = match v.split_once(':') {
        Some((epoch, rest)) if !epoch.is_empty() && epoch.chars().all(|c| c.is_ascii_digit()) => rest,
        _ => v,
    };
    match v.rsplit_once('-') {
        Some((upstream, _)) if !upstream.is_empty() => upstream.to_string(),
        _ => v.to_string(),
    }
}

/// `dpkg -S <path>` output -> owning package (`openjdk-25-jre-headless:arm64: /usr/...`).
fn parse_dpkg_owner(out: &str) -> Option<String> {
    out.lines()
        .filter(|l| !l.starts_with("diversion "))
        .find_map(|l| l.split_once(": ").map(|(pkgs, _)| pkgs))
        .and_then(|pkgs| pkgs.split(',').next())
        .map(|p| p.trim().split(':').next().unwrap_or("").to_string())
        .filter(|p| !p.is_empty())
}

/// `apt-cache policy <pkg>` output -> (installed, candidate).
fn parse_apt_policy(out: &str) -> Option<(String, String)> {
    let field = |name: &str| {
        out.lines()
            .find_map(|l| l.trim().strip_prefix(name).map(|v| v.trim().to_string()))
            .filter(|v| !v.is_empty() && v != "(none)")
    };
    Some((field("Installed:")?, field("Candidate:")?))
}

/// `dnf/yum list --upgrades <pkg>` output -> newer version (`java-21-openjdk.x86_64  1:21.0.6-1.fc41  updates`).
fn parse_rpm_upgrade(out: &str, pkg: &str) -> Option<String> {
    let prefix = format!("{pkg}.");
    out.lines().find_map(|l| {
        let mut cols = l.split_whitespace();
        let name = cols.next()?;
        if name.starts_with(&prefix) { cols.next().map(str::to_string) } else { None }
    })
}

/// `apk info --who-owns <path>` output -> package name (`/usr/bin/git is owned by git-2.45.2-r0`).
fn parse_apk_owner(out: &str) -> Option<String> {
    let line = out.lines().find(|l| !l.trim().is_empty())?;
    let pkgver = line.rsplit_once(" is owned by ").map_or(line, |(_, p)| p).trim();
    // name-version-rN: drop the last two dash-separated parts.
    let (rest, _rel) = pkgver.rsplit_once('-')?;
    let (name, _ver) = rest.rsplit_once('-')?;
    Some(name.to_string()).filter(|n| !n.is_empty())
}

/// `apk version <pkg>` output -> newer version (`git-2.45.2-r0   < 2.45.3-r0`).
fn parse_apk_upgrade(out: &str, pkg: &str) -> Option<String> {
    let prefix = format!("{pkg}-");
    out.lines().find_map(|l| {
        let mut cols = l.split_whitespace();
        let installed = cols.next()?;
        (installed.starts_with(&prefix) && cols.next()? == "<").then(|| cols.next().map(str::to_string)).flatten()
    })
}

#[cfg(unix)]
mod sys {
    use super::*;
    use std::process::{Command, Stdio};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    /// Runs a read-only query; its stdout when it exits successfully.
    fn query(program: &str, args: &[&str]) -> Option<String> {
        let out = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .env("LC_ALL", "C")
            .output()
            .ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    }

    /// The package that owns `binary` (its real path, after symlinks such as /etc/alternatives).
    fn owning_package(pm: &str, binary: &str) -> Option<String> {
        if binary.is_empty() {
            return None;
        }
        let real = std::fs::canonicalize(binary).ok()?;
        let real = real.to_str()?;
        match pm {
            "apt-get" => parse_dpkg_owner(&query("dpkg", &["-S", real])?),
            "dnf" | "yum" => query("rpm", &["-qf", "--qf", "%{NAME}\n", real])
                .and_then(|o| o.lines().next().map(|l| l.trim().to_string()))
                .filter(|n| !n.is_empty() && !n.contains(' ')),
            "apk" => parse_apk_owner(&query("apk", &["info", "--who-owns", real])?),
            _ => None,
        }
    }

    /// The newer version of `pkg` in the local index, if any.
    fn newer_version(pm: &str, pkg: &str) -> Option<String> {
        match pm {
            "apt-get" => {
                let (installed, candidate) = parse_apt_policy(&query("apt-cache", &["policy", pkg])?)?;
                // Only a real upgrade counts (a pinned or held candidate can be older).
                (installed != candidate
                    && Command::new("dpkg")
                        .args(["--compare-versions", &candidate, "gt", &installed])
                        .status()
                        .is_ok_and(|s| s.success()))
                .then_some(candidate)
            }
            // -C: cache only, so a scan never waits on the network.
            "dnf" => parse_rpm_upgrade(&query("dnf", &["-q", "-C", "list", "--upgrades", pkg])?, pkg),
            "yum" => parse_rpm_upgrade(&query("yum", &["-q", "-C", "list", "updates", pkg])?, pkg),
            "apk" => parse_apk_upgrade(&query("apk", &["version", pkg])?, pkg),
            _ => None,
        }
    }

    /// Fills `package` and `update_available` for an installed module.
    pub fn fill_update(pm: &str, st: &mut NodeModuleStatus) {
        if !st.installed {
            return;
        }
        if let Some(pkg) = owning_package(pm, &st.binary_path) {
            st.update_available = newer_version(pm, &pkg).map(|v| display_version(&v)).unwrap_or_default();
            st.package = pkg;
        }
    }

    /// Refreshes the package index so scans see new versions. Skipped when done in the last
    /// few minutes (Rescan can be clicked repeatedly) unless `force`.
    pub fn refresh_package_index(pm: &str, force: bool) -> Result<(), String> {
        static LAST: Mutex<Option<Instant>> = Mutex::new(None);
        const MIN_GAP: Duration = Duration::from_secs(5 * 60);
        let mut last = LAST.lock().map_err(|_| "index lock poisoned".to_string())?;
        if !force && last.is_some_and(|t| t.elapsed() < MIN_GAP) {
            return Ok(());
        }
        let use_sudo = !super::super::modules::is_effective_root();
        let run = |program: &str, args: &[&str], envs: &[(&str, &str)]| {
            super::super::modules::run_pkg_cmd(use_sudo, program, args, envs).map(|_| ())
        };
        let res = match pm {
            "apt-get" => run("apt-get", &["-o", "DPkg::Lock::Timeout=120", "update", "-y"], &[("DEBIAN_FRONTEND", "noninteractive")]),
            "dnf" | "yum" => run(pm, &["-q", "makecache"], &[]),
            "apk" => run("apk", &["update"], &[]),
            _ => Ok(()),
        };
        if res.is_ok() {
            *last = Some(Instant::now());
        }
        res
    }

    /// Upgrades one package to the newest version in the index.
    fn upgrade_package(pm: &str, pkg: &str) -> Result<String, String> {
        let use_sudo = !super::super::modules::is_effective_root();
        let (args, envs): (Vec<&str>, &[(&str, &str)]) = match pm {
            "apt-get" => (
                vec![
                    "-o", "DPkg::Lock::Timeout=120",
                    "-o", "Dpkg::Options::=--force-confdef",
                    "-o", "Dpkg::Options::=--force-confold",
                    "install", "-y", "--only-upgrade", pkg,
                ],
                &[("DEBIAN_FRONTEND", "noninteractive")],
            ),
            "dnf" | "yum" => (vec!["upgrade", "-y", pkg], &[]),
            "apk" => (vec!["add", "--upgrade", "--no-cache", pkg], &[]),
            _ => return Err(format!("Updating from the panel is not supported with {pm}")),
        };
        super::super::modules::run_pkg_cmd(use_sudo, pm, &args, envs)
    }

    /// Removes the package that owns `<dir>/<command>`.
    pub fn remove_owning_package(pm: &str, dir: &str, command: &str) -> Result<String, String> {
        let path = format!("{dir}/{command}");
        let pkg = owning_package(pm, &path)
            .ok_or_else(|| format!("{path} was not installed with {pm}, so it can't be removed from here."))?;
        let use_sudo = !super::super::modules::is_effective_root();
        let (args, envs): (Vec<&str>, &[(&str, &str)]) = match pm {
            "apt-get" => (vec!["-o", "DPkg::Lock::Timeout=120", "remove", "-y", &pkg], &[("DEBIAN_FRONTEND", "noninteractive")]),
            "dnf" | "yum" => (vec!["remove", "-y", &pkg], &[]),
            _ => return Err(format!("Removing this copy from the panel is not supported with {pm}")),
        };
        super::super::modules::run_pkg_cmd(use_sudo, pm, &args, envs)?;
        if std::path::Path::new(&path).exists() {
            Err(format!("{pkg} was removed, but {path} is still there"))
        } else {
            Ok(format!("Package {pkg} removed"))
        }
    }

    pub fn update_modules(pm: &str, ids: &[String]) -> Vec<ModuleInstallResult> {
        let catalog = super::super::modules::module_catalog();
        let mut index_refreshed = false;
        let mut results = Vec::new();
        for raw in ids {
            let id = raw.trim().to_ascii_lowercase();
            let fail = |id: &str, msg: String, output: String| ModuleInstallResult {
                module_id: id.to_string(),
                success: false,
                already_installed: false,
                message: msg,
                output,
            };
            if !catalog.iter().any(|c| c.id == id) {
                results.push(fail(&id, "Unknown module id".into(), String::new()));
                continue;
            }
            let before = super::super::modules::check_single_module(&id);
            if !before.installed {
                results.push(fail(&id, "Not installed".into(), String::new()));
                continue;
            }
            let Some(pkg) = owning_package(pm, &before.binary_path) else {
                results.push(fail(
                    &id,
                    format!("{} was not installed with {pm}, so it can't be updated from here. Update it the way it was installed.", before.binary_path),
                    String::new(),
                ));
                continue;
            };
            let mut warning = String::new();
            if !index_refreshed {
                index_refreshed = true;
                if let Err(e) = refresh_package_index(pm, true) {
                    warning = format!("[package index refresh warning]\n{e}\n");
                }
            }
            if newer_version(pm, &pkg).is_none() {
                results.push(ModuleInstallResult {
                    module_id: id,
                    success: true,
                    already_installed: true,
                    message: format!("Already up to date ({})", before.version),
                    output: warning,
                });
                continue;
            }
            let res = upgrade_package(pm, &pkg);
            let after = super::super::modules::check_single_module(&id);
            results.push(match res {
                Ok(out) => ModuleInstallResult {
                    module_id: id,
                    success: after.installed,
                    already_installed: false,
                    message: if after.installed {
                        format!("Updated {pkg} ({} -> {})", before.version, after.version)
                    } else {
                        format!("{pkg} was upgraded, but the check now reports: {}", after.details)
                    },
                    output: out,
                },
                Err(e) => fail(&id, format!("Updating {pkg} with {pm} failed"), format!("{warning}{e}")),
            });
        }
        results
    }
}

/// Fills `package` and `update_available` for each installed module (no-op off Unix).
pub fn fill_updates(pm: &str, modules: &mut [NodeModuleStatus]) {
    #[cfg(unix)]
    for st in modules.iter_mut() {
        sys::fill_update(pm, st);
    }
    #[cfg(not(unix))]
    let _ = (pm, modules);
}

/// Refreshes the package index (throttled unless `force`). No-op off Unix.
pub fn refresh_package_index(pm: &str, force: bool) -> Result<(), String> {
    #[cfg(unix)]
    return sys::refresh_package_index(pm, force);
    #[cfg(not(unix))]
    {
        let _ = (pm, force);
        Ok(())
    }
}

#[cfg(unix)]
pub use sys::remove_owning_package;

/// Updates the given built-in modules through the package manager.
pub fn update_node_modules_sync(ids: &[String]) -> Vec<ModuleInstallResult> {
    #[cfg(unix)]
    return sys::update_modules(&super::modules::detect_package_manager(), ids);
    #[cfg(not(unix))]
    ids.iter()
        .map(|id| ModuleInstallResult {
            module_id: id.clone(),
            success: false,
            already_installed: false,
            message: "Updating from the panel works on Linux VPS nodes (apt/dnf/yum/apk).".into(),
            output: String::new(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_shown_without_epoch_or_revision() {
        assert_eq!(display_version("1:21.0.5-1ubuntu1"), "21.0.5");
        assert_eq!(display_version("22.23.5-1nodesource1"), "22.23.5");
        assert_eq!(display_version("2.45.3-r0"), "2.45.3");
        assert_eq!(display_version("25.0.6+7~us1-0ubuntu1~24.04"), "25.0.6+7~us1");
        assert_eq!(display_version("1.26.8"), "1.26.8");
    }

    #[test]
    fn dpkg_owner_is_parsed() {
        assert_eq!(parse_dpkg_owner("openjdk-25-jre-headless:arm64: /usr/lib/jvm/java-25-openjdk-arm64/bin/java\n").as_deref(), Some("openjdk-25-jre-headless"));
        assert_eq!(parse_dpkg_owner("git: /usr/bin/git\n").as_deref(), Some("git"));
        assert_eq!(parse_dpkg_owner("diversion by foo from: /usr/bin/x\nfoo, bar: /usr/bin/x\n").as_deref(), Some("foo"));
        assert_eq!(parse_dpkg_owner(""), None);
    }

    #[test]
    fn apt_policy_is_parsed() {
        let out = "nodejs:\n  Installed: 22.23.4-1nodesource1\n  Candidate: 22.23.5-1nodesource1\n  Version table:\n";
        assert_eq!(parse_apt_policy(out), Some(("22.23.4-1nodesource1".into(), "22.23.5-1nodesource1".into())));
        assert_eq!(parse_apt_policy("x:\n  Installed: (none)\n  Candidate: 1.0\n"), None);
    }

    #[test]
    fn rpm_and_apk_upgrades_are_parsed() {
        let dnf = "Available Upgrades\njava-21-openjdk.x86_64   1:21.0.6.0.7-1.fc41   updates\n";
        assert_eq!(parse_rpm_upgrade(dnf, "java-21-openjdk").as_deref(), Some("1:21.0.6.0.7-1.fc41"));
        assert_eq!(parse_rpm_upgrade(dnf, "java-21"), None);
        assert_eq!(parse_apk_owner("/usr/bin/git is owned by git-2.45.2-r0\n").as_deref(), Some("git"));
        assert_eq!(parse_apk_owner("/usr/bin/node is owned by nodejs-current-23.1.0-r0\n").as_deref(), Some("nodejs-current"));
        let apk = "Installed:                                Available:\ngit-2.45.2-r0                           < 2.45.3-r0\n";
        assert_eq!(parse_apk_upgrade(apk, "git").as_deref(), Some("2.45.3-r0"));
        assert_eq!(parse_apk_upgrade("git-2.45.3-r0 = 2.45.3-r0\n", "git"), None);
    }
}
