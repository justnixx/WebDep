//! Requests that can take minutes, such as installing a language version.
//!
//! A proxy in front of the panel (Cloudflare, nginx...) gives up on a request after a minute or
//! two, while the work goes on. So the work runs on its own, and a request waits for it only
//! briefly: when it is not done by then, the answer is `{"taskId": "..."}` and the page asks for
//! the result with that id, as often as needed.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use tokio::sync::watch;

use crate::api::common::{require_current_user, AppState};

pub(crate) type Answer = Result<serde_json::Value, (StatusCode, String)>;

/// How long one request waits. Well below the shortest limit of common proxies.
const WAIT: Duration = Duration::from_secs(20);
/// How long a result stays available, for a page that lost its connection for a while.
const KEEP: Duration = Duration::from_secs(600);

struct Task {
    user_id: i64,
    answer: watch::Receiver<Option<Answer>>,
}

fn tasks() -> &'static Mutex<HashMap<String, Task>> {
    static TASKS: OnceLock<Mutex<HashMap<String, Task>>> = OnceLock::new();
    TASKS.get_or_init(Default::default)
}

fn new_id() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Runs `work` to its end, whatever happens to the request, and answers as described above.
pub(crate) async fn run<F>(user_id: i64, work: F) -> Result<Json<serde_json::Value>, (StatusCode, String)>
where
    F: Future<Output = Answer> + Send + 'static,
{
    run_for(user_id, work, WAIT, KEEP).await
}

async fn run_for<F>(user_id: i64, work: F, wait: Duration, keep: Duration) -> Result<Json<serde_json::Value>, (StatusCode, String)>
where
    F: Future<Output = Answer> + Send + 'static,
{
    let id = new_id();
    let (tx, rx) = watch::channel(None);
    tasks().lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), Task { user_id, answer: rx.clone() });
    let own_id = id.clone();
    tokio::spawn(async move {
        // On a task of its own, so that a panic in it still ends in an answer.
        let answer = tokio::spawn(work).await.unwrap_or_else(|e| Err(crate::api::common::internal_err(&e)));
        let _ = tx.send(Some(answer));
        tokio::time::sleep(keep).await;
        tasks().lock().unwrap_or_else(|e| e.into_inner()).remove(&own_id);
    });
    answer_within(id, rx, wait).await
}

async fn answer_within(id: String, mut rx: watch::Receiver<Option<Answer>>, wait: Duration) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let done = match tokio::time::timeout(wait, rx.wait_for(|a| a.is_some())).await {
        Ok(Ok(answer)) => answer.clone(),
        _ => None,
    };
    match done {
        Some(answer) => answer.map(Json),
        None => Ok(Json(serde_json::json!({ "taskId": id }))),
    }
}

/// The result of a task, or its id again while it still runs. Only for the user who started it.
pub(crate) async fn task_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let user = require_current_user(&state, &headers).await?;
    let rx = find(&id, user.id).ok_or((StatusCode::NOT_FOUND, "The panel restarted or this ended a while ago. Check the result on the page.".to_string()))?;
    // 502 to 504 from here would look like a proxy's own answer, which the page tries again.
    answer_within(id, rx, WAIT).await.map_err(|(code, msg)| (if code.is_server_error() { StatusCode::INTERNAL_SERVER_ERROR } else { code }, msg))
}

fn find(id: &str, user_id: i64) -> Option<watch::Receiver<Option<Answer>>> {
    let tasks = tasks().lock().unwrap_or_else(|e| e.into_inner());
    tasks.get(id).filter(|t| t.user_id == user_id).map(|t| t.answer.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORT: Duration = Duration::from_millis(30);

    #[tokio::test]
    async fn quick_work_is_answered_at_once() {
        let ok = run(1, async { Ok(serde_json::json!({ "ok": true })) }).await.unwrap();
        assert_eq!(ok.0["ok"], true);
        let err = run(1, async { Err((StatusCode::CONFLICT, "busy".to_string())) }).await.unwrap_err();
        assert_eq!(err, (StatusCode::CONFLICT, "busy".to_string()));
        assert_eq!(run(1, async { panic!("boom") }).await.unwrap_err().0, StatusCode::INTERNAL_SERVER_ERROR);
    }

    #[tokio::test]
    async fn slow_work_goes_on_and_its_result_is_collected_later() {
        let work = async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            Ok(serde_json::json!({ "ok": true }))
        };
        let first = run_for(7, work, SHORT, Duration::from_millis(300)).await.unwrap();
        let id = first.0["taskId"].as_str().unwrap().to_string();
        assert!(find(&id, 8).is_none(), "someone else's task");

        // A page that stops waiting loses nothing.
        let again = answer_within(id.clone(), find(&id, 7).unwrap(), SHORT).await.unwrap();
        assert_eq!(again.0["taskId"], id.as_str());
        for _ in 0..2 {
            let done = answer_within(id.clone(), find(&id, 7).unwrap(), Duration::from_secs(5)).await.unwrap();
            assert_eq!(done.0["ok"], true);
        }
        tokio::time::sleep(Duration::from_millis(600)).await;
        assert!(find(&id, 7).is_none(), "forgotten after a while");
    }
}
