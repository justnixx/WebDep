use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::time::{sleep, Duration};

use super::limits::{DeployClock, DeployLimits};
use super::builder::{merge_copy_dir, record_release_start_cmd, recorded_release_start_cmd, switch_current, run_shell_cmd};
use super::service_update::ServiceUpdate;
use super::Deployer;
use crate::db::now;
use crate::git::{CommitInfo, Git};

/// Runs file and Git work on a thread that may block.
async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|e| Err(e.to_string()))
}

impl Deployer {
    /// Copy the app's last output lines into the deployment log, so a failed start shows *why*
    /// (e.g. "can't open file 'server.py'") instead of only an exit status.
    async fn attach_recent_app_output(&self, project_id: i64, dep_id: i64) {
        // stderr/stdout are read asynchronously; give the reader a moment to flush.
        sleep(Duration::from_millis(400)).await;
        let mut lines = self.logs.list(Some(project_id), None, Some("app"), None, 12).await;
        // Only output from this start attempt, not older request logs.
        let cutoff = now() - 20_000;
        lines.retain(|l| l.ts >= cutoff);
        if lines.is_empty() {
            return;
        }
        lines.sort_by_key(|l| l.id);
        self.logs.add(Some(project_id), Some(dep_id), "deployment", "error", "Last output from the app:");
        for l in lines {
            self.logs.add(Some(project_id), Some(dep_id), "app", &l.level, &l.message);
        }
    }

    /// After a failed start or health check, put the previously live release back so a broken
    /// deploy does not leave the site down.
    async fn restore_previous_release(&self, p: &crate::projects::Project, dep_id: i64, current_symlink: &Path) {
        let Some(prev_id) = p.current_release_id else {
            return;
        };
        let prev_dir: Option<String> = sqlx::query_scalar("SELECT dir FROM releases WHERE id = $1")
            .bind(prev_id)
            .fetch_optional(&self.db)
            .await
            .ok()
            .flatten();
        let Some(prev_dir) = prev_dir.map(PathBuf::from).filter(|d| d.is_dir()) else {
            return;
        };
        switch_current(current_symlink, &prev_dir);
        let env_map = self.projects.get_env_map(p.id).await;
        // The failed deploy may have come with a new start command: run the old release the way it last worked.
        let mut prev_project = p.clone();
        if let Some(cmd) = recorded_release_start_cmd(&prev_dir) {
            prev_project.start_cmd = cmd;
        }
        match self.runtime.start_project(&prev_project, env_map, Some(&prev_dir)).await {
            Ok(pid) => self.logs.add(
                Some(p.id),
                Some(dep_id),
                "deployment",
                "warn",
                &format!("Restored the previous release #{prev_id} (PID {pid}): the site keeps serving the last working version."),
            ),
            Err(e) => self.logs.add(
                Some(p.id),
                Some(dep_id),
                "deployment",
                "error",
                &format!("Could not restore the previous release #{prev_id}: {e}"),
            ),
        };
    }

    /// Drops an update of a service that went wrong before it was started.
    async fn give_up_update(&self, p: &crate::projects::Project, dep_id: i64, update: &mut Option<ServiceUpdate>) {
        let Some(update) = update.take() else { return };
        if let Err(e) = run_blocking(move || update.undo()).await {
            self.logs.add(Some(p.id), Some(dep_id), "deployment", "error", &e);
        }
    }

