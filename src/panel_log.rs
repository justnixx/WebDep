//! The panel's own log, for the Home page: the last lines it wrote, kept in memory. The full log
//! stays where it always was (the terminal or the system journal).

use std::collections::VecDeque;
use std::fmt::{Debug, Write};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::layer::{Context, Layer};

const KEEP: usize = 1000;
const MAX_CHARS: usize = 2000;

#[derive(Clone, Serialize)]
pub struct Line {
    /// Always grows, also after a restart, so the page can ask for what came after the last one.
    pub id: i64,
    pub ts: i64,
    pub level: &'static str,
    /// The part of the panel that wrote it, such as `databases`.
    pub part: String,
    pub message: String,
}

struct Kept {
    lines: VecDeque<Line>,
    next: i64,
}

static KEPT: LazyLock<Mutex<Kept>> = LazyLock::new(|| Mutex::new(Kept { lines: VecDeque::new(), next: now_ms() * 1000 }));

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn kept() -> std::sync::MutexGuard<'static, Kept> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

fn push(level: Level, target: &str, message: String) {
    let level = match level {
        Level::ERROR => "error",
        Level::WARN => "warn",
        _ => "info",
    };
    let part = target.strip_prefix("webdep::").unwrap_or(target).split("::").next().unwrap_or("").to_string();
    let message = message.chars().take(MAX_CHARS).collect();
    let mut kept = kept();
    let id = kept.next;
    kept.next += 1;
    kept.lines.push_back(Line { id, ts: now_ms(), level, part, message });
    if kept.lines.len() > KEEP {
        kept.lines.pop_front();
    }
}

/// The kept lines after `after`, oldest first.
pub fn after(after: i64) -> Vec<Line> {
    kept().lines.iter().filter(|l| l.id > after).cloned().collect()
}

#[derive(Default)]
struct Text {
    message: String,
    fields: String,
}

impl Visit for Text {
    fn record_debug(&mut self, field: &Field, value: &dyn Debug) {
        let _ = if field.name() == "message" {
            write!(self.message, "{value:?}")
        } else {
            write!(self.fields, " {}={value:?}", field.name())
        };
    }
}

/// Copies what the panel logs. It sees the same lines as the terminal.
pub struct PanelLog;

impl<S: Subscriber> Layer<S> for PanelLog {
    fn on_event(&self, event: &Event<'_>, _: Context<'_, S>) {
        let meta = event.metadata();
        // First-start messages of the config can hold the generated password.
        if meta.target() == "webdep::config" {
            return;
        }
        let mut text = Text::default();
        event.record(&mut text);
        push(*meta.level(), meta.target(), text.message + &text.fields);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tracing_subscriber::layer::SubscriberExt;

    #[test]
    fn keeps_what_is_logged_but_never_the_config() {
        let subscriber = tracing_subscriber::registry().with(PanelLog);
        tracing::subscriber::with_default(subscriber, || {
            tracing::warn!(target: "webdep::databases::engines", port = 5432, "panel-log-test started");
            tracing::info!(target: "webdep::config", "panel-log-test password: hunter2");
        });
        let mine: Vec<Line> = after(0).into_iter().filter(|l| l.message.contains("panel-log-test")).collect();
        assert_eq!(mine.len(), 1);
        assert_eq!((mine[0].level, mine[0].part.as_str()), ("warn", "databases"));
        assert_eq!(mine[0].message, "panel-log-test started port=5432");
        assert!(after(mine[0].id).iter().all(|l| l.id > mine[0].id));
    }
}
