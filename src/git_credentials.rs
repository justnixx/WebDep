//! Per-user GitHub tokens (table `git_credentials`, migrations/0003).
//!
//! A token belongs to one user. Only that user can list it, see its repositories or link it to an
//! app (admins included: they can revoke tokens, not use them). An app keeps the link
//! (`projects.git_credential_id`), so anyone allowed to deploy the app pulls with it, but only
//! for that app's repository. The token value never leaves the server except inside a single
//! clone/fetch request to the node running the app.

use serde::Serialize;

use crate::db::{now, DbPool};
use crate::vault::Vault;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CredentialInfo {
    pub id: i64,
    pub label: String,
    pub token_hint: String,
    pub github_login: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
    /// Apps linked to this token.
    pub projects: Vec<String>,
}

/// What a project page shows about its repository access. `label` only for the token's owner.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAccess {
    pub linked: bool,
    pub owner: String,
    pub mine: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential_id: Option<i64>,
}

type Row = (i64, i64, String, String, String, i64, Option<i64>, String);

const SELECT_ROW: &str = "SELECT c.id, c.user_id, c.label, c.token_hint, c.github_login, c.created_at, c.last_used_at, \
     COALESCE((SELECT string_agg(p.name, '\x1f' ORDER BY p.name) FROM projects p WHERE p.git_credential_id = c.id), '') \
     FROM git_credentials c";

fn to_info(r: Row) -> (i64, CredentialInfo) {
    let projects = r.7.split('\x1f').filter(|s| !s.is_empty()).map(str::to_string).collect();
    (
        r.1,
        CredentialInfo { id: r.0, label: r.2, token_hint: r.3, github_login: r.4, created_at: r.5, last_used_at: r.6, projects },
    )
}

pub async fn list_for_user(db: &DbPool, user_id: i64) -> Result<Vec<CredentialInfo>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&format!("{SELECT_ROW} WHERE c.user_id = $1 ORDER BY c.id"))
        .bind(user_id)
        .fetch_all(db)
        .await?;
    Ok(rows.into_iter().map(|r| to_info(r).1).collect())
}

pub async fn owner_of(db: &DbPool, credential_id: i64) -> Option<i64> {
    sqlx::query_scalar("SELECT user_id FROM git_credentials WHERE id = $1")
        .bind(credential_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
}

fn validate_token(token: &str) -> Result<String, String> {
    let t = token.trim();
    if t.is_empty() {
        return Err("Token is required".into());
    }
    if t.len() > 512 || !t.chars().all(|c| c.is_ascii_graphic()) {
        return Err("This doesn't look like a GitHub token".into());
    }
    Ok(t.to_string())
}

fn hint(token: &str) -> String {
    let tail: String = token.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("••••{tail}")
}

/// Runs `curl` against the GitHub API. The token goes through curl's stdin config, not argv,
/// so other local users can't read it from the process list.
pub async fn github_api(token: &str, url: &str) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;
    let mut child = tokio::process::Command::new("curl")
        .args(["-s", "-f", "--max-time", "10", "-K", "-", url])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("curl is not available: {e}"))?;
    let config = format!(
        "header = \"Authorization: Bearer {}\"\nheader = \"Accept: application/vnd.github+json\"\nheader = \"User-Agent: WebDep\"\n",
        token.trim()
    );
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes()).await;
    }
    let out = child.wait_with_output().await.map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err("GitHub rejected the request".into())
    }
}

/// Checks the token with GitHub and returns the account login it belongs to.
async fn github_login(token: &str) -> Result<String, String> {
    let body = github_api(token, "https://api.github.com/user")
        .await
        .map_err(|_| "GitHub rejected this token. Check it is valid and not expired.".to_string())?;
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|_| "Unexpected reply from GitHub".to_string())?;
    Ok(v["login"].as_str().unwrap_or("").to_string())
}

async fn insert(db: &DbPool, user_id: i64, label: &str, token: &str, login: &str) -> Result<i64, String> {
    let sealed = Vault::seal_setting(token)?;
    if !Vault::is_sealed(&sealed) && !cfg!(test) {
        return Err("Secrets vault is not initialised".into());
    }
    sqlx::query_scalar(
        "INSERT INTO git_credentials(user_id, label, token_sealed, token_hint, github_login, created_at)
         VALUES($1, $2, $3, $4, $5, $6) RETURNING id",
    )
    .bind(user_id)
    .bind(label)
    .bind(&sealed)
    .bind(hint(token))
    .bind(login)
    .bind(now())
    .fetch_one(db)
    .await
    .map_err(|e| e.to_string())
}