    /// Puts back the version of a service that worked before, and runs it again if it was running.
    async fn restore_previous_service(&self, p: &crate::projects::Project, dep_id: i64, update: ServiceUpdate) {
        let was_running = p.app_status == "running";
        {
            // The failed version may still be running and hold its files open.
            let lock = self.runtime.get_project_lock(p.id);
            let _guard = lock.lock().await;
            self.runtime.kill_project_everything(p).await;
            self.runtime.mark_project_stopped(p.id).await;
        }
        let deploy_dir = PathBuf::from(&p.deploy_dir);
        if let Err(e) = run_blocking(move || update.undo()).await {
            self.logs.add(Some(p.id), Some(dep_id), "deployment", "error", &e);
            return;
        }
        if !was_running {
            self.logs.add(Some(p.id), Some(dep_id), "deployment", "warn", "Put the previous version back. It stays stopped, as it was before.");
            return;
        }
        let mut previous = p.clone();
        if let Some(cmd) = recorded_release_start_cmd(&deploy_dir) {
            previous.start_cmd = cmd;
        }
        let env_map = self.projects.get_env_map(p.id).await;
        let (level, line) = match self.runtime.start_project(&previous, env_map, Some(&deploy_dir.join("app"))).await {
            Ok(pid) => ("warn", format!("Put the previous version back and started it (PID {pid}).")),
            Err(e) => ("error", format!("Put the previous version back, but it did not start: {e}")),
        };
        self.logs.add(Some(p.id), Some(dep_id), "deployment", level, &line);
    }

    pub async fn run_deploy(self: Arc<Self>, project_id: i64, dep_id: i64) {
        {
            let mut spawned = self.spawned_deployments.lock().unwrap();
            if !spawned.insert(dep_id) {
                // Worker already running or queued for this deployment ID
                return;
            }
        }

        let permit = match self.acquire_queue_permit(project_id, dep_id, "deployment").await {
            Some(p) => p,
            None => return,
        };

        self.execute_deploy_inner(project_id, dep_id).await;
        drop(permit);
    }

