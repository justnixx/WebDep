-- Backups made by the panel itself: one schedule per app or database.
CREATE TABLE backup_schedules (
    id           BIGSERIAL PRIMARY KEY,
    project_id   BIGINT UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
    database_id  BIGINT UNIQUE REFERENCES databases(id) ON DELETE CASCADE,
    -- Days between two backups: 1 (daily) or 7 (weekly).
    every_days   INTEGER NOT NULL CHECK (every_days IN (1, 7)),
    -- How many scheduled backups are kept. Others, and locked ones, are never removed.
    keep         INTEGER NOT NULL CHECK (keep BETWEEN 1 AND 60),
    next_run_at  BIGINT NOT NULL,
    last_run_at  BIGINT,
    -- Why the last run failed. Empty when it worked.
    last_error   TEXT NOT NULL DEFAULT '',
    created_by   TEXT NOT NULL DEFAULT '',
    CHECK ((project_id IS NULL) <> (database_id IS NULL))
);
CREATE INDEX idx_backup_schedules_due ON backup_schedules(next_run_at);

ALTER TABLE backups ADD COLUMN scheduled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE database_backups ADD COLUMN scheduled BOOLEAN NOT NULL DEFAULT FALSE;

-- Logs are trimmed per app: its own lines apart from those of its deployments.
CREATE INDEX idx_logs_proj_app ON logs(project_id, id DESC) WHERE deployment_id IS NULL;
