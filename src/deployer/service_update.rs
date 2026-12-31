//! Updates a service without risking the version that works.
//!
//! A service runs from one lasting folder (`app/`) that also holds its own data, so it can't simply
//! point at a new folder the way websites do. The new version is built in its release folder
//! instead. Only when that worked are its files moved into `app/`, and every file they replace is
//! kept in `.deploy-undo` until the new version runs. Anything that goes wrong puts them back.
//!
//! Packages tied to the folder they were installed in (a Python virtual environment, an editable
//! install) can't be built elsewhere. Those services are updated in `app/`, with the same undo.

use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::fs_safe;

const UNDO_DIR: &str = ".deploy-undo";
const PYTHON_PACKAGES: &str = ".python-packages";
const VENVS: [&str; 2] = [".venv", "venv"];
/// Files only the app's folder has are lent to the build up to this much.
const SEED_MAX_BYTES: u64 = 200 * 1024 * 1024;
const SEED_MAX_FILES: usize = 20_000;

/// One entry of the undo list: something the update put at `path`.
#[derive(Serialize, Deserialize)]
struct Placed {
    path: PathBuf,
    /// Whether something was there before (kept under the same path in `old/`).
    replaced: bool,
}

/// The files an update replaced, and how to put them back. The list is on disk, so an update the
/// panel didn't live to finish can still be undone.
struct Undo {
    app: PathBuf,
    dir: PathBuf,
}

fn exists(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok()
}

fn is_real_dir(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.is_dir())
}

fn remove(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(p),
        Ok(_) => fs::remove_file(p),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Moves `from` to `to`, which must not exist. Copies when they are on different disks.
fn move_entry(from: &Path, to: &Path) -> io::Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    if is_real_dir(from) {
        fs_safe::copy_tree(from, to, false).map_err(io::Error::other)?;
    } else if fs::symlink_metadata(from)?.is_file() {
        fs_safe::copy_one_file(from, to)?;
    } else {
        return fs::rename(from, to);
    }
    remove(from)
}

impl Undo {
    fn at(deploy_dir: &Path) -> Self {
        Self { app: deploy_dir.join("app"), dir: deploy_dir.join(UNDO_DIR) }
    }

    fn begin(deploy_dir: &Path) -> Result<Self, String> {
        recover(deploy_dir)?;
        let undo = Self::at(deploy_dir);
        fs::create_dir_all(undo.dir.join("old")).map_err(|e| format!("Couldn't prepare the update: {e}"))?;
        Ok(undo)
    }

    fn old(&self, path: &Path) -> PathBuf {
        self.dir.join("old").join(path)
    }

    fn note(&self, path: &Path, replaced: bool) -> io::Result<()> {
        let mut line = serde_json::to_vec(&Placed { path: path.to_path_buf(), replaced })?;
        line.push(b'\n');
        let mut list = fs::OpenOptions::new().create(true).append(true).open(self.dir.join("list"))?;
        list.write_all(&line)
    }

    /// Moves `from` to `path` in the app's folder and keeps what was there.
    fn place(&self, from: &Path, path: &Path) -> io::Result<()> {
        let target = self.app.join(path);
        let replaced = exists(&target);
        self.note(path, replaced)?;
        if replaced {
            let old = self.old(path);
            if exists(&old) {
                // A complete copy was kept before (see `keep_copy`).
                remove(&target)?;
                return move_entry(from, &target);
            }
            if let Some(parent) = old.parent() {
                fs::create_dir_all(parent)?;
            }
            move_entry(&target, &old)?;
        }
        move_entry(from, &target)
    }

