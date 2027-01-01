//! Several versions of one language on a server, side by side.
//!
//! Node.js, Java, Go, Rust and .NET publish ready-made Linux downloads. The panel installs a chosen
//! version into its own folder, `/usr/local/lib/webdep-modules/<module>/<version>`, and links its
//! commands into `/usr/local/bin`, which comes before the system's `/usr/bin`. So:
//!
//! * the package manager's copy stays where it is and works again as soon as the links are gone;
//! * switching back and forth only changes links;
//! * an admin removes an old version when nothing needs it any more. Nothing is removed on its own.
//!
//! Every download is checked against the checksum its maker publishes, and the new version must
//! run on this server before any link changes.

// Installing runs only on Linux; other systems keep the code for the tests.
#![cfg_attr(not(target_os = "linux"), allow(dead_code, unused_imports))]

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::module_releases::{compare, fetch_text, is_plain_version, version_number};
use super::modules::ModuleInstallResult;

/// Where the panel keeps the versions it installs.
pub const STORE: &str = "/usr/local/lib/webdep-modules";
#[cfg(unix)]
pub const JAVA_STORE: &str = "/usr/local/lib/webdep-modules/java";
const LINKS: &str = "/usr/local/bin";
/// Name of the package manager's copy in requests (`node@system`).
pub const SYSTEM: &str = "system";
/// Name of a copy someone installed with the language's own installer (rustup) in requests.
pub const MANUAL: &str = "manual";

/// Puts `/usr/local/bin` ahead of every `.cargo/bin` in a search path. rustup's folder came first
/// in the services WebDep wrote before, so a version chosen in the panel was never the one found.
/// `None` when the order is already right.
pub fn links_before_cargo(path: &str) -> Option<String> {
    let mut dirs: Vec<&str> = path.split(':').collect();
    let cargo = dirs.iter().position(|d| d.trim_end_matches('/').ends_with("/.cargo/bin"))?;
    if dirs.iter().position(|d| *d == LINKS).is_some_and(|links| links < cargo) {
        return None;
    }
    dirs.retain(|d| *d != LINKS);
    dirs.insert(cargo, LINKS);
    Some(dirs.join(":"))
}

/// One installed copy of a module.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleCopy {
    pub version: String,
    /// `panel` (installed here, own folder), `system` (package manager) or `manual` (rustup).
    pub source: String,
    /// The copy that new starts and deployments use.
    pub active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum VersionAction {
    Install,
    Use,
    Remove,
}

struct Tool {
    id: &'static str,
    /// Folder inside an installed version that holds its commands.
    bin_dir: &'static str,
    /// Commands to link. The first one must exist and identifies the module.
    commands: &'static [&'static str],
    version_args: &'static [&'static str],
}

const TOOLS: &[Tool] = &[
    Tool { id: "node", bin_dir: "bin", commands: &["node", "npm", "npx", "corepack"], version_args: &["--version"] },
    Tool { id: "java", bin_dir: "bin", commands: &["java", "javac", "jar", "javadoc", "jshell", "jlink", "jpackage", "jcmd", "keytool"], version_args: &["-version"] },
    Tool { id: "go", bin_dir: "bin", commands: &["go", "gofmt"], version_args: &["version"] },
    Tool { id: "rust", bin_dir: "bin", commands: &["rustc", "cargo", "rustdoc", "rustfmt", "cargo-fmt", "cargo-clippy", "clippy-driver"], version_args: &["--version"] },
    Tool { id: "dotnet", bin_dir: "", commands: &["dotnet"], version_args: &["--version"] },
];

fn tool(id: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.id == id)
}

/// Whether versions of `id` can be installed from their maker's downloads on such a server.
/// Alpine is left out: these downloads need glibc.
pub fn supported(id: &str, os: &str, arch: &str, package_manager: &str) -> bool {
    tool(id).is_some() && os == "linux" && matches!(arch, "x86_64" | "aarch64") && package_manager != "apk"
}

/// Splits `node@26.15.1` or `node@system`; `None` when either half is not acceptable.
pub fn parse_target(target: &str) -> Option<(&str, &str)> {
    let (id, version) = target.split_once('@')?;
    (tool(id).is_some() && (version == SYSTEM || version == MANUAL || is_plain_version(version))).then_some((id, version))
}

