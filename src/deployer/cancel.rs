//! Lets someone stop a deployment that is waiting, fetching, installing or building.

use std::sync::Mutex;

use tokio::sync::Notify;

#[derive(Default)]
enum State {
    #[default]
    Open,
    Cancelled(String),
    /// The new version is going live: stopping now would leave the app half switched.
    TooLate,
}

/// Shared by a running deployment and whoever may cancel it.
#[derive(Default)]
pub struct CancelFlag {
    state: Mutex<State>,
    changed: Notify,
}

impl std::fmt::Debug for CancelFlag {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "CancelFlag({:?})", self.message())
    }
}

impl CancelFlag {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Cancels the deployment. False when it is already going live.
    pub fn cancel(&self, by: &str) -> bool {
        let mut state = self.state();
        match *state {
            State::TooLate => return false,
            State::Cancelled(_) => return true,
            State::Open => *state = State::Cancelled(format!("Cancelled by {by}.")),
        }
        drop(state);
        self.changed.notify_waiters();
        true
    }

    /// From here on it can't be cancelled. Fails when it already was.
    pub fn close(&self) -> Result<(), String> {
        let mut state = self.state();
        if let State::Cancelled(message) = &*state {
            return Err(message.clone());
        }
        *state = State::TooLate;
        Ok(())
    }

    /// "Cancelled by ..." once it was cancelled.
    pub fn message(&self) -> Option<String> {
        match &*self.state() {
            State::Cancelled(message) => Some(message.clone()),
            _ => None,
        }
    }

    /// Waits until it is cancelled.
    pub async fn cancelled(&self) -> String {
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            // Listens before looking, so a cancel in between is not missed.
            changed.as_mut().enable();
            if let Some(message) = self.message() {
                return message;
            }
            changed.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_deployment_is_cancelled_once_and_never_while_it_goes_live() {
        let flag = std::sync::Arc::new(CancelFlag::default());
        let waiting = tokio::spawn({
            let flag = flag.clone();
            async move { flag.cancelled().await }
        });
        tokio::task::yield_now().await;
        assert!(flag.cancel("sam") && flag.cancel("kim"));
        assert_eq!(waiting.await.unwrap(), "Cancelled by sam.");
        assert_eq!(flag.close().unwrap_err(), "Cancelled by sam.");

        let live = CancelFlag::default();
        live.close().unwrap();
        assert!(!live.cancel("sam"));
        assert!(live.message().is_none());
    }
}