    /// Moves everything in `from` into the app's folder. Files only the app has stay.
    fn place_all(&self, from: &Path, below: &Path) -> io::Result<()> {
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            let name = entry.file_name();
            if name == ".git" {
                continue;
            }
            let path = below.join(&name);
            // Installed packages belong together: mixing two versions of them breaks both.
            let as_one = name == "node_modules" || name == PYTHON_PACKAGES;
            if entry.file_type()?.is_dir() && !as_one && is_real_dir(&self.app.join(&path)) {
                self.place_all(&entry.path(), &path)?;
            } else {
                self.place(&entry.path(), &path)?;
            }
        }
        Ok(())
    }

    /// Keeps a copy of `path`, for something that is about to be changed where it is.
    fn keep_copy(&self, path: &str) -> Result<(), String> {
        let from = self.app.join(path);
        if !is_real_dir(&from) {
            return Ok(());
        }
        // Only a complete copy may take the original's place later.
        let part = self.dir.join("part");
        remove(&part).map_err(|e| e.to_string())?;
        fs_safe::copy_tree(&from, &part, false)?;
        fs::rename(&part, self.old(Path::new(path)))
            .and_then(|()| self.note(Path::new(path), true))
            .map_err(|e| format!("Couldn't keep a copy of {path}: {e}"))
    }

    /// Puts everything back the way it was before the update.
    fn put_back(&self) -> Result<(), String> {
        let list = match fs::read_to_string(self.dir.join("list")) {
            Ok(list) => list,
            Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("Couldn't read the list of replaced files: {e}")),
        };
        let mut failed = None;
        // A line cut short by a crash was written before anything was moved for it.
        for placed in list.lines().rev().filter_map(|l| serde_json::from_str::<Placed>(l).ok()) {
            let (target, old) = (self.app.join(&placed.path), self.old(&placed.path));
            let result = match (placed.replaced, exists(&old)) {
                (true, true) => remove(&target).and_then(|()| move_entry(&old, &target)),
                // Not moved away yet: what is there is the old version.
                (true, false) => Ok(()),
                (false, _) => remove(&target),
            };
            if let Err(e) = result {
                failed.get_or_insert(format!("{}: {e}", placed.path.display()));
            }
        }
        match failed {
            // The kept files stay where they are, for another try.
            Some(e) => Err(format!("Couldn't put back every file of the previous version ({e}).")),
            None => remove(&self.dir).map_err(|e| e.to_string()),
        }
    }
}

/// Undoes an update that was cut off, for example by a power cut. True when there was one.
pub fn recover(deploy_dir: &Path) -> Result<bool, String> {
    let undo = Undo::at(deploy_dir);
    if !exists(&undo.dir) {
        return Ok(false);
    }
    undo.put_back().map(|()| true)
}

/// Copies files that only the app's folder has into the build folder: a settings file or lock file
/// that was uploaded by hand may be needed to build.
struct Seed {
    /// Each lent file, with its size and time, to tell later whether the build changed it.
    files: Vec<(PathBuf, u64, Option<SystemTime>)>,
    bytes: u64,
    left_out: Vec<String>,
}

fn tree_size(dir: &Path, files: &mut usize) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else { return 0 };
    let mut bytes = 0;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        *files += 1;
        bytes += if meta.is_dir() { tree_size(&entry.path(), files) } else { meta.len() };
        if *files > SEED_MAX_FILES || bytes > SEED_MAX_BYTES {
            break;
        }
    }
    bytes
}

impl Seed {
    fn lend(app: &Path, build: &Path) -> Result<Self, String> {
        let mut seed = Self { files: Vec::new(), bytes: 0, left_out: Vec::new() };
        seed.lend_dir(app, build, Path::new(""))?;
        Ok(seed)
    }