    pub(crate) async fn execute_deploy_inner(&self, project_id: i64, dep_id: i64) {
        let p = match self.projects.get(project_id).await {
            Ok(Some(p)) => p,
            _ => {
                self.finish_deployment(dep_id, "failed", Some("Project not found")).await;
                return;
            }
        };

        let start_stop_seq = self.runtime.get_stop_seq(p.id);
        let container = self.runtime.ensure_container(&p).await;
        self.logs.add(
            Some(p.id),
            Some(dep_id),
            "deployment",
            "info",
            &format!(
                "Starting deployment #{} for {} in isolated container '{}' (Port: {}, DB: {})",
                dep_id,
                p.name,
                container.container_id,
                container.port,
                container.db_dir.display()
            ),
        );

        // Stage 1: Fetching
        self.update_stage(dep_id, "fetching").await;
        let limits = DeployLimits::load(&self.db).await;
        let clock = DeployClock::start(limits, self.cancel_flag(dep_id));
        if let Err(e) = limits.check_disk(Path::new(&p.deploy_dir)).await {
            self.fail_deployment_step(dep_id, p.id, "deployment", &e).await;
            return;
        }

        let repo_dir = Path::new(&p.deploy_dir).join("repo");
        let local_source = crate::git::is_local_source(&p.repo_url);
        if local_source {
            self.logs.add(
                Some(p.id),
                Some(dep_id),
                "deployment",
                "info",
                "No Git repository configured: deploying the files uploaded in the Files tab",
            );
        } else if let Err(e) = {
            let token = crate::git_credentials::token_for_project(&self.db, p.id).await;
            // Git blocks its thread: several deployments at once would otherwise freeze the panel.
            let (url, dir, branch, clock) = (p.repo_url.clone(), repo_dir.clone(), p.branch.clone(), clock.clone());
            run_blocking(move || Git::clone_or_fetch_until(&url, &dir, &branch, token.as_deref(), Some(&clock))).await
        } {
            self.fail_deployment_step(dep_id, p.id, "github", &format!("Git fetch failed: {}", e)).await;
            return;
        }

        let _ = sqlx::query("UPDATE projects SET last_poll_at = $1 WHERE id = $2")
            .bind(now())
            .bind(p.id)
            .execute(&self.db)
            .await;

        let requested_sha: Option<String> =
            sqlx::query_scalar::<_, Option<String>>("SELECT sha FROM deployments WHERE id = $1")
                .bind(dep_id)
                .fetch_optional(&self.db)
                .await
                .ok()
                .flatten()
                .flatten()
                .filter(|s| !s.trim().is_empty());

        // Commit dates are Unix seconds (as reported by `git log --format=%at`).
        let local_commit = local_source.then(|| crate::git::local_snapshot_commit(now() / 1000));
        let head = match (local_commit.as_ref(), requested_sha) {
            (Some(c), _) => c.sha.clone(),
            (None, Some(sha)) => sha,
            (None, None) => match Git::resolve_head(&repo_dir) {
                Ok(h) => h,
                Err(e) => {
                    self.finish_deployment(dep_id, "failed", Some(&e)).await;
                    return;
                }
            },
        };

        // Stage 2: Pulling
        self.update_stage(dep_id, "pulling").await;
        let is_service = p.project_kind == "service";
        let mut release_dir = Path::new(&p.deploy_dir).join("releases").join(format!("rel-{}", dep_id));
        if local_source {
            let app_dir = Path::new(&p.deploy_dir).join("app");
            if is_service {
                // Manual services run straight from their persistent `app/` folder.
                let _ = tokio::fs::create_dir_all(&app_dir).await;
                release_dir = app_dir;
            } else if let Err(e) = {
                let (from, to) = (app_dir.clone(), release_dir.clone());
                run_blocking(move || crate::git::snapshot_local_files(&from, &to)).await
            } {
                self.logs.add(Some(p.id), Some(dep_id), "deployment", "error", &e);
                self.finish_deployment(dep_id, "failed", Some(&e)).await;
                return;
            }
        } else if let Err(e) = {
            let (repo, sha, dir) = (repo_dir.clone(), head.clone(), release_dir.clone());
            run_blocking(move || Git::checkout(&repo, &sha, &dir)).await
        } {
            self.logs.add(Some(p.id), Some(dep_id), "deployment", "error", &format!("Checkout error: {}", e));
            self.finish_deployment(dep_id, "failed", Some(&e)).await;
            return;
        }

        // Backend services run from their persistent `app/` folder. Untracked files there (.env, local
        // configs, databases, uploads) are never deleted or overwritten.
        let app_dir = Path::new(&p.deploy_dir).join("app");
        let mut update: Option<ServiceUpdate> = None;
        if is_service && !local_source && p.current_release_id.is_some() && app_dir.is_dir() {
            // A version that works is there: it stays until the new one is built.
            let (dir, release) = (PathBuf::from(&p.deploy_dir), release_dir.clone());
            let commands = [p.install_cmd.clone(), p.build_cmd.clone()];
            let prepared = run_blocking(move || {
                ServiceUpdate::prepare(&dir, &release, &[commands[0].as_str(), commands[1].as_str()])
            });
            match prepared.await {
                Ok(u) => {
                    for note in u.notes() {
                        self.logs.add(Some(p.id), Some(dep_id), "deployment", "info", &note);
                    }
                    release_dir = u.build_dir();
                    update = Some(u);
                }
                Err(e) => {
                    self.fail_deployment_step(dep_id, p.id, "deployment", &e).await;
                    return;
                }
            }
        } else if is_service && !local_source {
            // The first version: nothing to protect, and its files stay to look into if it fails.
            if let Err(e) = {
                let (from, to) = (release_dir.clone(), app_dir.clone());
                run_blocking(move || merge_copy_dir(&from, &to).map_err(|e| e.to_string())).await
            } {
                self.logs.add(Some(p.id), Some(dep_id), "deployment", "error", &format!("Merge error: {}", e));
                self.finish_deployment(dep_id, "failed", Some(&e)).await;
                return;
            }
            let _ = tokio::fs::remove_dir_all(&release_dir).await;
            self.logs.add(
                Some(p.id),
                Some(dep_id),
                "deployment",
                "info",
                "Merged repository files into live service folder (existing .env and untracked files preserved)",
            );
            release_dir = app_dir.clone();
        }
        // Where the version runs once it is live.
        let live_dir = if is_service { app_dir } else { release_dir.clone() };

        let commit_info = local_commit.unwrap_or_else(|| Git::get_commit_info(&repo_dir, &head).unwrap_or(CommitInfo {
            sha: head.clone(),
            short_sha: head[..7.min(head.len())].to_string(),
            author: "System".to_string(),
            date: now(),
            message: "Deploy".to_string(),
        }));

        // Insert release record
        let release_id: i64 = sqlx::query_scalar(
            "INSERT INTO releases(project_id, deployment_id, sha, short_sha, message, author, committed_at, dir, status, created_at) \
             VALUES($1, $2, $3, $4, $5, $6, $7, $8, 'pulled', $9) RETURNING id",
        )
        .bind(p.id)
        .bind(dep_id)
        .bind(&head)
        .bind(&commit_info.short_sha)
        .bind(&commit_info.message)
        .bind(&commit_info.author)
        .bind(commit_info.date)
        .bind(live_dir.to_str().unwrap_or(""))
        .bind(now())
        .fetch_one(&self.db)
        .await
        .unwrap_or(0);

        let _ = sqlx::query("UPDATE deployments SET release_id = $1, sha = $2 WHERE id = $3")
            .bind(if release_id > 0 { Some(release_id) } else { None })
            .bind(&head)
            .bind(dep_id)
            .execute(&self.db)
            .await;

        // Link release `data/` folder to isolated container DB and write container-isolated .env
        if !is_service {
            self.runtime.link_work_dir_to_container(&release_dir, &container);
            let env_map = self.projects.get_env_map(p.id).await;
            let (_isolated_env, dotenv_body) = self.runtime.build_container_env(&p, &env_map, &container);
            crate::runtime::container::write_app_dotenv(&release_dir.join(".env"), dotenv_body).await;
        }

        // Stage 3: Installing dependencies
        match super::builder::effective_install_cmd(&release_dir, &p.install_cmd) {
            None => {
                self.logs.add(Some(p.id), Some(dep_id), "build", "info", super::builder::NO_INSTALL_MSG);
            }
            Some(cmd) => {
                self.update_stage(dep_id, "installing").await;
                let logs = self.logs.clone();
                let pid = p.id;
                let log_fn = move |ch: &str, lvl: &str, line: &str| {
                    logs.add(Some(pid), Some(dep_id), ch, lvl, line);
                };
                if let Err(e) = super::builder::run_install_cmd(&cmd, &release_dir, Some(&clock), log_fn).await {
                    self.give_up_update(&p, dep_id, &mut update).await;
                    self.finish_deployment(dep_id, "failed", Some(&e)).await;
                    return;
                }
            }
        }

        // Stage 4: Building (auto-detect 'npm run build' if build_cmd is empty but package.json has a build script)
        let effective_build_cmd = if !p.build_cmd.trim().is_empty() {
            p.build_cmd.clone()
        } else {
            let pkg_path = release_dir.join("package.json");
            let mut detected = String::new();
            if let Ok(pkg_txt) = tokio::fs::read_to_string(&pkg_path).await {
                if pkg_txt.contains("\"build\"") {
                    detected = "npm run build".to_string();
                }
            }
            detected
        };

        if !effective_build_cmd.trim().is_empty() {
            self.update_stage(dep_id, "building").await;
            self.logs.add(Some(p.id), Some(dep_id), "build", "info", &format!("Running build: {}", effective_build_cmd));
            if let Err(e) = run_shell_cmd(&effective_build_cmd, &release_dir, &self.logs, p.id, dep_id, clock.step()).await {
                self.give_up_update(&p, dep_id, &mut update).await;
                self.fail_deployment_step(dep_id, p.id, "build", &format!("Build failed: {}", e)).await;
                return;
            }
        }

        // The last moment to give up: from here on the new version goes live.
        if let Err(e) = clock.go_live() {
            self.give_up_update(&p, dep_id, &mut update).await;
            self.fail_deployment_step(dep_id, p.id, "deployment", &e).await;
            return;
        }

        // Stage 5: Deploying (Atomic Symlink Switch)
        self.update_stage(dep_id, "deploying").await;
        if let Some(mut u) = update.take() {
            let moved = {
                let lock = self.runtime.get_project_lock(p.id);
                let _guard = lock.lock().await;
                // Stopped first, so it can't write its old files over the new ones on the way out.
                self.runtime.kill_project_everything(&p).await;
                run_blocking(move || Ok(u.go_live().map_or_else(|e| (Err(e), None), |()| (Ok(()), Some(u))))).await
            };
            let error = match moved {
                Ok((Ok(()), u)) => {
                    update = u;
                    None
                }
                Ok((Err(e), _)) | Err(e) => Some(e),
            };
            if let Some(e) = error {
                // The files are back already: only the app has to run again.
                if p.app_status == "running" {
                    let env_map = self.projects.get_env_map(p.id).await;
                    let _ = self.runtime.start_project(&p, env_map, Some(&live_dir)).await;
                }
                self.fail_deployment_step(dep_id, p.id, "deployment", &e).await;
                return;
            }
        }
        let release_dir = live_dir;
        let current_symlink = Path::new(&p.deploy_dir).join("current");
        switch_current(&current_symlink, &release_dir);

        // Stage 6: Health Checking
        if self.runtime.get_stop_seq(p.id) != start_stop_seq {
            self.logs.add(
                Some(p.id),
                Some(dep_id),
                "deployment",
                "warn",
                "Website was stopped by user during deployment — release built and linked without starting process.",
            );
            if let Some(u) = update.take() {
                let _ = run_blocking(move || { u.keep(); Ok(()) }).await;
                self.runtime.mark_project_stopped(p.id).await;
            }
            let ts = now();
            let _ = sqlx::query(
                "UPDATE releases SET status = 'succeeded', build_status = 'success', health_status = 'ok', deployed_at = $1 WHERE id = $2",
            )
            .bind(ts)
            .bind(release_id)
            .execute(&self.db)
            .await;
            let _ = sqlx::query(
                "UPDATE projects SET current_release_id = $1, deployed_sha = $2, updated_at = $3 WHERE id = $4",
            )
            .bind(release_id)
            .bind(&head)
            .bind(ts)
            .bind(p.id)
            .execute(&self.db)
            .await;
            self.finish_deployment(dep_id, "success", None).await;
            return;
        }

        self.update_stage(dep_id, "health_checking").await;
        let env_map = self.projects.get_env_map(p.id).await;
        if let Err(e) = self.runtime.start_project(&p, env_map, Some(&release_dir)).await {
            self.attach_recent_app_output(p.id, dep_id).await;
            match update.take() {
                Some(u) => self.restore_previous_service(&p, dep_id, u).await,
                None if !is_service => self.restore_previous_release(&p, dep_id, &current_symlink).await,
                None => {}
            }
            self.fail_deployment_step(dep_id, p.id, "app", &format!("Start failed: {}", e)).await;
            return;
        }

        if !p.health_url.trim().is_empty() {
            let port_str = p.port.unwrap_or(3000).to_string();
            let resolved_health_url = p.health_url.replace("{{PORT}}", &port_str);
            self.logs.add(Some(p.id), Some(dep_id), "health", "info", &format!("Probing health check URL: {}", resolved_health_url));
            if let Err(e) = self.runtime.health_check(&resolved_health_url, p.health_timeout_s as u64).await {
                self.attach_recent_app_output(p.id, dep_id).await;
                match update.take() {
                    Some(u) => self.restore_previous_service(&p, dep_id, u).await,
                    None if !is_service => self.restore_previous_release(&p, dep_id, &current_symlink).await,
                    None => {}
                }
                self.fail_deployment_step(dep_id, p.id, "health", &format!("Health check failed: {}", e)).await;
                return;
            }
        }

        // Stability window
        if p.stability_s > 0 {
            sleep(Duration::from_secs(p.stability_s as u64)).await;
        }

        // Services keep it next to `app/`, which belongs to the app.
        record_release_start_cmd(if is_service { Path::new(&p.deploy_dir) } else { &release_dir }, &p.start_cmd);
        if let Some(u) = update.take() {
            let _ = run_blocking(move || { u.keep(); Ok(()) }).await;
        }

        // Mark success
        let ts = now();
        let _ = sqlx::query(
            "UPDATE releases SET status = 'succeeded', build_status = 'success', health_status = 'ok', deployed_at = $1 WHERE id = $2",
        )
        .bind(ts)
        .bind(release_id)
        .execute(&self.db)
        .await;
        let _ = sqlx::query(
            "UPDATE projects SET current_release_id = $1, deployed_sha = $2, updated_at = $3 WHERE id = $4",
        )
        .bind(release_id)
        .bind(&head)
        .bind(ts)
        .bind(p.id)
        .execute(&self.db)
        .await;

        self.logs.add(Some(p.id), Some(dep_id), "deployment", "info", "Deployment completed successfully! Version is live.");
        self.finish_deployment(dep_id, "success", None).await;
    }