/// The folders to work in, so the tests can use their own.
struct Place {
    store: PathBuf,
    links: PathBuf,
    system: PathBuf,
    /// Where rustup puts its commands.
    cargo: Vec<PathBuf>,
}

impl Place {
    fn server() -> Self {
        let mut cargo = vec![PathBuf::from("/root/.cargo/bin")];
        cargo.extend(std::env::var_os("HOME").map(|h| Path::new(&h).join(".cargo/bin")));
        Place { store: STORE.into(), links: LINKS.into(), system: "/usr/bin".into(), cargo }
    }

    fn version_dir(&self, tool: &Tool, version: &str) -> PathBuf {
        self.store.join(tool.id).join(version)
    }

    fn command(&self, tool: &Tool, version: &str, name: &str) -> PathBuf {
        self.version_dir(tool, version).join(tool.bin_dir).join(name)
    }

    /// Versions the panel installed, newest first.
    fn installed(&self, tool: &Tool) -> Vec<String> {
        let mut found: Vec<String> = std::fs::read_dir(self.store.join(tool.id))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|v| is_plain_version(v) && self.command(tool, v, tool.commands[0]).is_file())
            .collect();
        found.sort_by(|a, b| compare(b, a));
        found
    }

    /// The version a link in `/usr/local/bin` points to, when it is one of ours.
    fn linked(&self, tool: &Tool, name: &str) -> Option<String> {
        let target = std::fs::read_link(self.links.join(name)).ok()?;
        let rest = target.strip_prefix(self.store.join(tool.id)).ok()?;
        rest.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned())
    }

    fn system_command(&self, tool: &Tool) -> Option<PathBuf> {
        let path = self.system.join(tool.commands[0]);
        path.is_file().then_some(path)
    }

    /// A copy from rustup. It is used ahead of the package manager's when nothing is linked.
    fn manual_command(&self, tool: &Tool) -> Option<PathBuf> {
        if tool.id != "rust" {
            return None;
        }
        self.cargo.iter().map(|d| d.join(tool.commands[0])).find(|p| p.is_file())
    }

    fn copies(&self, tool: &Tool) -> Vec<ModuleCopy> {
        let linked = self.linked(tool, tool.commands[0]);
        let unlinked = linked.is_none() && !self.links.join(tool.commands[0]).exists();
        let manual = self.manual_command(tool);
        let mut copies: Vec<ModuleCopy> = self
            .installed(tool)
            .into_iter()
            .map(|version| ModuleCopy { active: linked.as_ref() == Some(&version), version, source: "panel".into() })
            .collect();
        let outside = [(MANUAL, &manual, unlinked), (SYSTEM, &self.system_command(tool), unlinked && manual.is_none())];
        for (source, path, active) in outside {
            let Some(path) = path else { continue };
            let banner = run_version(path, tool.version_args).unwrap_or_default();
            copies.push(ModuleCopy { version: version_number(&banner).unwrap_or_default(), source: source.into(), active });
        }
        copies
    }
}

/// First line a command prints when asked for its version, or what went wrong.
fn run_version(path: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new(path).args(args).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
    let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").to_string())
    } else {
        Err(text.trim().chars().take(600).collect())
    }
}

/// Every copy of `id` on this server (empty for modules without version choices).
pub fn copies(id: &str) -> Vec<ModuleCopy> {
    if !cfg!(target_os = "linux") {
        return Vec::new();
    }
    tool(id).map(|t| Place::server().copies(t)).unwrap_or_default()
}

/// A file to download and the checksum its maker publishes for it.
#[derive(Debug, PartialEq)]
struct Download {
    /// The exact version, which for Java can have one more number than the one asked for.
    version: String,
    url: String,
    checksum: String,
}

/// The checksum of `file` in a `<hash>  <file>` list.
fn checksum_of(list: &str, file: &str) -> Option<String> {
    list.lines().find_map(|l| {
        let (hash, name) = l.split_once(char::is_whitespace)?;
        (name.trim().trim_start_matches('*') == file).then(|| hash.to_string())
    })
}

fn dotnet_download(body: &str, version: &str, rid: &str) -> Option<Download> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let sdk = v["releases"].as_array()?.iter().flat_map(|r| r["sdks"].as_array().into_iter().flatten().chain([&r["sdk"]])).find(|s| s["version"] == version)?;
    let name = format!("dotnet-sdk-{rid}.tar.gz");
    let file = sdk["files"].as_array()?.iter().find(|f| f["name"] == name.as_str())?;
    Some(Download { version: version.into(), url: file["url"].as_str()?.into(), checksum: file["hash"].as_str()?.into() })
}

