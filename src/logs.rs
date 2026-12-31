use serde::{Deserialize, Serialize};
use sqlx::{Postgres, QueryBuilder, Row};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::{broadcast, mpsc};

use crate::db::{now, DbPool};

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct LogEntry {
    pub id: i64,
    pub project_id: Option<i64>,
    pub deployment_id: Option<i64>,
    pub channel: String,
    pub level: String,
    pub message: String,
    pub ts: i64,
}

#[derive(Clone)]
pub struct Logs {
    db: DbPool,
    sender: Arc<broadcast::Sender<LogEntry>>,
    last_entry: Arc<Mutex<Option<(Option<i64>, String, String, i64)>>>,
    /// Feeds the one task that saves the lines, started by the first line.
    writer: Arc<OnceLock<mpsc::UnboundedSender<LogEntry>>>,
}

/// Most lines saved in one go.
const WRITE_BATCH: usize = 500;

/// Saves lines in the order they were written and gives each its id. A line that can't be saved,
/// for example because its app was deleted meanwhile, keeps id 0 and doesn't hold back the others.
async fn save_batch(db: &DbPool, batch: &mut [LogEntry]) {
    if insert(db, batch).await.is_err() && batch.len() > 1 {
        for one in batch.chunks_mut(1) {
            let _ = insert(db, one).await;
        }
    }
}

