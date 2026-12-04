//! Console input for running apps: a line typed in the panel is written to the app's stdin, as
//! if typed into its terminal (Minecraft and Source servers, Factorio, REPL-like daemons...).
//!
//! Each running app has at most one writer, keyed by its container's `run/` folder (unique per
//! app on a server, and known to both the panel and Web-Nodes):
//! * started through the log relay (Unix): lines go over the relay connection as `in` messages
//!   and the relay writes them to the app's stdin, so the console survives panel restarts;
//! * started directly (Windows, or `WEBDEP_LOG_RELAY=0`): the panel holds the app's stdin pipe.
//!
//! A writer disappears when its connection or pipe breaks (the app stopped); sending then fails
//! with a message telling the user to start the app.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

/// Longest command accepted (Minecraft's own limit is 256 characters for chat commands).
pub const MAX_COMMAND_LEN: usize = 1024;

type Writers = Mutex<HashMap<PathBuf, mpsc::UnboundedSender<String>>>;

fn writers() -> &'static Writers {
    static W: OnceLock<Writers> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}

/// How a command reaches the app over a given writer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wire {
    /// Straight into the app's stdin: the line and a newline.
    Stdin,
    /// Over a log relay connection: a JSON `in` message, one per line (Unix only).
    #[cfg_attr(not(unix), allow(dead_code))]
    Relay,
}

impl Wire {
    fn encode(self, line: &str) -> Vec<u8> {
        match self {
            Wire::Stdin => format!("{line}\n").into_bytes(),
            Wire::Relay => {
                let msg = super::relay::Msg::In { l: line.to_string() };
                format!("{}\n", serde_json::to_string(&msg).unwrap_or_default()).into_bytes()
            }
        }
    }
}

/// Makes `writer` the console of the app in `run_dir`, replacing any previous one.
pub fn attach<W>(run_dir: &Path, writer: W, wire: Wire)
where
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    if let Ok(mut map) = writers().lock() {
        map.insert(run_dir.to_path_buf(), tx);
    }
    tokio::spawn(async move {
        let mut writer = writer;
        while let Some(line) = rx.recv().await {
            if writer.write_all(&wire.encode(&line)).await.is_err() || writer.flush().await.is_err() {
                break;
            }
        }
        // Dropping `rx` here makes the next send fail, which removes the entry.
    });
}

/// Most console commands one app accepts per [`RATE_WINDOW`], so a script or a stuck key cannot
/// flood a server (a game server would broadcast every `say`). Typing by hand never gets near it.
pub const RATE_BURST: usize = 20;
pub const RATE_WINDOW: Duration = Duration::from_secs(10);

/// Records a console command for app `app_id`; `false` (and nothing recorded) when the app
/// already had [`RATE_BURST`] commands in the last [`RATE_WINDOW`].
pub fn allow(app_id: i64) -> bool {
    allow_at(app_id, Instant::now())
}

fn allow_at(app_id: i64, now: Instant) -> bool {
    static SENT: OnceLock<Mutex<HashMap<i64, VecDeque<Instant>>>> = OnceLock::new();
    let Ok(mut map) = SENT.get_or_init(|| Mutex::new(HashMap::new())).lock() else {
        return false;
    };
    // Forget windows that ended, so the map holds only apps used in the last few seconds.
    map.retain(|_, q| q.back().is_some_and(|t| now.saturating_duration_since(*t) < RATE_WINDOW));
    let q = map.entry(app_id).or_default();
    while q.front().is_some_and(|t| now.saturating_duration_since(*t) >= RATE_WINDOW) {
        q.pop_front();
    }
    if q.len() >= RATE_BURST {
        return false;
    }
    q.push_back(now);
    true
}

/// Cleans a typed command: one line, no control characters, not empty, within the size limit.
pub fn clean_command(raw: &str) -> Result<String, String> {
    let line: String = raw.trim().chars().filter(|c| !c.is_control()).collect();
    if line.is_empty() {
        return Err("Type a command first.".into());
    }
    if line.chars().count() > MAX_COMMAND_LEN {
        return Err(format!("Commands can be at most {MAX_COMMAND_LEN} characters."));
    }
    Ok(line)
}

/// Sends a (cleaned) command to the app in `run_dir`.
pub fn send(run_dir: &Path, line: &str) -> Result<(), String> {
    const NOT_RUNNING: &str = "The app is not running with a console. Start it (or restart it once after updating WebDep) and try again.";
    let mut map = writers().lock().map_err(|_| "console unavailable".to_string())?;
    let Some(tx) = map.get(run_dir) else {
        return Err(NOT_RUNNING.into());
    };
    if tx.send(line.to_string()).is_err() {
        map.remove(run_dir);
        return Err(NOT_RUNNING.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_are_cleaned() {
        assert_eq!(clean_command("  whitelist add Steve \r\n").unwrap(), "whitelist add Steve");
        assert_eq!(clean_command("say hi\u{7}\nop x").unwrap(), "say hiop x");
        assert!(clean_command("   ").is_err());
        assert!(clean_command(&"a".repeat(MAX_COMMAND_LEN + 1)).is_err());
    }

    #[test]
    fn console_commands_are_rate_limited_per_app() {
        let t0 = Instant::now();
        let app = -4242; // ids no real app has, so parallel tests don't share a window
        for _ in 0..RATE_BURST {
            assert!(allow_at(app, t0));
        }
        assert!(!allow_at(app, t0 + Duration::from_secs(1)), "over the burst inside the window");
        assert!(allow_at(app - 1, t0 + Duration::from_secs(1)), "other apps are not affected");
        assert!(allow_at(app, t0 + RATE_WINDOW), "the window has passed");
    }

    #[test]
    fn relay_and_stdin_wires_encode_one_line() {
        assert_eq!(Wire::Stdin.encode("say hi"), b"say hi\n");
        let relay = String::from_utf8(Wire::Relay.encode("say \"hi\"")).unwrap();
        assert!(relay.ends_with('\n') && relay.matches('\n').count() == 1);
        assert_eq!(serde_json::from_str::<super::super::relay::Msg>(relay.trim()).unwrap(), super::super::relay::Msg::In { l: "say \"hi\"".into() });
    }

    #[tokio::test]
    async fn sent_lines_reach_the_writer_and_a_broken_one_reports_not_running() {
        let dir = std::env::temp_dir().join(format!("webdep-console-test-{}", std::process::id()));
        let (client, mut server) = tokio::io::duplex(256);
        attach(&dir, client, Wire::Stdin);
        send(&dir, "list").unwrap();
        let mut buf = [0u8; 16];
        let n = tokio::io::AsyncReadExt::read(&mut server, &mut buf).await.unwrap();
        assert_eq!(&buf[..n], b"list\n");

        drop(server);
        // The writer notices the broken pipe on its next write, then sends start failing.
        let _ = send(&dir, "one");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(send(&dir, "two").is_err() || send(&dir, "three").is_err());
        assert!(send(&std::env::temp_dir().join("webdep-no-such-app"), "x").is_err());
    }
}