/// The version in a Temurin release name: `jdk-21.0.3+9`, or `jdk8u402-b06` (8.0.402) for Java 8.
fn java_version(name: &str) -> Option<String> {
    let name = name.trim_start_matches("jdk").trim_start_matches('-');
    let version = match name.split_once('u') {
        Some((major, rest)) => format!("{major}.0.{}", rest.split('-').next()?),
        None => name.split('+').next()?.to_string(),
    };
    is_plain_version(&version).then_some(version)
}

/// The release called exactly `wanted` in a Temurin list, else the first (newest) one in it.
fn java_download(body: &str, wanted: &str) -> Option<Download> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let found: Vec<Download> = v
        .as_array()?
        .iter()
        .filter_map(|release| {
            // One build as `binary` in the "latest" list, `binaries` in the list of a version.
            let binary = release["binaries"].get(0).unwrap_or(&release["binary"]);
            let package = &binary["package"];
            let version = java_version(release["release_name"].as_str()?)?;
            Some(Download { version, url: package["link"].as_str()?.into(), checksum: package["checksum"].as_str()?.into() })
        })
        .collect();
    let exact = found.iter().position(|d| d.version == wanted).unwrap_or(0);
    found.into_iter().nth(exact)
}

/// Where Temurin lists `version`: exactly that one (`21.0.3`), or the newest of a line (`21`).
fn java_list_url(version: &str, arch: &str) -> String {
    let parts: Vec<u32> = version.split('.').filter_map(|p| p.parse().ok()).collect();
    let build = format!("architecture={arch}&image_type=jdk&os=linux&vendor=eclipse");
    match parts[..] {
        [a, b, c, ..] => format!(
            "https://api.adoptium.net/v3/assets/version/%5B{a}.{b}.{c},{a}.{b}.{}%29?{build}&release_type=ga&sort_order=DESC&page_size=10",
            c.saturating_add(1)
        ),
        _ => format!("https://api.adoptium.net/v3/assets/latest/{}/hotspot?{build}", parts.first().unwrap_or(&0)),
    }
}

/// Finds the official download of `version` for this processor.
fn find_download(id: &str, version: &str, arch: &str) -> Result<Download, String> {
    let arm = arch == "aarch64";
    let missing = || format!("{id} {version} has no download for this server ({arch}). Check that this version exists.");
    let fetch_text = |url: &str| fetch_text(url).map_err(|e| if e.contains("error: 404") { missing() } else { e });
    let found = match id {
        "node" => {
            let base = format!("https://nodejs.org/dist/v{version}");
            let file = format!("node-v{version}-linux-{}.tar.gz", if arm { "arm64" } else { "x64" });
            let checksum = checksum_of(&fetch_text(&format!("{base}/SHASUMS256.txt"))?, &file).ok_or_else(missing)?;
            Download { version: version.into(), url: format!("{base}/{file}"), checksum }
        }
        "go" => {
            let url = format!("https://dl.google.com/go/go{version}.linux-{}.tar.gz", if arm { "arm64" } else { "amd64" });
            let checksum = fetch_text(&format!("{url}.sha256"))?.trim().to_string();
            Download { version: version.into(), url, checksum }
        }
        "rust" => {
            let file = format!("rust-{version}-{arch}-unknown-linux-gnu.tar.gz");
            let url = format!("https://static.rust-lang.org/dist/{file}");
            let checksum = checksum_of(&fetch_text(&format!("{url}.sha256"))?, &file).ok_or_else(missing)?;
            Download { version: version.into(), url, checksum }
        }
        "java" => {
            let url = java_list_url(version, if arm { "aarch64" } else { "x64" });
            java_download(&fetch_text(&url)?, version).ok_or_else(missing)?
        }
        "dotnet" => {
            let channel = version.split('.').take(2).collect::<Vec<_>>().join(".");
            let url = format!("https://builds.dotnet.microsoft.com/dotnet/release-metadata/{channel}/releases.json");
            dotnet_download(&fetch_text(&url)?, version, if arm { "linux-arm64" } else { "linux-x64" }).ok_or_else(missing)?
        }
        _ => return Err(missing()),
    };
    // Both end up in paths and commands, so they are checked even though they come from the maker.
    if !is_plain_version(&found.version) || !found.url.starts_with("https://") {
        return Err(format!("The download list for {id} {version} was not understood"));
    }
    Ok(found)
}