    pub async fn run_rollback(self: Arc<Self>, project_id: i64, dep_id: i64, target_release_id: i64) {
        {
            let mut spawned = self.spawned_deployments.lock().unwrap();
            if !spawned.insert(dep_id) {
                return;
            }
        }

        let permit = match self.acquire_queue_permit(project_id, dep_id, "rollback").await {
            Some(p) => p,
            None => return,
        };

        let p = match self.projects.get(project_id).await {
            Ok(Some(p)) => p,
            _ => {
                self.finish_deployment(dep_id, "failed", Some("Project not found")).await;
                drop(permit);
                return;
            }
        };

        let releases = self.list_releases(project_id).await;
        let target = match releases.into_iter().find(|r| r.id == target_release_id) {
            Some(r) => Some(r),
            None => self
                .list_releases(project_id)
                .await
                .into_iter()
                .find(|r| r.status == "succeeded"),
        };

        let target = match target {
            Some(r) => r,
            None => {
                self.execute_deploy_inner(project_id, dep_id).await;
                drop(permit);
                return;
            }
        };

        self.logs.add(
            Some(p.id),
            Some(dep_id),
            "rollback",
            "info",
            &format!("Rolling back {} to Release #{} ({})", p.name, target.id, target.short_sha),
        );

        let _ = sqlx::query(
            "UPDATE deployments SET release_id = $1, from_release_id = $2, sha = $3 WHERE id = $4",
        )
        .bind(target.id)
        .bind(p.current_release_id)
        .bind(&target.sha)
        .bind(dep_id)
        .execute(&self.db)
        .await;

        let release_dir = PathBuf::from(&target.dir);
        if !release_dir.exists() {
            self.execute_deploy_inner(project_id, dep_id).await;
            drop(permit);
            return;
        }
        if let Err(e) = self.cancel_flag(dep_id).close() {
            self.fail_deployment_step(dep_id, p.id, "rollback", &e).await;
            return;
        }
        self.update_stage(dep_id, "deploying").await;

        let current_symlink = Path::new(&p.deploy_dir).join("current");
        switch_current(&current_symlink, &release_dir);

        self.update_stage(dep_id, "health_checking").await;
        let env_map = self.projects.get_env_map(p.id).await;
        if let Err(e) = self.runtime.start_project(&p, env_map, Some(&release_dir)).await {
            self.fail_deployment_step(dep_id, p.id, "rollback", &format!("Start failed: {}", e)).await;
            drop(permit);
            return;
        }

        let ts = now();
        let _ = sqlx::query(
            "UPDATE projects SET current_release_id = $1, deployed_sha = $2, updated_at = $3 WHERE id = $4",
        )
        .bind(target.id)
        .bind(&target.sha)
        .bind(ts)
        .bind(p.id)
        .execute(&self.db)
        .await;

        self.logs.add(Some(p.id), Some(dep_id), "rollback", "info", &format!("Rollback to Release #{} succeeded!", target.id));
        self.finish_deployment(dep_id, "success", None).await;
        drop(permit);
    }
}
