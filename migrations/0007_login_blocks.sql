-- Addresses that are kept out, because of wrong passwords or because they never stop asking.
CREATE TABLE login_blocks (
    address     TEXT PRIMARY KEY,
    -- 1 is the first and shortest block; each further one is longer.
    level       INTEGER NOT NULL CHECK (level >= 1),
    blocked_at  BIGINT NOT NULL,
    -- When it may sign in again. NULL: blocked from the whole panel until an admin lifts it.
    until       BIGINT,
    -- 'password' or 'requests'.
    reason      TEXT NOT NULL DEFAULT 'password',
    -- The username that was tried last.
    name        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_login_blocks_until ON login_blocks(until);