/// Compares a file with a SHA-256 or SHA-512 checksum in hex.
fn verify_checksum(file: &Path, expected: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256, Sha512};
    let open = || std::fs::File::open(file).map_err(|e| format!("Could not read the download: {e}"));
    let read = |e: std::io::Error| format!("Could not read the download: {e}");
    let actual = match expected.len() {
        64 => {
            let mut h = Sha256::new();
            std::io::copy(&mut open()?, &mut h).map_err(read)?;
            hex::encode(h.finalize())
        }
        128 => {
            let mut h = Sha512::new();
            std::io::copy(&mut open()?, &mut h).map_err(read)?;
            hex::encode(h.finalize())
        }
        _ => return Err("The published checksum was not understood".into()),
    };
    if actual.eq_ignore_ascii_case(expected) {
        Ok(())
    } else {
        Err("The download does not match its published checksum, so it was not installed".into())
    }
}

#[cfg(unix)]
mod sys {
    use super::*;

    /// One change at a time: two installs would fight over the same links.
    static BUSY: Mutex<()> = Mutex::new(());

    impl Place {
        /// Runs a command with the rights needed to change system folders.
        fn run(&self, program: &str, args: &[&str]) -> Result<String, String> {
            let sudo = self.store == Path::new(STORE) && !super::super::modules::is_effective_root();
            super::super::modules::run_pkg_cmd(sudo, program, args, &[])
        }

        fn remove_tree(&self, dir: &Path) -> Result<(), String> {
            self.run("rm", &["-rf", "--", &dir.to_string_lossy()]).map(|_| ())
        }

        /// Points the commands in `/usr/local/bin` at `version`.
        pub(super) fn activate(&self, tool: &Tool, version: &str) -> Result<(), String> {
            let main = self.links.join(tool.commands[0]);
            if main.symlink_metadata().is_ok() && self.linked(tool, tool.commands[0]).is_none() {
                return Err(format!("{} was put there by hand. Move or delete it first, then try again.", main.display()));
            }
            for name in tool.commands {
                let target = self.command(tool, version, name);
                let link = self.links.join(name);
                let ours = self.linked(tool, name).is_some();
                if target.exists() && (ours || link.symlink_metadata().is_err()) {
                    self.run("ln", &["-sfn", &target.to_string_lossy(), &link.to_string_lossy()])?;
                } else if ours {
                    // The version before had this command, the new one does not.
                    self.run("rm", &["-f", &link.to_string_lossy()])?;
                }
            }
            Ok(())
        }

        /// Removes our links, so the system's copy is used again.
        pub(super) fn deactivate(&self, tool: &Tool) -> Result<(), String> {
            for name in tool.commands.iter().filter(|n| self.linked(tool, n).is_some()) {
                self.run("rm", &["-f", &self.links.join(name).to_string_lossy()])?;
            }
            Ok(())
        }

        /// Puts the links back to an earlier state.
        fn restore(&self, tool: &Tool, before: Option<&str>) {
            let res = match before {
                Some(v) => self.activate(tool, v),
                None => self.deactivate(tool),
            };
            if let Err(e) = res {
                tracing::warn!("Could not restore the {} links: {e}", tool.id);
            }
        }