pub async fn create(db: &DbPool, user_id: i64, label: &str, token: &str) -> Result<CredentialInfo, String> {
    let token = validate_token(token)?;
    let login = github_login(&token).await?;
    let label = match label.trim() {
        "" if !login.is_empty() => login.clone(),
        "" => "GitHub".to_string(),
        l => l.chars().take(80).collect(),
    };
    let id = insert(db, user_id, &label, &token, &login).await?;
    list_for_user(db, user_id)
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "Token saved but could not be read back".to_string())
}

/// Deletes a token. Apps linked to it lose the link (FK ON DELETE SET NULL); their names are returned.
pub async fn delete(db: &DbPool, credential_id: i64) -> Result<Vec<String>, sqlx::Error> {
    let names: Vec<String> =
        sqlx::query_scalar("SELECT name FROM projects WHERE git_credential_id = $1 ORDER BY name")
            .bind(credential_id)
            .fetch_all(db)
            .await?;
    sqlx::query("DELETE FROM git_credentials WHERE id = $1").bind(credential_id).execute(db).await?;
    Ok(names)
}

/// Apps that would lose repository access if this user (and so their tokens) were deleted.
pub async fn projects_using_user_tokens(db: &DbPool, user_id: i64) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT p.name FROM projects p JOIN git_credentials c ON c.id = p.git_credential_id
         WHERE c.user_id = $1 ORDER BY p.name",
    )
    .bind(user_id)
    .fetch_all(db)
    .await
    .unwrap_or_default()
}

