//! File copies the panel makes, as root, in folders an app's own code can change.
//!
//! With app isolation (runtime/isolation.rs) an app runs as an unprivileged user that owns its
//! folder. The panel still writes there as root on every deploy (release snapshot, merge into
//! `app/`). A plain `std::fs::copy` follows symlinks, so a link the app planted
//! (`app/index.js -> /etc/cron.d/x`, or `app/secrets -> /var/lib/webdep/data`) would make root write
//! into, or read from, anywhere on the server. These copies never follow a symlink: links are
//! recreated as links (harmless, they resolve with the app's own rights), a link or folder in the
//! way at the destination is removed first, and files are opened with `O_NOFOLLOW`.

use std::fs;
use std::io;
use std::path::Path;

/// Copies the tree `src` into `dst`, merging with what `dst` already holds (files with the same
/// name are replaced). `.git` folders are skipped when `skip_git`.
pub fn copy_tree(src: &Path, dst: &Path, skip_git: bool) -> Result<(), String> {
    ensure_real_dir(dst).map_err(|e| format!("{}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("{}: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        if skip_git && name == ".git" {
            continue;
        }
        let from = entry.path();
        let to = dst.join(&name);
        // file_type() comes from the directory entry and does not follow symlinks.
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if ft.is_symlink() {
            copy_symlink(&from, &to).map_err(|e| format!("{}: {e}", to.display()))?;
        } else if ft.is_dir() {
            copy_tree(&from, &to, skip_git)?;
        } else if ft.is_file() {
            copy_file(&from, &to).map_err(|e| format!("{}: {e}", to.display()))?;
        }
        // Sockets, FIFOs and devices are not copied.
    }
    Ok(())
}

/// Writes `bytes` to the file `path` (created or replaced). A symlink or folder in its place is
/// removed, not followed. `mode` sets the permissions (e.g. 0o600 for secrets) on Unix.
pub fn write_file(path: &Path, bytes: &[u8], mode: Option<u32>) -> io::Result<()> {
    use std::io::Write;
    if fs::symlink_metadata(path).is_ok_and(|m| !m.is_file()) {
        remove_entry(path)?;
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        if let Some(m) = mode {
            options.mode(m);
        }
    }
    let mut f = options.open(path)?;
    f.write_all(bytes)?;
    #[cfg(unix)]
    if let Some(m) = mode {
        use std::os::unix::fs::PermissionsExt;
        // `mode` above only applies to new files: set it on the open file, never through a path.
        f.set_permissions(fs::Permissions::from_mode(m))?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    Ok(())
}

/// Opens the regular file `path` for reading, refusing a symlink (which could point at any file
/// root can read, such as `/etc/shadow` or the panel's own secrets) and anything not a file.
/// `O_NONBLOCK` (no effect on regular files) keeps a named pipe from blocking the open forever.
pub fn open_regular_file(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let f = options.open(path)?;
    if !f.metadata()?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
    }
    Ok(f)
}

/// Reads the regular file `path` as text, refusing a symlink (see [`open_regular_file`]).
pub fn read_to_string(path: &Path) -> io::Result<String> {
    use std::io::Read;
    let mut s = String::new();
    open_regular_file(path)?.read_to_string(&mut s)?;
    Ok(s)
}

/// Creates `target` and every folder between it and `base` as real folders: a symlink or file at
/// any level below `base` is removed instead of followed. `base` itself must be trusted (its
/// parents are not writable by apps). `target` must be inside `base`.
pub fn create_dirs_below(base: &Path, target: &Path) -> io::Result<()> {
    let rel = target
        .strip_prefix(base)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "folder is outside its base"))?;
    ensure_real_dir(base)?;
    let mut cur = base.to_path_buf();
    for part in rel.components() {
        match part {
            std::path::Component::Normal(p) => cur.push(p),
            std::path::Component::CurDir => continue,
            _ => return Err(io::Error::new(io::ErrorKind::InvalidInput, "unexpected path part")),
        }
        ensure_real_dir(&cur)?;
    }
    Ok(())
}

/// `path` with symlinks resolved, when that real location is inside `base` (also resolved);
/// otherwise an error. A missing `path` resolves to itself (nothing to follow yet).
pub fn resolve_within(base: &Path, path: &Path) -> io::Result<std::path::PathBuf> {
    let real_base = fs::canonicalize(base)?;
    let real = match fs::canonicalize(path) {
        Ok(r) => r,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(path.to_path_buf()),
        Err(e) => return Err(e),
    };
    if real.starts_with(&real_base) {
        Ok(real)
    } else {
        Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} points outside {}", path.display(), base.display())))
    }
}

/// The folder to read or write at `path`: when something exists there (a folder, or a link such
/// as the panel's own `current -> releases/rel-N`), its real location, but only if that is inside
/// `base`; when nothing does, `path` created as real folders below `base`.
pub fn real_dir_within(base: &Path, path: &Path) -> io::Result<std::path::PathBuf> {
    if fs::symlink_metadata(path).is_ok() {
        let real = resolve_within(base, path)?;
        if !fs::metadata(&real)?.is_dir() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} is not a folder", path.display())));
        }
        Ok(real)
    } else {
        create_dirs_below(base, path)?;
        Ok(path.to_path_buf())
    }
}

/// Copies one regular file to `to`, replacing (not following) a symlink there.
pub fn copy_one_file(from: &Path, to: &Path) -> io::Result<u64> {
    copy_file(from, to)?;
    fs::metadata(to).map(|m| m.len())
}