        /// Downloads, checks and unpacks a version into its folder. Does not touch any link.
        pub(super) fn unpack(&self, tool: &Tool, download: &Download) -> Result<(), String> {
            let home = self.store.join(tool.id);
            let stage = home.join(".new");
            let archive = stage.join("download.tar.gz");
            let out = stage.join("out");
            let (stage_s, archive_s, out_s) = (stage.to_string_lossy(), archive.to_string_lossy(), out.to_string_lossy());
            // A leftover from an install that a restart cut off.
            self.remove_tree(&stage)?;
            let steps = || -> Result<(), String> {
                self.run("mkdir", &["-p", &out_s])?;
                // The panel runs with a strict umask; apps run as another user and must get in.
                self.run("chmod", &["755", &self.store.to_string_lossy(), &home.to_string_lossy(), &stage_s])?;
                self.run("curl", &["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-time", "480", "-o", &archive_s, &download.url])
                    .map_err(|e| format!("Download failed: {e}"))?;
                self.run("chmod", &["644", &archive_s])?;
                verify_checksum(&archive, &download.checksum)?;
                match tool.id {
                    "rust" => {
                        let src = stage.join("src");
                        let src_s = src.to_string_lossy();
                        self.run("mkdir", &["-p", &src_s])?;
                        self.run("tar", &["-xzf", &archive_s, "-C", &src_s, "--strip-components=1", "--no-same-owner"])?;
                        let script = src.join("install.sh");
                        self.run("sh", &[&script.to_string_lossy(), &format!("--prefix={out_s}"), "--disable-ldconfig", "--without=rust-docs,rust-docs-json-preview"])?;
                    }
                    // Microsoft's archive has no top folder.
                    "dotnet" => {
                        self.run("tar", &["-xzf", &archive_s, "-C", &out_s, "--no-same-owner"])?;
                    }
                    _ => {
                        self.run("tar", &["-xzf", &archive_s, "-C", &out_s, "--strip-components=1", "--no-same-owner"])?;
                    }
                }
                if tool.id == "node" {
                    // Keeps `npm install -g` tools outside this version's folder and on the PATH, the
                    // way the distributions' own packages do.
                    let npmrc = out.join("lib/node_modules/npm/npmrc");
                    self.run("sh", &["-c", "printf 'prefix=/usr/local\\n' >> \"$1\"", "sh", &npmrc.to_string_lossy()])?;
                }
                self.run("chmod", &["-R", "u+rwX,go+rX,go-w", &out_s])?;
                let target = self.version_dir(tool, &download.version);
                self.remove_tree(&target)?;
                self.run("mv", &[&out_s, &target.to_string_lossy()])?;
                Ok(())
            };
            let res = steps();
            let cleaned = self.remove_tree(&stage);
            res.and(cleaned)
        }

        fn install(&self, tool: &Tool, version: &str) -> Result<String, String> {
            let before = self.linked(tool, tool.commands[0]);
            let download = find_download(tool.id, version, std::env::consts::ARCH)?;
            let version = download.version.as_str();
            if !self.installed(tool).iter().any(|v| v == version) {
                self.unpack(tool, &download)?;
                if let Err(e) = run_version(&self.command(tool, version, tool.commands[0]), tool.version_args) {
                    let _ = self.remove_tree(&self.version_dir(tool, version));
                    return Err(format!("{version} does not run on this server, so nothing was changed: {e}"));
                }
            }
            self.switch(tool, version, before.as_deref())?;
            Ok(format!("{version} is installed and in use. Older versions stay until you remove them."))
        }

        /// Links `version` and makes sure the panel now finds it.
        fn switch(&self, tool: &Tool, version: &str, before: Option<&str>) -> Result<(), String> {
            if let Err(e) = self.activate(tool, version) {
                if self.linked(tool, tool.commands[0]).as_deref() != before {
                    self.restore(tool, before);
                }
                return Err(e);
            }
            let found = super::super::modules::check_single_module(tool.id).binary_path;
            if Path::new(&found) != self.links.join(tool.commands[0]) {
                self.restore(tool, before);
                return Err(format!("Another copy at {found} is found first on this server. Remove it, then try again."));
            }
            Ok(())
        }

        fn remove(&self, tool: &Tool, version: &str) -> Result<String, String> {
            let was_active = self.linked(tool, tool.commands[0]).as_deref() == Some(version);
            if !self.version_dir(tool, version).is_dir() {
                return Ok(format!("{version} was already removed"));
            }
            if was_active {
                // Move to another copy first, so there is no moment without a working one.
                let next = self.installed(tool).into_iter().find(|v| v != version);
                match (self.manual_command(tool).or_else(|| self.system_command(tool)), next) {
                    (None, Some(next)) => self.activate(tool, &next)?,
                    _ => self.deactivate(tool)?,
                }
            }
            self.remove_tree(&self.version_dir(tool, version))?;
            Ok(if was_active {
                let now = self.copies(tool).into_iter().find(|c| c.active);
                match now {
                    Some(c) => format!("{version} removed. {} is in use now.", c.version),
                    None => format!("{version} removed. No other version is installed."),
                }
            } else {
                format!("{version} removed")
            })
        }
    }

