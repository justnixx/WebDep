//! Output of a module install while it runs.
//!
//! Module work is plain blocking code that runs on one thread. Whoever starts it gives that thread a
//! listener; every command it runs and every step it reports goes there line by line.

use std::cell::RefCell;
use std::sync::Arc;

pub type Listener = Arc<dyn Fn(&str) + Send + Sync>;

thread_local! {
    static LISTENER: RefCell<Option<Listener>> = const { RefCell::new(None) };
}

/// Runs `work` and sends its output to `listener`.
pub fn listen<T>(listener: Option<Listener>, work: impl FnOnce() -> T) -> T {
    /// Takes the listener off again, also when `work` panics: threads are used again for other work.
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            LISTENER.with(|l| *l.borrow_mut() = None);
        }
    }
    LISTENER.with(|l| *l.borrow_mut() = listener);
    let _reset = Reset;
    work()
}

/// The listener of this thread, for threads that help it.
pub fn listener() -> Option<Listener> {
    LISTENER.with(|l| l.borrow().clone())
}

/// Reports one step.
pub fn say(line: &str) {
    if let Some(l) = listener() {
        l(line);
    }
}

/// Node messages on this channel belong to the run named after the colon.
pub const CHANNEL: &str = "module:";
