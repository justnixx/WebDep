//! Keeps any number of builds running side by side without taking the server down.
//!
//! - Builds run at a low priority, so apps, databases and the panel come first.
//! - **Linux with cgroups v2:** all builds live under `/sys/fs/cgroup/webdep-builds`. They share
//!   the CPU evenly and may together use all memory but a reserve for the rest of the server. When
//!   that isn't enough, one build is ended as a whole, never an app.
//! - **Linux without that:** builds are marked as the first programs to end when memory runs out.
//! - A build that ended for lack of memory next to others is run once more when there is room.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

static RUNNING: AtomicUsize = AtomicUsize::new(0);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[cfg(unix)]
const LOW_PRIORITY: libc::c_int = 10;

/// One running build command. Dropping it gives its share back.
pub struct BuildShare {
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    id: u64,
}

impl BuildShare {
    pub fn take() -> Self {
        RUNNING.fetch_add(1, Ordering::SeqCst);
        Self { id: NEXT_ID.fetch_add(1, Ordering::SeqCst) }
    }

    /// Build commands running next to this one.
    pub fn others(&self) -> usize {
        RUNNING.load(Ordering::SeqCst).saturating_sub(1)
    }

    /// Prepares a build command to run with its fair share. Call it right before starting it.
    pub fn apply(&self, cmd: &mut tokio::process::Command) {
        if self.others() > 0 {
            // These start one worker per core on their own, so many builds would multiply them.
            let cores = std::thread::available_parallelism().map_or(1, usize::from);
            let jobs = jobs_each(cores, self.others() + 1).to_string();
            for key in ["CARGO_BUILD_JOBS", "GOMAXPROCS"] {
                if std::env::var_os(key).is_none() {
                    cmd.env(key, &jobs);
                }
            }
        }
        #[cfg(windows)]
        cmd.creation_flags(windows_sys::Win32::System::Threading::BELOW_NORMAL_PRIORITY_CLASS);
        #[cfg(unix)]
        {
            #[cfg(target_os = "linux")]
            let group = cgroup::create(self.id);
            // SAFETY: runs between fork and exec and only makes async-signal-safe calls.
            unsafe {
                cmd.pre_exec(move || {
                    libc::setpriority(libc::PRIO_PROCESS as _, 0, LOW_PRIORITY);
                    #[cfg(target_os = "linux")]
                    {
                        cgroup::end_first_in_child();
                        if let Some(procs) = &group {
                            // Without its group it still runs, at low priority.
                            let _ = crate::runtime::limits::join_in_child(procs);
                        }
                    }
                    Ok(())
                });
            }
        }
    }

    /// Waits until other builds are done or half of the memory is free, at most `max`.
    pub async fn wait_for_room(&self, max: Duration) {
        let wait = async {
            loop {
                tokio::time::sleep(Duration::from_secs(3)).await;
                if self.others() == 0 || half_is_free() {
                    return;
                }
            }
        };
        let _ = tokio::time::timeout(max, wait).await;
    }
}

impl Drop for BuildShare {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::SeqCst);
        #[cfg(target_os = "linux")]
        cgroup::remove(self.id);
    }
}

fn jobs_each(cores: usize, builds: usize) -> usize {
    (cores / builds.max(1)).max(1)
}

/// Whether the system ended the command itself, which it does when memory runs out. The shell
/// reports that for a program it started as exit code 137.
pub fn ended_by_system(status: std::process::ExitStatus) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        status.signal() == Some(libc::SIGKILL) || status.code() == Some(128 + libc::SIGKILL)
    }
    #[cfg(not(unix))]
    {
        let _ = status;
        false
    }
}

fn half_is_free() -> bool {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.available_memory() * 2 >= sys.total_memory()
}

/// Memory all builds may use together: everything but 15% of the server, at least 256 MB.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn memory_for_builds(total: u64) -> u64 {
    const MB: u64 = 1024 * 1024;
    let reserve = (total * 15 / 100).max(256 * MB);
    total.saturating_sub(reserve).max(total / 2)
}

#[cfg(target_os = "linux")]
mod cgroup {
    use std::ffi::CString;
    use std::fs;
    use std::path::{Path, PathBuf};

    fn parent() -> PathBuf {
        PathBuf::from("/sys/fs/cgroup/webdep-builds")
    }

    fn dir(id: u64) -> PathBuf {
        parent().join(format!("build-{}-{id}", std::process::id()))
    }

    /// The new group's `cgroup.procs`. `None` where groups can't be used.
    pub fn create(id: u64) -> Option<CString> {
        let root = Path::new("/sys/fs/cgroup");
        if !root.join("cgroup.controllers").exists() {
            return None;
        }
        fs::create_dir_all(parent()).ok()?;
        let _ = fs::write(root.join("cgroup.subtree_control"), "+cpu +memory");
        let _ = fs::write(parent().join("cgroup.subtree_control"), "+cpu +memory");
        // The usual weight is 100: builds get what the rest of the server leaves when it is busy.
        let _ = fs::write(parent().join("cpu.weight"), "20");
        let mut sys = sysinfo::System::new();
        sys.refresh_memory();
        if sys.total_memory() > 0 {
            let _ = fs::write(parent().join("memory.max"), super::memory_for_builds(sys.total_memory()).to_string());
        }
        let dir = dir(id);
        fs::create_dir_all(&dir).ok()?;
        // End a build as a whole, not one of its programs with the rest left hanging.
        let _ = fs::write(dir.join("memory.oom.group"), "1");
        CString::new(dir.join("cgroup.procs").to_string_lossy().as_bytes()).ok()
    }

    pub fn remove(id: u64) {
        let _ = fs::remove_dir(dir(id));
    }

    /// Marks the calling process, and what it starts, as the first to end when memory runs out.
    pub fn end_first_in_child() {
        // SAFETY: open/write/close with static NUL-terminated strings.
        unsafe {
            let fd = libc::open(c"/proc/self/oom_score_adj".as_ptr(), libc::O_WRONLY | libc::O_CLOEXEC);
            if fd >= 0 {
                libc::write(fd, b"500".as_ptr().cast(), 3);
                libc::close(fd);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_share_cores_and_leave_memory_for_the_server() {
        assert_eq!(jobs_each(200, 100), 2);
        assert_eq!(jobs_each(2, 100), 1, "never zero");
        let gb = 1024 * 1024 * 1024;
        assert_eq!(memory_for_builds(gb), gb - 256 * 1024 * 1024);
        assert_eq!(memory_for_builds(100 * gb), 85 * gb);
        assert_eq!(memory_for_builds(gb / 4), gb / 8, "a tiny server still builds");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_build_runs_at_low_priority_and_a_killed_one_is_recognised() {
        let share = BuildShare::take();
        let mut cmd = tokio::process::Command::new("sh");
        cmd.args(["-c", "ps -o nice= -p $$"]);
        share.apply(&mut cmd);
        let out = cmd.output().await.unwrap();
        let nice: i32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
        assert!(nice >= LOW_PRIORITY, "{nice}");
        for (script, killed) in [("kill -9 $$", true), ("exit 137", true), ("exit 1", false), ("exit 0", false)] {
            let status = tokio::process::Command::new("sh").args(["-c", script]).status().await.unwrap();
            assert_eq!(ended_by_system(status), killed, "{script}");
        }
    }
}
