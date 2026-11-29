-- Uptime history: one row per target per minute, written by src/api/uptime.rs and kept for 30 days.
-- kind 'panel' uses target_id 0. state 'stopped' and 'maintenance' are left out of uptime %.
CREATE TABLE uptime_checks (
    id          BIGSERIAL PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('website', 'service', 'database', 'node', 'panel')),
    target_id   BIGINT NOT NULL,
    checked_at  BIGINT NOT NULL,
    state       TEXT NOT NULL CHECK (state IN ('up', 'down', 'stopped', 'maintenance')),
    latency_ms  INTEGER,
    detail      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_uptime_checks_target ON uptime_checks(kind, target_id, checked_at DESC);
CREATE INDEX idx_uptime_checks_time ON uptime_checks(checked_at);