async fn insert(db: &DbPool, batch: &mut [LogEntry]) -> Result<(), sqlx::Error> {
    let mut ids: Vec<i64> = sqlx::query_scalar(
        "INSERT INTO logs(project_id, deployment_id, channel, level, message, ts)
         SELECT project_id, deployment_id, channel, level, message, ts
         FROM UNNEST($1::bigint[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::bigint[])
              WITH ORDINALITY AS t(project_id, deployment_id, channel, level, message, ts, n)
         ORDER BY n RETURNING id",
    )
    .bind(batch.iter().map(|e| e.project_id).collect::<Vec<_>>())
    .bind(batch.iter().map(|e| e.deployment_id).collect::<Vec<_>>())
    .bind(batch.iter().map(|e| e.channel.clone()).collect::<Vec<_>>())
    .bind(batch.iter().map(|e| e.level.clone()).collect::<Vec<_>>())
    .bind(batch.iter().map(|e| e.message.clone()).collect::<Vec<_>>())
    .bind(batch.iter().map(|e| e.ts).collect::<Vec<_>>())
    .fetch_all(db)
    .await?;
    ids.sort_unstable();
    for (entry, id) in batch.iter_mut().zip(ids) {
        entry.id = id;
    }
    Ok(())
}

impl Logs {
    pub fn new(db: DbPool) -> Self {
        let (sender, _) = broadcast::channel(2048);
        Self {
            db,
            sender: Arc::new(sender),
            last_entry: Arc::new(Mutex::new(None)),
            writer: Arc::new(OnceLock::new()),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<LogEntry> {
        self.sender.subscribe()
    }

    /// The queue to the task that saves lines one after another and then sends them to open Logs
    /// pages, so both show them in the order they were written and with the same id.
    fn writer(&self) -> Option<&mpsc::UnboundedSender<LogEntry>> {
        if let Some(tx) = self.writer.get() {
            return Some(tx);
        }
        let handle = tokio::runtime::Handle::try_current().ok()?;
        Some(self.writer.get_or_init(|| {
            let (tx, mut rx) = mpsc::unbounded_channel();
            let (db, sender) = (self.db.clone(), self.sender.clone());
            handle.spawn(async move {
                let mut batch = Vec::new();
                while rx.recv_many(&mut batch, WRITE_BATCH).await > 0 {
                    save_batch(&db, &mut batch).await;
                    for entry in batch.drain(..) {
                        let _ = sender.send(entry);
                    }
                }
            });
            tx
        }))
    }

    /// Queues a line to be saved and shown on open Logs pages. Never waits.
    pub fn add(
        &self,
        project_id: Option<i64>,
        deployment_id: Option<i64>,
        channel: &str,
        level: &str,
        message: &str,
    ) {
        let ts = now();
        let trimmed_msg = message.trim();
        if trimmed_msg.is_empty() {
            return;
        }

        // Deduplicate identical consecutive messages for the same project & channel within 3 seconds
        {
            if let Ok(mut guard) = self.last_entry.lock() {
                if let Some((prev_pid, ref prev_ch, ref prev_msg, prev_ts)) = *guard {
                    if prev_pid == project_id && prev_ch == channel && prev_msg == trimmed_msg && (ts - prev_ts) < 3000 {
                        return;
                    }
                }
                *guard = Some((project_id, channel.to_string(), trimmed_msg.to_string(), ts));
            }
        }

        let entry = LogEntry {
            id: 0,
            project_id,
            deployment_id,
            channel: channel.to_string(),
            level: level.to_string(),
            // PostgreSQL can't store this character; programs sometimes print it.
            message: message.replace('\0', ""),
            ts,
        };
        match self.writer() {
            Some(tx) => {
                let _ = tx.send(entry);
            }
            None => {
                let _ = self.sender.send(entry);
            }
        }
    }

    pub async fn list(
        &self,
        project_id: Option<i64>,
        deployment_id: Option<i64>,
        channel: Option<&str>,
        level: Option<&str>,
        limit: usize,
    ) -> Vec<LogEntry> {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
            "SELECT id, project_id, deployment_id, channel, level, message, ts FROM logs WHERE 1=1",
        );

        if let Some(pid) = project_id {
            qb.push(" AND project_id = ").push_bind(pid);
        }
        if let Some(did) = deployment_id {
            qb.push(" AND deployment_id = ").push_bind(did);
        }
        if let Some(ch) = channel {
            if !ch.is_empty() {
                qb.push(" AND channel = ").push_bind(ch);
            }
        }
        if let Some(lvl) = level {
            if !lvl.is_empty() {
                qb.push(" AND level = ").push_bind(lvl);
            }
        }

        qb.push(" ORDER BY id DESC LIMIT ").push_bind(limit as i64);

        let Ok(rows) = qb.build().fetch_all(&self.db).await else {
            return Vec::new();
        };

        let mut list: Vec<LogEntry> = rows
            .into_iter()
            .filter_map(|r| {
                Some(LogEntry {
                    id: r.try_get(0).ok()?,
                    project_id: r.try_get(1).ok()?,
                    deployment_id: r.try_get(2).ok()?,
                    channel: r.try_get(3).ok()?,
                    level: r.try_get(4).ok()?,
                    message: r.try_get(5).ok()?,
                    ts: r.try_get(6).ok()?,
                })
            })
            .collect();
        list.reverse();
        list
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn lines_are_saved_and_streamed_in_the_order_they_were_written() {
        let pool = crate::pg_control::test_db::isolated_pool().await;
        let logs = Logs::new(pool.clone());
        let mut live = logs.subscribe();
        for i in 0..1200 {
            // The app of line 700 doesn't exist: only that line is lost.
            let project = (i == 700).then_some(999_999);
            logs.add(project, None, "build", "info", &format!("line {i}\0"));
        }
        let mut streamed = Vec::new();
        while streamed.len() < 1200 {
            streamed.push(tokio::time::timeout(std::time::Duration::from_secs(20), live.recv()).await.unwrap().unwrap());
        }
        let expected: Vec<String> = (0..1200).map(|i| format!("line {i}")).collect();
        assert_eq!(streamed.iter().map(|l| l.message.clone()).collect::<Vec<_>>(), expected);

        let saved = logs.list(None, None, None, None, 5000).await;
        assert_eq!(saved.len(), 1199);
        assert!(!saved.iter().any(|l| l.message == "line 700"));
        let shown: Vec<_> = streamed.iter().filter(|l| l.id != 0).map(|l| (l.id, &l.message)).collect();
        assert_eq!(saved.iter().map(|l| (l.id, &l.message)).collect::<Vec<_>>(), shown, "same order and ids");
        pool.close().await;
    }
}
