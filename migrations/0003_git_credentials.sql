-- Per-user GitHub tokens (src/git_credentials.rs). A token belongs to one user: only that user can
-- list it, see its repositories or link it to an app. An app keeps the link, so anyone allowed to
-- deploy the app pulls with it, for that app's repository only.
CREATE TABLE git_credentials (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label         TEXT NOT NULL,
    token_sealed  TEXT NOT NULL,
    token_hint    TEXT NOT NULL DEFAULT '',
    github_login  TEXT NOT NULL DEFAULT '',
    created_at    BIGINT NOT NULL,
    last_used_at  BIGINT
);
CREATE INDEX idx_git_credentials_user ON git_credentials(user_id);

ALTER TABLE projects ADD COLUMN git_credential_id BIGINT REFERENCES git_credentials(id) ON DELETE SET NULL;