async fn open_token(db: &DbPool, credential_id: i64) -> Option<String> {
    let sealed: String = sqlx::query_scalar("SELECT token_sealed FROM git_credentials WHERE id = $1")
        .bind(credential_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()?;
    let token = Vault::open_setting(&sealed);
    if token.is_empty() {
        return None;
    }
    let _ = sqlx::query("UPDATE git_credentials SET last_used_at = $1 WHERE id = $2")
        .bind(now())
        .bind(credential_id)
        .execute(db)
        .await;
    Some(token)
}

/// Token an app pulls its repository with: the one linked to it, or `None` (anonymous).
pub async fn token_for_project(db: &DbPool, project_id: i64) -> Option<String> {
    let id: Option<i64> = sqlx::query_scalar("SELECT git_credential_id FROM projects WHERE id = $1")
        .bind(project_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .flatten();
    open_token(db, id?).await
}

/// The caller's own tokens, decrypted: `(id, label, token)`. Used to list their repositories only.
pub async fn tokens_of_user(db: &DbPool, user_id: i64) -> Vec<(i64, String, String)> {
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT id, label FROM git_credentials WHERE user_id = $1 ORDER BY id")
            .bind(user_id)
            .fetch_all(db)
            .await
            .unwrap_or_default();
    let mut out = Vec::new();
    for (id, label) in rows {
        if let Some(t) = open_token(db, id).await {
            out.push((id, label, t));
        }
    }
    out
}

/// Token for checking WebDep releases: env `GITHUB_TOKEN`, else the main admin's first token.
pub async fn updater_token(db: &DbPool) -> Option<String> {
    if let Some(t) = env_token() {
        return Some(t);
    }
    let id: Option<i64> = sqlx::query_scalar(
        "SELECT c.id FROM git_credentials c JOIN users u ON u.id = c.user_id
         WHERE u.username = 'admin' OR u.id = 1 ORDER BY c.id LIMIT 1",
    )
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    open_token(db, id?).await
}

pub fn env_token() -> Option<String> {
    std::env::var("GITHUB_TOKEN")
        .ok()
        .and_then(|v| v.split([',', '\n', ';']).map(str::trim).find(|t| !t.is_empty()).map(str::to_string))
}

pub async fn set_project_link(db: &DbPool, project_id: i64, credential_id: Option<i64>) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE projects SET git_credential_id = $1 WHERE id = $2")
        .bind(credential_id)
        .bind(project_id)
        .execute(db)
        .await
        .map(|_| ())
}

/// Same repository? GitHub URLs compare by `owner/name` (any URL form, case-insensitive).
pub fn same_repo(a: &str, b: &str) -> bool {
    use crate::git::Git;
    match (Git::extract_github_slug(a), Git::extract_github_slug(b)) {
        (Some(x), Some(y)) => x.eq_ignore_ascii_case(&y),
        _ => a.trim() == b.trim(),
    }
}

pub const TOKEN_IN_URL_MSG: &str =
    "Don't put a token in the repository URL: anyone who can view the app would see it. Add it under Profile > Git connections instead.";

/// Decides the app's linked token when it is created or edited. `requested` is what the caller
/// sent (`None` = field absent). Returns the value to store.
///
/// - Linking a token requires owning it (admins too).
/// - If someone other than the token's owner changes the repository, the link is dropped, so a
///   token can't be pointed at a repository its owner never connected.
pub async fn resolve_link(
    db: &DbPool,
    actor_id: i64,
    requested: Option<Option<i64>>,
    current: Option<i64>,
    repo_changed: bool,
) -> Result<Option<i64>, (axum::http::StatusCode, String)> {
    let owner = match requested.unwrap_or(current) {
        Some(id) => owner_of(db, id).await,
        None => None,
    };
    decide_link(actor_id, requested, current, repo_changed, owner).ok_or((
        axum::http::StatusCode::FORBIDDEN,
        "You can only link your own GitHub tokens".into(),
    ))
}

/// Pure rule behind `resolve_link`. `owner` = owner of the token that would be stored.
/// `None` result = refused.
fn decide_link(
    actor_id: i64,
    requested: Option<Option<i64>>,
    current: Option<i64>,
    repo_changed: bool,
    owner: Option<i64>,
) -> Option<Option<i64>> {
    let Some(id) = requested.unwrap_or(current) else { return Some(None) };
    let unchanged = Some(id) == current;
    if (unchanged && !repo_changed) || owner == Some(actor_id) {
        return Some(Some(id));
    }
    if unchanged {
        // Repository changed by someone else: drop the owner's token instead of reusing it.
        return Some(None);
    }
    None
}

pub async fn project_access(db: &DbPool, credential_id: Option<i64>, viewer_id: i64) -> ProjectAccess {
    let Some(id) = credential_id else {
        return ProjectAccess::default();
    };
    let row: Option<(i64, String, String)> = sqlx::query_as(
        "SELECT c.user_id, c.label, COALESCE(u.username, '') FROM git_credentials c
         LEFT JOIN users u ON u.id = c.user_id WHERE c.id = $1",
    )
    .bind(id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    match row {
        Some((owner_id, label, owner)) => {
            let mine = owner_id == viewer_id;
            ProjectAccess {
                linked: true,
                owner,
                mine,
                label: mine.then_some(label),
                credential_id: mine.then_some(id),
            }
        }
        None => ProjectAccess::default(),
    }
}

/// Legacy global tokens (settings `github_tokens` / `github_token`) from before per-user tokens.
fn parse_legacy(raw_json: Option<&str>, raw_single: Option<&str>) -> Vec<(String, String)> {
    let mut list: Vec<(String, String)> = Vec::new();
    let push = |label: Option<String>, token: &str, list: &mut Vec<(String, String)>| {
        let t = token.trim();
        if !t.is_empty() && !list.iter().any(|(_, x)| x == t) {
            let label = label.filter(|l| !l.trim().is_empty()).unwrap_or_else(|| format!("Token #{}", list.len() + 1));
            list.push((label.trim().to_string(), t.to_string()));
        }
    };
    if let Some(raw) = raw_json {
        if let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            for item in items {
                match item {
                    serde_json::Value::String(t) => push(None, &t, &mut list),
                    v => push(
                        v["label"].as_str().map(str::to_string),
                        v["token"].as_str().unwrap_or(""),
                        &mut list,
                    ),
                }
            }
        }
    }
    if let Some(raw) = raw_single {
        for part in raw.split([',', '\n', ';']) {
            push(None, part, &mut list);
        }
    }
    list
}

/// One-time move of the old global token pool: tokens become the main admin's, and each existing
/// GitHub app is linked to the first of them that can read its repository, so upgrades keep
/// deploying. Old settings rows are removed in the same transaction.
pub async fn migrate_legacy(db: &DbPool) {
    let read = |key: &'static str| async move {
        sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
            .bind(key)
            .fetch_optional(db)
            .await
            .ok()
            .flatten()
            .map(|v| Vault::open_setting(&v))
    };
    let (raw_json, raw_single) = (read("github_tokens").await, read("github_token").await);
    if raw_json.is_none() && raw_single.is_none() {
        return;
    }
    let tokens = parse_legacy(raw_json.as_deref(), raw_single.as_deref());
    let admin_id: Option<i64> =
        sqlx::query_scalar("SELECT id FROM users WHERE username = 'admin' OR id = 1 ORDER BY id LIMIT 1")
            .fetch_optional(db)
            .await
            .ok()
            .flatten();
    let Some(admin_id) = admin_id else { return };

    // Which token reaches each GitHub app (network; done before the transaction).
    let projects: Vec<(i64, String, String)> = sqlx::query_as(
        "SELECT id, repo_url, branch FROM projects WHERE git_credential_id IS NULL AND repo_url <> 'local'",
    )
    .fetch_all(db)
    .await
    .unwrap_or_default();
    let mut links: Vec<(i64, usize)> = Vec::new();
    for (pid, url, branch) in projects {
        if crate::git::Git::extract_github_slug(&url).is_none() {
            continue;
        }
        for (i, (_, tok)) in tokens.iter().enumerate() {
            let (u, b, t) = (url.clone(), branch.clone(), tok.clone());
            let ok = tokio::task::spawn_blocking(move || crate::git::Git::ls_remote(&u, &b, Some(&t)).is_ok())
                .await
                .unwrap_or(false);
            if ok {
                links.push((pid, i));
                break;
            }
        }
    }

    let result: Result<(), String> = async {
        let mut tx = db.begin().await.map_err(|e| e.to_string())?;
        let mut ids = Vec::new();
        for (label, tok) in &tokens {
            let sealed = Vault::seal_setting(tok)?;
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO git_credentials(user_id, label, token_sealed, token_hint, created_at)
                 VALUES($1, $2, $3, $4, $5) RETURNING id",
            )
            .bind(admin_id)
            .bind(label)
            .bind(&sealed)
            .bind(hint(tok))
            .bind(now())
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
            ids.push(id);
        }
        for (pid, i) in &links {
            sqlx::query("UPDATE projects SET git_credential_id = $1 WHERE id = $2")
                .bind(ids[*i])
                .bind(pid)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
        sqlx::query("DELETE FROM settings WHERE key IN ('github_tokens', 'github_token')")
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())
    }
    .await;
    match result {
        Ok(()) => tracing::info!(
            "Moved {} GitHub token(s) to the main admin's Git connections; linked {} app(s)",
            tokens.len(),
            links.len()
        ),
        Err(e) => tracing::warn!("Could not move legacy GitHub tokens: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_tokens_parse_and_dedupe() {
        let list = parse_legacy(
            Some(r#"[{"label":"work","token":"ghp_a"},{"label":"","token":"ghp_b"},"ghp_a"]"#),
            Some("ghp_c, ghp_b"),
        );
        let tokens: Vec<&str> = list.iter().map(|(_, t)| t.as_str()).collect();
        assert_eq!(tokens, ["ghp_a", "ghp_b", "ghp_c"]);
        assert_eq!(list[0].0, "work");
        assert_eq!(list[1].0, "Token #2");
    }

    #[test]
    fn only_the_owner_can_link_a_token() {
        const NIKHIL: i64 = 2;
        const PRIYA: i64 = 3;
        // Creating an app with your own token: allowed; with someone else's: refused (admins too).
        assert_eq!(decide_link(NIKHIL, Some(Some(10)), None, true, Some(NIKHIL)), Some(Some(10)));
        assert_eq!(decide_link(PRIYA, Some(Some(10)), None, true, Some(NIKHIL)), None);
        // Public repository: no token.
        assert_eq!(decide_link(PRIYA, Some(None), None, true, None), Some(None));
        // Priya edits Nikhil's app without touching the repository: the link stays.
        assert_eq!(decide_link(PRIYA, None, Some(10), false, Some(NIKHIL)), Some(Some(10)));
        // Priya points it at another repository: Nikhil's token is dropped, not reused.
        assert_eq!(decide_link(PRIYA, None, Some(10), true, Some(NIKHIL)), Some(None));
        // Nikhil changes his own app's repository: his token stays.
        assert_eq!(decide_link(NIKHIL, None, Some(10), true, Some(NIKHIL)), Some(Some(10)));
        // Priya can swap in her own token, or unlink.
        assert_eq!(decide_link(PRIYA, Some(Some(11)), Some(10), false, Some(PRIYA)), Some(Some(11)));
        assert_eq!(decide_link(PRIYA, Some(None), Some(10), false, None), Some(None));
    }

    #[test]
    fn same_repo_compares_github_slugs() {
        assert!(same_repo("https://github.com/Acme/App.git", "git@github.com:acme/app"));
        assert!(!same_repo("https://github.com/acme/app", "https://github.com/acme/other"));
        assert!(same_repo("local", "local"));
    }

    #[test]
    fn token_validation_and_hint() {
        assert!(validate_token("  ").is_err());
        assert!(validate_token("ghp_has space").is_err());
        assert_eq!(validate_token(" ghp_abcd1234 ").unwrap(), "ghp_abcd1234");
        assert_eq!(hint("ghp_abcd1234"), "••••1234");
    }
}