    pub fn apply(target: &str, action: VersionAction) -> Result<String, String> {
        let (id, version) = parse_target(target).ok_or("Unknown module or version")?;
        let tool = tool(id).ok_or("Unknown module")?;
        let pm = super::super::modules::detect_package_manager();
        if !supported(id, std::env::consts::OS, std::env::consts::ARCH, &pm) {
            return Err("Choosing versions works on Linux servers (x86_64 and ARM64) other than Alpine.".into());
        }
        let _busy = BUSY.lock().unwrap_or_else(|p| p.into_inner());
        let place = Place::server();
        if version == MANUAL {
            let Some(path) = place.manual_command(tool) else {
                return Err("This server has no copy installed by hand".into());
            };
            if action != VersionAction::Use {
                return Err(format!("{} was installed by hand. Remove it with its own installer: rustup self uninstall", path.display()));
            }
            place.deactivate(tool)?;
            return Ok(format!("The copy at {} is in use now", path.display()));
        }
        match (action, version == SYSTEM) {
            (VersionAction::Install, false) => place.install(tool, version),
            (VersionAction::Use, false) => {
                if !place.installed(tool).iter().any(|v| v == version) {
                    return Err(format!("{version} is not installed on this server"));
                }
                let before = place.linked(tool, tool.commands[0]);
                place.switch(tool, version, before.as_deref())?;
                Ok(format!("{version} is in use now"))
            }
            (VersionAction::Remove, false) => place.remove(tool, version),
            (VersionAction::Use, true) => {
                if place.system_command(tool).is_none() {
                    return Err("This server has no package manager copy".into());
                }
                if let Some(path) = place.manual_command(tool) {
                    return Err(format!("The copy at {} is used ahead of the package manager's. Remove it first: rustup self uninstall", path.display()));
                }
                place.deactivate(tool)?;
                Ok("The package manager's version is in use now".into())
            }
            (VersionAction::Remove, true) => super::super::module_updates::remove_owning_package(&pm, "/usr/bin", tool.commands[0]),
            (VersionAction::Install, true) => Err("Use the normal install for the package manager's version".into()),
        }
    }

    /// Removes every version the panel installed. The package manager's copy is not touched.
    pub fn remove_all(id: &str) -> Result<(), String> {
        let Some(tool) = tool(id) else { return Ok(()) };
        let place = Place::server();
        let _busy = BUSY.lock().unwrap_or_else(|p| p.into_inner());
        if place.store.join(id).is_dir() {
            place.deactivate(tool)?;
            place.remove_tree(&place.store.join(id))?;
        }
        Ok(())
    }
}

#[cfg(unix)]
pub use sys::remove_all;