/// Makes `p` a real folder (see `ensure_real_dir`), for callers that walk trees themselves.
pub fn make_real_dir(p: &Path) -> io::Result<()> {
    ensure_real_dir(p)
}

/// Removes whatever sits at `p` without following it (a symlink is removed, not its target).
fn remove_entry(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(p),
        Ok(_) => fs::remove_file(p),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Makes `p` a real directory: a symlink or file in its place is removed first.
fn ensure_real_dir(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => Ok(()),
        Ok(_) => {
            fs::remove_file(p)?;
            fs::create_dir(p)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => fs::create_dir_all(p),
        Err(e) => Err(e),
    }
}

fn copy_file(from: &Path, to: &Path) -> io::Result<()> {
    if fs::symlink_metadata(to).is_ok_and(|m| !m.is_file()) {
        remove_entry(to)?;
    }
    let mut input = open_regular_file(from)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Refuses a symlink swapped in after the check above instead of writing through it.
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut output = options.open(to)?;
    io::copy(&mut input, &mut output)?;
    if let Ok(meta) = input.metadata() {
        let _ = output.set_permissions(meta.permissions());
    }
    Ok(())
}

#[cfg(unix)]
fn copy_symlink(from: &Path, to: &Path) -> io::Result<()> {
    let target = fs::read_link(from)?;
    remove_entry(to)?;
    std::os::unix::fs::symlink(target, to)
}

#[cfg(not(unix))]
fn copy_symlink(_from: &Path, _to: &Path) -> io::Result<()> {
    // Symlinks need extra rights on Windows; the panel never created them there.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("webdep-fs-safe-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn copies_and_merges_files_and_folders() {
        let (src, dst) = (tmp("src1"), tmp("dst1"));
        fs::create_dir_all(src.join("a/b")).unwrap();
        fs::write(src.join("a/b/f.txt"), "new").unwrap();
        fs::create_dir_all(src.join(".git")).unwrap();
        fs::write(src.join(".git/config"), "x").unwrap();
        fs::write(dst.join("keep.txt"), "kept").unwrap();
        fs::create_dir_all(dst.join("a/b")).unwrap();
        fs::write(dst.join("a/b/f.txt"), "old").unwrap();
        copy_tree(&src, &dst, true).unwrap();
        assert_eq!(fs::read_to_string(dst.join("a/b/f.txt")).unwrap(), "new");
        assert_eq!(fs::read_to_string(dst.join("keep.txt")).unwrap(), "kept");
        assert!(!dst.join(".git").exists());
    }

    #[cfg(unix)]
    #[test]
    fn never_writes_through_or_reads_through_symlinks() {
        use std::os::unix::fs::symlink;
        let (src, dst, outside) = (tmp("src2"), tmp("dst2"), tmp("outside2"));
        fs::write(outside.join("victim"), "untouched").unwrap();
        fs::write(outside.join("secret"), "s3cret").unwrap();
        // The app planted links at the destination: a file link and a folder link.
        symlink(outside.join("victim"), dst.join("index.js")).unwrap();
        symlink(&outside, dst.join("lib")).unwrap();
        fs::write(src.join("index.js"), "deployed").unwrap();
        fs::create_dir_all(src.join("lib")).unwrap();
        fs::write(src.join("lib/victim"), "deployed").unwrap();
        // ...and a link in the source pointing at a secret.
        symlink(outside.join("secret"), src.join("leak")).unwrap();

        copy_tree(&src, &dst, false).unwrap();

        assert_eq!(fs::read_to_string(outside.join("victim")).unwrap(), "untouched");
        assert_eq!(fs::read_to_string(dst.join("index.js")).unwrap(), "deployed");
        assert!(fs::symlink_metadata(dst.join("lib")).unwrap().is_dir(), "the folder link was replaced by a real folder");
        assert!(fs::symlink_metadata(dst.join("leak")).unwrap().file_type().is_symlink(), "links are copied as links, not read");
    }

    #[test]
    fn writes_reads_and_creates_folders_below_a_base() {
        let base = tmp("base3");
        create_dirs_below(&base, &base.join("a/b")).unwrap();
        write_file(&base.join("a/b/.env"), b"K=1\n", Some(0o600)).unwrap();
        assert_eq!(read_to_string(&base.join("a/b/.env")).unwrap(), "K=1\n");
        assert!(create_dirs_below(&base, &std::env::temp_dir()).is_err(), "outside the base");
        assert_eq!(resolve_within(&base, &base.join("a")).unwrap(), fs::canonicalize(base.join("a")).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_planted_by_an_app_are_not_followed() {
        use std::os::unix::fs::symlink;
        let (base, outside) = (tmp("base4"), tmp("outside4"));
        fs::write(outside.join("shadow"), "root:secret").unwrap();
        // .env -> a file outside: writing replaces the link, reading refuses it.
        symlink(outside.join("shadow"), base.join(".env")).unwrap();
        assert!(read_to_string(&base.join(".env")).is_err());
        write_file(&base.join(".env"), b"PORT=1\n", Some(0o600)).unwrap();
        assert_eq!(fs::read_to_string(outside.join("shadow")).unwrap(), "root:secret");
        // backups -> a folder outside: folders are made real instead of followed.
        symlink(&outside, base.join("backups")).unwrap();
        create_dirs_below(&base, &base.join("backups/backup-1")).unwrap();
        assert!(fs::symlink_metadata(base.join("backups")).unwrap().is_dir());
        assert!(!outside.join("backup-1").exists());
        // current -> outside: not a place to restore into.
        symlink(&outside, base.join("current")).unwrap();
        assert!(resolve_within(&base, &base.join("current")).is_err());
    }
}
