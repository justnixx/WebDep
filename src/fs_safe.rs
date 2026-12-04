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
    let mut input = fs::File::open(from)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Refuses a symlink swapped in after the check above instead of writing through it.
        options.custom_flags(libc::O_NOFOLLOW);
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
}