/// Runs one action on each `module@version` target. Blocking, and an install can take minutes.
pub fn apply_sync(targets: &[String], action: VersionAction) -> Vec<ModuleInstallResult> {
    targets
        .iter()
        .map(|target| {
            #[cfg(unix)]
            let res = sys::apply(target, action);
            #[cfg(not(unix))]
            let res: Result<String, String> = {
                let _ = action;
                Err("Choosing versions works on Linux servers.".into())
            };
            let (success, message) = match res {
                Ok(m) => (true, m),
                Err(m) => (false, m),
            };
            ModuleInstallResult { module_id: target.clone(), success, already_installed: false, message, output: String::new() }
        })
        .collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn place(name: &str) -> (Place, PathBuf) {
        let root = std::env::temp_dir().join(format!("webdep-modver-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let p = Place { store: root.join("store"), links: root.join("links"), system: root.join("system"), cargo: vec![root.join("home/.cargo/bin")] };
        std::fs::create_dir_all(&p.links).unwrap();
        std::fs::create_dir_all(&p.system).unwrap();
        (p, root)
    }

    fn script(path: &Path, says: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("#!/bin/sh\necho '{says}'\n")).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn active(p: &Place, t: &Tool) -> Vec<String> {
        p.copies(t).into_iter().filter(|c| c.active).map(|c| format!("{}:{}", c.source, c.version)).collect()
    }

    #[test]
    fn switches_between_versions_and_back_to_the_system_copy() {
        let (p, root) = place("switch");
        let node = tool("node").unwrap();
        script(&p.system.join("node"), "v22.1.0");
        for v in ["24.2.0", "26.15.1"] {
            script(&p.command(node, v, "node"), v);
        }
        // Only the older one ships corepack.
        script(&p.command(node, "24.2.0", "corepack"), "x");
        assert_eq!(p.installed(node), ["26.15.1", "24.2.0"]);
        assert_eq!(active(&p, node), ["system:22.1.0"]);

        p.activate(node, "24.2.0").unwrap();
        assert_eq!(active(&p, node), ["panel:24.2.0"]);
        assert!(p.links.join("corepack").exists());
        p.activate(node, "26.15.1").unwrap();
        assert_eq!(active(&p, node), ["panel:26.15.1"]);
        assert!(p.links.join("corepack").symlink_metadata().is_err(), "no dead link is left behind");

        p.deactivate(node).unwrap();
        assert_eq!(active(&p, node), ["system:22.1.0"]);
        assert_eq!(p.copies(node).len(), 3, "switching removes nothing");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_rustup_copy_steps_aside_for_a_chosen_version_and_comes_back() {
        let (p, root) = place("rustup");
        let rust = tool("rust").unwrap();
        script(&p.system.join("rustc"), "rustc 1.75.0");
        script(&p.cargo[0].join("rustc"), "rustc 1.90.0 (abc 2025-09-14)");
        script(&p.command(rust, "1.100.1", "rustc"), "rustc 1.100.1");
        assert_eq!(active(&p, rust), ["manual:1.90.0"], "rustup's copy is found before the system's");

        p.activate(rust, "1.100.1").unwrap();
        assert_eq!(active(&p, rust), ["panel:1.100.1"]);
        assert_eq!(p.copies(rust).len(), 3);
        p.deactivate(rust).unwrap();
        assert_eq!(active(&p, rust), ["manual:1.90.0"]);
        // Other languages have no such copy.
        assert!(p.manual_command(tool("go").unwrap()).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn chosen_versions_are_found_before_rustup() {
        let old = "/home/u/.cargo/bin:/root/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/bin";
        let new = links_before_cargo(old).unwrap();
        assert_eq!(new, "/usr/local/bin:/home/u/.cargo/bin:/root/.cargo/bin:/usr/local/sbin:/usr/bin");
        assert_eq!(links_before_cargo(&new), None);
        assert_eq!(links_before_cargo("/usr/bin:/root/.cargo/bin").as_deref(), Some("/usr/bin:/usr/local/bin:/root/.cargo/bin"));
        assert_eq!(links_before_cargo("/usr/local/bin:/usr/bin"), None);
    }

    #[test]
    fn files_put_in_place_by_hand_are_never_replaced() {
        let (p, root) = place("manual");
        let node = tool("node").unwrap();
        script(&p.command(node, "26.15.1", "node"), "v26.15.1");
        script(&p.command(node, "26.15.1", "npm"), "11");
        script(&p.links.join("node"), "v20.0.0");
        assert!(p.activate(node, "26.15.1").unwrap_err().contains("by hand"));
        assert!(p.linked(node, "node").is_none());

        // A foreign npm next to our node stays as it is.
        std::fs::remove_file(p.links.join("node")).unwrap();
        script(&p.links.join("npm"), "mine");
        p.activate(node, "26.15.1").unwrap();
        assert_eq!(p.linked(node, "node").as_deref(), Some("26.15.1"));
        p.deactivate(node).unwrap();
        assert!(p.links.join("npm").is_file());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn targets_and_servers_are_checked() {
        assert_eq!(parse_target("node@26.15.1"), Some(("node", "26.15.1")));
        assert_eq!(parse_target("java@system"), Some(("java", "system")));
        assert_eq!(parse_target("rust@manual"), Some(("rust", "manual")));
        for bad in ["node", "node@", "node@../..", "node@1;id", "postgres@19.0", "@1.2"] {
            assert_eq!(parse_target(bad), None, "{bad}");
        }
        assert!(supported("go", "linux", "aarch64", "apt-get"));
        assert!(!supported("go", "linux", "x86_64", "apk"));
        assert!(!supported("go", "macos", "aarch64", "none"));
        assert!(!supported("php", "linux", "x86_64", "apt-get"));
    }

    #[test]
    fn download_lists_are_read() {
        let sums = "aa  node-v26.15.1-linux-x64-musl.tar.gz\nbb  node-v26.15.1-linux-x64.tar.gz\n";
        assert_eq!(checksum_of(sums, "node-v26.15.1-linux-x64.tar.gz").as_deref(), Some("bb"));
        let java = r#"[{"release_name":"jdk-25.0.5.1+2","binary":{"package":{"link":"https://github.com/a.tar.gz","checksum":"cc"}}}]"#;
        assert_eq!(java_download(java, "25").unwrap().version, "25.0.5.1");
        let list = r#"[{"release_name":"jdk-25.0.5.1+2","binaries":[{"package":{"link":"https://x/1","checksum":"a1"}}]},
            {"release_name":"jdk-25.0.5+9","binaries":[{"package":{"link":"https://x/0","checksum":"a0"}}]}]"#;
        assert_eq!(java_download(list, "25.0.5").unwrap().checksum, "a0");
        assert!(java_download("[]", "25.0.5").is_none());
        assert_eq!(java_version("jdk8u402-b06").as_deref(), Some("8.0.402"));
        assert_eq!(java_version("jdk-21+35").as_deref(), Some("21"));
        assert!(java_list_url("21.0.3", "x64").contains("/version/%5B21.0.3,21.0.4%29?"));
        assert!(java_list_url("21", "x64").contains("/latest/21/"));
        let dotnet = r#"{"releases":[{"sdks":[{"version":"10.0.405","files":[{"name":"dotnet-sdk-linux-x64.tar.gz","url":"https://x/a","hash":"dd"}]}]}]}"#;
        assert_eq!(dotnet_download(dotnet, "10.0.405", "linux-x64").unwrap().checksum, "dd");
        assert!(dotnet_download(dotnet, "10.0.404", "linux-x64").is_none());
    }

    #[test]
    fn a_changed_download_is_refused() {
        let file = std::env::temp_dir().join(format!("webdep-modver-sum-{}", std::process::id()));
        std::fs::write(&file, b"abc").unwrap();
        assert!(verify_checksum(&file, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad").is_ok());
        assert!(verify_checksum(&file, &"0".repeat(64)).unwrap_err().contains("does not match"));
        assert!(verify_checksum(&file, "").is_err());
        std::fs::remove_file(file).unwrap();
    }

    /// Reads the makers' lists for older versions: `cargo test older_versions -- --ignored`.
    #[test]
    #[ignore]
    fn older_versions_are_found() {
        for (id, version) in [("node", "18.20.4"), ("go", "1.20"), ("go", "1.21.0"), ("rust", "1.75.0"), ("java", "21.0.3"), ("java", "8.0.402"), ("dotnet", "6.0.428")] {
            for arch in ["x86_64", "aarch64"] {
                let d = find_download(id, version, arch).unwrap();
                println!("{id} {version} {arch}: {} {}", d.version, d.url);
                assert_eq!(d.version, version, "{id}");
                assert!(matches!(d.checksum.len(), 64 | 128));
            }
        }
        for (id, version) in [("node", "18.99.0"), ("go", "1.20.99"), ("rust", "1.75.9"), ("java", "21.0.99"), ("dotnet", "6.0.999"), ("dotnet", "99.0.1")] {
            let err = find_download(id, version, "x86_64").unwrap_err();
            assert!(err.contains("Check that this version exists"), "{id} {version}: {err}");
        }
    }

    /// Downloads the real files (about 1 GB): `cargo test official_downloads -- --ignored`.
    #[test]
    #[ignore]
    fn official_downloads_unpack() {
        let mut map = super::super::module_releases::ReleaseMap::new();
        super::super::module_releases::fetch_all(&mut map, crate::db::now()).unwrap();
        for t in TOOLS {
            let version = &super::super::module_releases::recommended(&map[t.id]).unwrap().version;
            for arch in ["x86_64", "aarch64"] {
                let d = find_download(t.id, version, arch).unwrap();
                println!("{} {arch}: {} {}", t.id, d.version, d.url);
                if arch != std::env::consts::ARCH {
                    continue;
                }
                let (p, root) = place(t.id);
                p.unpack(t, &d).unwrap();
                let missing: Vec<_> = t.commands.iter().filter(|c| !p.command(t, &d.version, c).exists()).collect();
                println!("  without: {missing:?}");
                assert_eq!(p.installed(t), [d.version.clone()]);
                p.activate(t, &d.version).unwrap();
                assert_eq!(p.linked(t, t.commands[0]), Some(d.version.clone()));
                if cfg!(target_os = "linux") {
                    println!("  {}", run_version(&p.links.join(t.commands[0]), t.version_args).unwrap());
                }
                std::fs::remove_dir_all(root).unwrap();
            }
        }
    }
}