    fn lend_dir(&mut self, app: &Path, build: &Path, below: &Path) -> Result<(), String> {
        let from = app.join(below);
        for entry in fs::read_dir(&from).map_err(|e| format!("{}: {e}", from.display()))?.flatten() {
            let name = entry.file_name();
            let Ok(kind) = entry.file_type() else { continue };
            // Packages are installed fresh, and links may lead anywhere.
            if name == "node_modules" || name == ".git" || !(kind.is_dir() || kind.is_file()) {
                continue;
            }
            let path = below.join(&name);
            let target = build.join(&path);
            if exists(&target) {
                if kind.is_dir() && is_real_dir(&target) {
                    self.lend_dir(app, build, &path)?;
                }
                continue;
            }
            // Kept as one: pip updates them, and packages added by hand stay.
            if name == PYTHON_PACKAGES && below.as_os_str().is_empty() {
                fs_safe::copy_tree(&entry.path(), &target, false)?;
                continue;
            }
            let mut count = self.files.len() + 1;
            let size = if kind.is_dir() {
                tree_size(&entry.path(), &mut count)
            } else {
                entry.metadata().map_or(0, |m| m.len())
            };
            if self.bytes + size > SEED_MAX_BYTES || count > SEED_MAX_FILES {
                self.left_out.push(path.display().to_string());
                continue;
            }
            self.bytes += size;
            // The service is running: a file it just removed is no reason to fail.
            let copied = if kind.is_dir() {
                fs_safe::copy_tree(&entry.path(), &target, true).is_ok()
            } else {
                fs_safe::copy_one_file(&entry.path(), &target).is_ok()
            };
            if copied {
                self.remember(&target);
            } else {
                remove(&target).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    fn remember(&mut self, p: &Path) {
        let Ok(meta) = fs::symlink_metadata(p) else { return };
        if meta.is_dir() {
            for entry in fs::read_dir(p).into_iter().flatten().flatten() {
                self.remember(&entry.path());
            }
        } else {
            self.files.push((p.to_path_buf(), meta.len(), meta.modified().ok()));
        }
    }

    /// Removes the lent files the build didn't change. The app's own ones may have moved on.
    fn take_back(&self) {
        let mut folders = HashSet::new();
        for (file, size, time) in &self.files {
            if fs::symlink_metadata(file).is_ok_and(|m| m.is_file() && m.len() == *size && m.modified().ok() == *time) {
                let _ = fs::remove_file(file);
                folders.extend(file.parent().map(Path::to_path_buf));
            }
        }
        for folder in folders {
            // Only folders that are empty now.
            let mut dir = Some(folder.as_path());
            while let Some(d) = dir.filter(|d| fs::remove_dir(d).is_ok()) {
                dir = d.parent();
            }
        }
    }
}

/// Whether the service's packages only work in the folder they were installed in.
fn tied_to_its_folder(app: &Path, release: &Path, commands: &[&str]) -> bool {
    let editable = |text: &str| {
        let words: Vec<&str> = text.split_whitespace().collect();
        words.iter().any(|w| *w == "-e" || w.starts_with("--editable")) && text.contains("pip")
    };
    let requirements = fs_safe::read_to_string(&release.join("requirements.txt")).unwrap_or_default();
    VENVS.iter().any(|v| exists(&app.join(v)) || exists(&release.join(v)))
        || commands.iter().any(|c| editable(c) || VENVS.iter().any(|v| c.contains(&format!("venv {v}"))))
        || requirements.lines().map(str::trim).any(|l| l.starts_with("-e ") || l.starts_with("--editable"))
}

enum Plan {
    /// Built in the release folder, moved into `app/` when it works.
    Aside { release: PathBuf, seed: Seed },
    /// Already in `app/`, with everything needed to go back.
    InPlace(Undo),
    /// Moved into `app/`, waiting for the new version to run.
    Live(Undo),
}

/// One update of a service that already has a working version.
pub struct ServiceUpdate {
    deploy_dir: PathBuf,
    plan: Plan,
}

impl ServiceUpdate {
    /// Gets the new version in `release` ready to build. Blocks.
    pub fn prepare(deploy_dir: &Path, release: &Path, commands: &[&str]) -> Result<Self, String> {
        recover(deploy_dir)?;
        let app = deploy_dir.join("app");
        let plan = if tied_to_its_folder(&app, release, commands) {
            let undo = Undo::begin(deploy_dir)?;
            let moved = VENVS
                .iter()
                .chain([&PYTHON_PACKAGES, &"node_modules"])
                .try_for_each(|dir| undo.keep_copy(dir))
                .and_then(|()| undo.place_all(release, Path::new("")).map_err(|e| format!("Couldn't update the app's files: {e}")));
            if let Err(e) = moved {
                undo.put_back()?;
                return Err(e);
            }
            let _ = remove(release);
            Plan::InPlace(undo)
        } else {
            Plan::Aside { release: release.to_path_buf(), seed: Seed::lend(&app, release)? }
        };
        Ok(Self { deploy_dir: deploy_dir.to_path_buf(), plan })
    }

    /// Where to install and build.
    pub fn build_dir(&self) -> PathBuf {
        match &self.plan {
            Plan::Aside { release, .. } => release.clone(),
            Plan::InPlace(undo) | Plan::Live(undo) => undo.app.clone(),
        }
    }

    /// What to tell the person who deploys.
    pub fn notes(&self) -> Vec<String> {
        match &self.plan {
            Plan::Aside { seed, .. } => {
                let mut notes = vec!["Building the new version in its own folder. The running version is not touched until the build works.".to_string()];
                if !seed.left_out.is_empty() {
                    let names = seed.left_out.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
                    notes.push(format!("Too large to be there for the build, untouched in the app's folder: {names}"));
                }
                notes
            }
            _ => vec!["This app's packages only work in its own folder, so it is updated there. The previous version is put back if anything fails.".to_string()],
        }
    }

    /// Moves the finished build into the app's folder. The service should be stopped. Blocks.
    pub fn go_live(&mut self) -> Result<(), String> {
        let Plan::Aside { release, seed } = &self.plan else { return Ok(()) };
        seed.take_back();
        let undo = Undo::begin(&self.deploy_dir)?;
        // The last file lent may have emptied the folder itself.
        if let Err(e) = fs::create_dir_all(release).and_then(|()| undo.place_all(release, Path::new(""))) {
            let reason = format!("Couldn't move the new version into the app's folder: {e}");
            return Err(match undo.put_back() {
                Ok(()) => reason,
                Err(more) => format!("{reason}. {more}"),
            });
        }
        let _ = remove(release);
        self.plan = Plan::Live(undo);
        Ok(())
    }

    /// Goes back to the previous version. Blocks.
    pub fn undo(self) -> Result<(), String> {
        match self.plan {
            Plan::Aside { release, .. } => {
                let _ = remove(&release);
                Ok(())
            }
            Plan::InPlace(undo) | Plan::Live(undo) => undo.put_back(),
        }
    }

    /// The new version works: the replaced files are no longer needed. Blocks.
    pub fn keep(self) {
        if let Plan::InPlace(undo) | Plan::Live(undo) = self.plan {
            // Without the list a cut-off removal can't be mistaken for an unfinished update.
            let _ = fs::remove_file(undo.dir.join("list"));
            let _ = remove(&undo.dir);
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// A service with a running version, its own data, and a new release next to it.
    fn service(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("webdep-service-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (app, release) = (root.join("app"), root.join("releases/rel-7"));
        write(&app, "main.js", "old");
        write(&app, "lib/a.js", "old a");
        write(&app, "node_modules/x/index.js", "x1");
        write(&app, "node_modules/x/node_modules/y/index.js", "y1");
        write(&app, ".env", "TOKEN=1");
        write(&app, "saves/world.dat", "world");
        write(&root, "container/app.db", "rows");
        std::os::unix::fs::symlink(root.join("container"), app.join("data")).unwrap();
        write(&release, "main.js", "new");
        write(&release, "lib/a.js", "new a");
        write(&release, "lib/b.js", "new b");
        write(&release, "data/seed.txt", "seed");
        (root, app, release)
    }

    fn write(dir: &Path, path: &str, text: &str) {
        let p = dir.join(path);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }

    fn read(dir: &Path, path: &str) -> String {
        fs::read_to_string(dir.join(path)).unwrap_or_else(|_| "-".into())
    }

    /// Everything in a folder, without following links.
    fn snapshot(dir: &Path) -> Vec<String> {
        fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) {
            for e in fs::read_dir(dir).unwrap().flatten() {
                let (p, t) = (e.path(), e.file_type().unwrap());
                let name = p.strip_prefix(base).unwrap().display().to_string();
                if t.is_dir() {
                    walk(&p, base, out);
                } else if t.is_symlink() {
                    out.push(format!("{name} -> {}", fs::read_link(&p).unwrap().display()));
                } else {
                    out.push(format!("{name}: {}", fs::read_to_string(&p).unwrap()));
                }
            }
        }
        let mut out = Vec::new();
        walk(dir, dir, &mut out);
        out.sort();
        out
    }

    #[test]
    fn a_failed_build_never_touches_the_running_version() {
        let (root, app, release) = service("build");
        let before = snapshot(&app);
        let update = ServiceUpdate::prepare(&root, &release, &["npm install"]).unwrap();
        assert_eq!(update.build_dir(), release);
        assert_eq!(read(&release, ".env"), "TOKEN=1", "the build sees the app's own settings");
        write(&release, "dist/half.js", "half built");
        assert_eq!(snapshot(&app), before);
        update.undo().unwrap();
        assert_eq!(snapshot(&app), before);
        assert!(!release.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_version_that_does_not_start_is_replaced_by_the_previous_one() {
        let (root, app, release) = service("start");
        let before = snapshot(&app);
        let mut update = ServiceUpdate::prepare(&root, &release, &["npm install"]).unwrap();
        write(&release, "node_modules/x/index.js", "x2");
        write(&release, "dist/main.js", "built");
        // The running app goes on writing while the build runs.
        write(&app, "saves/world.dat", "world, later");
        update.go_live().unwrap();

        assert_eq!((read(&app, "main.js"), read(&app, "lib/b.js"), read(&app, "dist/main.js")), ("new".into(), "new b".into(), "built".into()));
        assert_eq!(read(&app, "node_modules/x/index.js"), "x2");
        assert!(!app.join("node_modules/x/node_modules").exists(), "packages of two versions are never mixed");
        assert_eq!(read(&app, "saves/world.dat"), "world, later", "the app's own files are not rolled back");
        assert_eq!(read(&app, ".env"), "TOKEN=1");

        update.undo().unwrap();
        let expected: Vec<String> = before.iter().map(|l| l.replace("dat: world", "dat: world, later")).collect();
        assert_eq!(snapshot(&app), expected);
        assert_eq!(read(&root, "container/app.db"), "rows");
        assert!(!root.join(UNDO_DIR).exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_working_version_stays_and_leaves_nothing_behind() {
        let (root, app, release) = service("keep");
        let mut update = ServiceUpdate::prepare(&root, &release, &[]).unwrap();
        update.go_live().unwrap();
        update.keep();
        assert_eq!(read(&app, "main.js"), "new");
        assert!(!root.join(UNDO_DIR).exists() && !release.exists());
        assert!(!recover(&root).unwrap());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_update_the_panel_did_not_finish_is_undone_later() {
        let (root, app, release) = service("crash");
        let before = snapshot(&app);
        let mut update = ServiceUpdate::prepare(&root, &release, &[]).unwrap();
        update.go_live().unwrap();
        drop(update);
        // The crash also cut off a line that was being written.
        let mut list = fs::OpenOptions::new().append(true).open(root.join(UNDO_DIR).join("list")).unwrap();
        list.write_all(b"{\"path\":\"sav").unwrap();
        assert!(recover(&root).unwrap());
        assert_eq!(snapshot(&app), before);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_virtual_environment_is_updated_where_it_is_and_put_back() {
        let (root, app, release) = service("venv");
        write(&app, ".venv/lib/pkg.py", "1.0");
        let before = snapshot(&app);
        let update = ServiceUpdate::prepare(&root, &release, &["pip install -r requirements.txt"]).unwrap();
        assert_eq!(update.build_dir(), app);
        write(&app, ".venv/lib/pkg.py", "2.0");
        assert_eq!(read(&app, "main.js"), "new");
        update.undo().unwrap();
        assert_eq!(snapshot(&app), before);
        fs::remove_dir_all(app.join(".venv")).unwrap();
        assert!(tied_to_its_folder(&app, &release, &["pip install -e ."]));
        assert!(!tied_to_its_folder(&app, &release, &["npm install -e"]));
        let _ = fs::remove_dir_all(&root);
    }
}
