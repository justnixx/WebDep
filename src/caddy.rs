use std::fs;
#[cfg(unix)]
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::projects::Project;
use crate::runtime::app_page;

/// Header of the master Caddyfile. No global options block: automatic HTTPS is Caddy's
/// default, and `auto_https on` is not a valid value (Caddy rejects the whole file).
const MASTER_HEADER: &str = "# WebDep — Master Multi-Website Caddyfile\n# Generated automatically for all hosted projects\n\n";

/// `contents` (the system Caddyfile) with an import of WebDep's sites added, or `None` when it has
/// one. Only Unix has a system Caddyfile to edit; tests run everywhere.
#[cfg(any(unix, test))]
fn with_webdep_import(contents: &str, caddy_dir: &Path) -> Option<String> {
    let caddy_dir_str = caddy_dir.to_string_lossy();
    if contents.lines().any(|line| {
        let line = line.trim_start();
        line.starts_with("import ") && line.contains(caddy_dir_str.as_ref())
    }) {
        return None;
    }

    let import_path = format!("{}/{}.caddy", caddy_dir.display(), "*")
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let mut updated = contents.to_string();
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    if !updated.trim().is_empty() {
        updated.push('\n');
    }
    updated.push_str("# WebDep panel sites\n");
    updated.push_str(&format!("import \"{import_path}\"\n"));
    Some(updated)
}

pub struct Caddy {
    caddy_dir: PathBuf,
}

impl Caddy {
    pub fn new(data_dir: &Path) -> Self {
        let caddy_dir = data_dir.join("caddy");
        fs::create_dir_all(&caddy_dir).ok();
        Self { caddy_dir }
    }

    fn is_safe_caddy_token(s: &str) -> bool {
        !s.is_empty()
            && !s.chars().any(|c| {
                c.is_whitespace()
                    || c.is_control()
                    || matches!(c, '{' | '}' | ';' | '#' | '"' | '\'' | '`' | '\\')
            })
    }

    /// `bind` line for an app served on one node IP (only a well-formed address is written).
    fn bind_line(p: &Project) -> String {
        match p.bind_ip.trim().parse::<std::net::IpAddr>() {
            Ok(ip) if !ip.is_unspecified() => format!("    bind {ip}\n"),
            _ => String::new(),
        }
    }

    /// The part of a site's config that shows WebDep's page when the app does not answer. It only
    /// handles errors Caddy makes itself (the app refused, dropped or never answered the request):
    /// error pages the app sends are passed on untouched.
    fn offline_block(&self, p: &Project, safe_slug: &str) -> String {
        let dir = std::path::absolute(&self.caddy_dir).unwrap_or_else(|_| self.caddy_dir.clone());
        let dir = dir.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
        let page = |matcher: &str, file: &str| {
            format!(
                "        handle {matcher} {{\n            root * \"{dir}\"\n            rewrite * /{safe_slug}-{file}.html\n            header Cache-Control \"no-store\"\n            header Retry-After 15\n            header X-WebDep-Page {file}\n            file_server\n        }}\n"
            )
        };
        let gateway = "{err.status_code} in [502, 503, 504]";
        let mut block = String::from("    handle_errors {\n");
        if app_page::is_game(p) {
            if app_page::refused_means_down(p) {
                block.push_str(&format!(
                    "        @refused expression `{gateway} && {{err.message}}.contains(\"connection refused\")`\n"
                ));
                block.push_str(&page("@refused", "offline"));
            }
            block.push_str(&format!("        @gateway expression `{gateway}`\n"));
            block.push_str(&page("@gateway", "game"));
        } else {
            block.push_str(&format!("        @gateway expression `{gateway}`\n"));
            block.push_str(&page("@gateway", "offline"));
        }
        block.push_str("    }\n");
        block
    }

    /// Writes the pages `offline_block` points to.
    fn write_offline_pages(&self, p: &Project) {
        let _ = fs::write(self.caddy_dir.join(format!("{}-offline.html", p.slug)), app_page::render_offline(p));
        if app_page::is_game(p) {
            let _ = fs::write(self.caddy_dir.join(format!("{}-game.html", p.slug)), app_page::render_game_info(p));
        }
    }

    /// Brings the site configs already on this server up to date with this version of WebDep (and
    /// with the apps' current settings). Returns whether any changed, so Caddy needs a reload.
    pub fn refresh_existing(&self, projects: &[Project]) -> bool {
        let mut changed = false;
        for p in projects {
            let Ok(before) = fs::read_to_string(self.caddy_dir.join(format!("{}.caddy", p.slug))) else {
                continue;
            };
            // Mid-move: the HTTP-only config stays until the move switches HTTPS on.
            if before == self.generate_staging_http_config(p) {
                continue;
            }
            if before == self.generate_config(p) {
                self.write_offline_pages(p);
            } else {
                changed |= self.write_config(p, projects).is_ok();
            }
        }
        changed
    }

    /// Generates Caddyfile snippet for an individual project.
    /// In Caddy, automatic HTTPS via Let's Encrypt / ZeroSSL is 100% automatic for any domain!
    pub fn generate_config(&self, p: &Project) -> String {
        let port = p.port.unwrap_or(3000);
        let safe_slug: String = p
            .slug
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
            .collect();
        let fallback_domain = if safe_slug.is_empty() {
            "app.local".to_string()
        } else {
            format!("{}.local", safe_slug)
        };
        let domains: Vec<String> = p
            .domains
            .iter()
            .map(|d| d.trim().to_string())
            .filter(|d| Self::is_safe_caddy_token(d))
            .collect();
        let domain_str = if domains.is_empty() {
            fallback_domain
        } else {
            domains.join(", ")
        };

        let status_note = if p.app_status == "maintenance" {
            "# Status: Maintenance Page Responder active on upstream port"
        } else {
            "# Status: Live application upstream"
        };

        let safe_name = p.name.replace(['\r', '\n'], " ");
        let mut config = format!(
            "# WebDep Auto-Generated Caddyfile\n# Project: {name} ({slug})\n# Automatic HTTPS, HTTP/3, and reverse proxy\n{status_note}\n\n{domains} {{\n{bind}    reverse_proxy 127.0.0.1:{port}\n",
            name = safe_name,
            slug = safe_slug,
            status_note = status_note,
            domains = domain_str,
            bind = Self::bind_line(p),
            port = port
        );

        let ssl_email = p.ssl_email.trim();
        if !ssl_email.is_empty() && Self::is_safe_caddy_token(ssl_email) {
            config.push_str(&format!("    tls {}\n", ssl_email));
        }

        config.push_str(&self.offline_block(p, &safe_slug));
        config.push_str("}\n");
        config
    }

    /// Generates the master unified Caddyfile for all active websites.
    pub fn generate_master_caddyfile(&self, projects: &[Project]) -> String {
        let mut master = String::from(MASTER_HEADER);

        for p in projects {
            if p.project_kind == "service" && (p.domains.is_empty() || p.port.is_none()) {
                continue;
            }
            master.push_str(&self.generate_config(p));
            master.push('\n');
        }

        master
    }

    pub fn generate_staging_http_config(&self, p: &Project) -> String {
        let port = p.port.unwrap_or(3000);
        let safe_slug: String = p
            .slug
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
            .collect();
        let fallback_domain = if safe_slug.is_empty() {
            "http://app.local".to_string()
        } else {
            format!("http://{}.local", safe_slug)
        };
        let domains: Vec<String> = p
            .domains
            .iter()
            .map(|d| d.trim().to_string())
            .filter(|d| Self::is_safe_caddy_token(d))
            .map(|d| {
                if d.starts_with("http://") || d.starts_with("https://") {
                    d
                } else {
                    format!("http://{d}")
                }
            })
            .collect();
        let domain_str = if domains.is_empty() {
            fallback_domain
        } else {
            domains.join(", ")
        };

        let safe_name = p.name.replace(['\r', '\n'], " ");
        format!(
            "# WebDep Stage-1 Pre-Warm HTTP Caddyfile (ACME deferred until DNS cutover)\n# Project: {name} ({slug})\n\n{domains} {{\n{bind}    reverse_proxy 127.0.0.1:{port}\n}}\n",
            name = safe_name,
            slug = safe_slug,
            domains = domain_str,
            bind = Self::bind_line(p),
            port = port
        )
    }

    pub fn write_staging_http_config(&self, p: &Project, all_projects: &[Project]) -> Result<PathBuf, std::io::Error> {
        let conf = self.generate_staging_http_config(p);
        let path = self.caddy_dir.join(format!("{}.caddy", p.slug));
        fs::write(&path, conf)?;

        let mut master = String::from(MASTER_HEADER);
        for item in all_projects {
            if item.id == p.id {
                master.push_str(&self.generate_staging_http_config(p));
                master.push('\n');
            } else {
                if item.project_kind == "service" && (item.domains.is_empty() || item.port.is_none()) {
                    continue;
                }
                master.push_str(&self.generate_config(item));
                master.push('\n');
            }
        }
        let master_path = self.caddy_dir.join("Caddyfile");
        fs::write(&master_path, master)?;
        Ok(path)
    }

    pub fn write_config(&self, p: &Project, all_projects: &[Project]) -> Result<PathBuf, std::io::Error> {
        self.write_offline_pages(p);

        let conf = self.generate_config(p);
        let path = self.caddy_dir.join(format!("{}.caddy", p.slug));
        fs::write(&path, conf)?;

        // Also update master Caddyfile for all hosted websites
        let master_path = self.caddy_dir.join("Caddyfile");
        fs::write(&master_path, self.generate_master_caddyfile(all_projects))?;

        Ok(path)
    }

    pub fn remove_project_config(&self, slug: &str, remaining_projects: &[Project]) {
        if !slug.trim().is_empty() {
            let _ = fs::remove_file(self.caddy_dir.join(format!("{}.caddy", slug)));
            for page in ["maintenance", "offline", "game"] {
                let _ = fs::remove_file(self.caddy_dir.join(format!("{slug}-{page}.html")));
            }
        }
        let master_path = self.caddy_dir.join("Caddyfile");
        let _ = fs::write(&master_path, self.generate_master_caddyfile(remaining_projects));
        let _ = self.reload();
    }

    pub fn reload(&self) -> Result<(), String> {
        #[cfg(unix)]
        {
            // One at a time: two reloads could both add the import, or undo each other's edit.
            static SYSTEM_CADDYFILE: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = SYSTEM_CADDYFILE.lock().unwrap_or_else(|e| e.into_inner());
            let system_caddyfile = Path::new("/etc/caddy/Caddyfile");
            if system_caddyfile.exists() {
                let caddy_dir = fs::canonicalize(&self.caddy_dir).map_err(|e| {
                    format!(
                        "Could not resolve WebDep Caddy config directory '{}': {e}",
                        self.caddy_dir.display()
                    )
                })?;
                let original = fs::read_to_string(system_caddyfile).map_err(|e| {
                    format!(
                        "Could not read system Caddyfile '{}': {e}",
                        system_caddyfile.display()
                    )
                })?;
                let updated = with_webdep_import(&original, &caddy_dir);
                if let Some(updated) = &updated {
                    let addition = updated
                        .as_str()
                        .strip_prefix(original.as_str())
                        .unwrap_or(updated.as_str());
                    fs::OpenOptions::new()
                        .append(true)
                        .open(system_caddyfile)
                        .and_then(|mut file| file.write_all(addition.as_bytes()))
                        .map_err(|e| {
                            format!(
                                "Could not add WebDep's site import to '{}': {e}",
                                system_caddyfile.display()
                            )
                        })?;
                }

                let validation = Command::new("caddy")
                    .args([
                        "validate",
                        "--config",
                        system_caddyfile.to_str().unwrap_or("/etc/caddy/Caddyfile"),
                        "--adapter",
                        "caddyfile",
                    ])
                    .output()
                    .map_err(|e| format!("Could not run Caddy config validation: {e}"))
                    .and_then(|o| {
                        if o.status.success() {
                            Ok(())
                        } else {
                            Err(String::from_utf8_lossy(&o.stderr).trim().to_string())
                        }
                    });
                if let Err(e) = validation {
                    if updated.is_some() {
                        if let Err(rollback_error) = fs::write(system_caddyfile, &original) {
                            return Err(format!(
                                "Caddy rejected the WebDep import ({e}); also failed to restore '{}': {rollback_error}",
                                system_caddyfile.display()
                            ));
                        }
                    }
                    return Err(format!("Caddy rejected its system config: {e}"));
                }

                if let Ok(o) = Command::new("sudo")
                    .args(["-n", "systemctl", "reload", "caddy"])
                    .output()
                {
                    if o.status.success() {
                        return Ok(());
                    }
                }

                let out = Command::new("caddy")
                    .args([
                        "reload",
                        "--config",
                        system_caddyfile.to_str().unwrap_or("/etc/caddy/Caddyfile"),
                        "--adapter",
                        "caddyfile",
                    ])
                    .output()
                    .map_err(|e| format!("Could not reload Caddy: {e}"))?;
                return if out.status.success() {
                    Ok(())
                } else {
                    Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
                };
            }
        }

        let master_path = self.caddy_dir.join("Caddyfile");

        let out = Command::new("caddy")
            .args(["reload", "--config", master_path.to_str().unwrap_or("Caddyfile")])
            .output();

        match out {
            Ok(o) => {
                if o.status.success() {
                    Ok(())
                } else {
                    let err = String::from_utf8_lossy(&o.stderr);
                    Err(err.to_string())
                }
            }
            Err(_) => {
                // Graceful note when caddy is not installed locally
                Ok(())
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn sample_project() -> Project {
        Project {
            id: 10,
            name: "Shift Demo".to_string(),
            slug: "shift-demo".to_string(),
            repo_url: "https://github.com/org/repo".to_string(),
            branch: "main".to_string(),
            project_type: "node".to_string(),
            deploy_method: "managed".to_string(),
            deploy_dir: "/var/webdep/sites/shift-demo".to_string(),
            port: Some(43012),
            install_cmd: String::new(),
            build_cmd: String::new(),
            start_cmd: "node server.js".to_string(),
            health_url: String::new(),
            health_timeout_s: 30,
            stability_s: 0,
            auto_deploy: false,
            webhook_secret: None,
            current_release_id: None,
            deployed_sha: None,
            last_poll_at: None,
            app_status: "running".to_string(),
            app_pid: None,
            app_started_at: None,
            domains: vec!["app.example.com".to_string(), "www.example.com".to_string()],
            ssl_email: "ops@example.com".to_string(),
            created_at: 0,
            updated_at: 0,
            project_kind: "website".to_string(),
            access_mode: "public".to_string(),
            allowed_ips: String::new(),
            node_id: Some(2),
            placement_version: 1,
            assigned_port: Some(43012),
            bind_ip: String::new(),
            cpu_limit: 0,
            memory_limit_mb: 0,
            disk_limit_mb: 0,
            backup_limit: 0,
            git_credential_id: None,
        }
    }

    #[test]
    fn master_caddyfile_has_no_invalid_global_options() {
        let caddy = Caddy::new(&std::env::temp_dir().join("webdep-caddy-master-test"));
        let master = caddy.generate_master_caddyfile(&[sample_project()]);
        // `auto_https on` is rejected by Caddy and made the whole file fail to load.
        assert!(!master.contains("auto_https"));
        assert!(master.contains("app.example.com, www.example.com {"));
    }

    #[test]
    fn system_caddyfile_import_preserves_existing_sites_and_is_idempotent() {
        let caddy_dir = Path::new("/opt/webdep/data/caddy");
        let existing = "dev.revvlabs.in {\n    reverse_proxy 127.0.0.1:4600\n}\n";
        let updated = with_webdep_import(existing, caddy_dir).unwrap();

        assert!(updated.starts_with(existing));
        assert!(updated.contains("import \"/opt/webdep/data/caddy/*.caddy\""));
        assert!(with_webdep_import(&updated, caddy_dir).is_none());
    }

    #[test]
    fn stopped_apps_get_the_offline_page_and_games_are_not_called_down_wrongly() {
        let dir = std::env::temp_dir().join("webdep-caddy-offline-test");
        let _ = fs::remove_dir_all(&dir);
        let caddy = Caddy::new(&dir);
        let read = |f: &str| fs::read_to_string(dir.join("caddy").join(f)).unwrap();

        let mut site = sample_project();
        site.name = "<b>Shop</b> {{LOGO}}".into();
        caddy.write_config(&site, std::slice::from_ref(&site)).unwrap();
        assert!(read("shift-demo.caddy").contains("rewrite * /shift-demo-offline.html"));
        assert!(read("shift-demo.caddy").contains("header X-WebDep-Page offline"), "the page's script looks for it");
        let page = read("shift-demo-offline.html");
        assert!(page.contains("<h1>&lt;b&gt;Shop&lt;/b&gt; {{LOGO}} is offline</h1>"), "the name is shown as plain text");
        assert!(!page.contains("{{MESSAGE}}") && !page.contains("{{STATE}}") && !page.contains("{{RETRY}}"));
        assert!(!caddy.refresh_existing(std::slice::from_ref(&site)), "nothing to reload when nothing changed");

        // Minecraft listens on TCP, so a refused connection means it is down.
        let mut game = sample_project();
        game.project_kind = "service".into();
        game.project_type = "game:minecraft-paper".into();
        let conf = caddy.generate_config(&game);
        assert!(conf.contains("connection refused") && conf.contains("-offline.html") && conf.contains("-game.html"));
        // Valheim listens on UDP: Caddy is refused even while it runs.
        game.project_type = "game:valheim".into();
        let conf = caddy.generate_config(&game);
        assert!(!conf.contains("-offline.html") && conf.contains("-game.html"));
        assert!(caddy.refresh_existing(std::slice::from_ref(&game)), "an outdated config is rewritten");

        caddy.remove_project_config("shift-demo", &[]);
        assert!(!dir.join("caddy/shift-demo-offline.html").exists());
        assert!(!dir.join("caddy/shift-demo-game.html").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn staging_http_config_avoids_acme_and_https_config_enables_tls() {
        let dir = std::env::temp_dir().join("webdep-caddy-stage-test");
        let caddy = Caddy::new(&dir);
        let p = sample_project();

        let stage1 = caddy.generate_staging_http_config(&p);
        assert!(stage1.contains("http://app.example.com, http://www.example.com {"));
        assert!(stage1.contains("reverse_proxy 127.0.0.1:43012"));
        assert!(!stage1.contains("tls ops@example.com"));

        let stage2 = caddy.generate_config(&p);
        assert!(stage2.contains("app.example.com, www.example.com {"));
        assert!(stage2.contains("tls ops@example.com"));

        assert!(!stage2.contains("bind "));

        let mut bound = sample_project();
        bound.bind_ip = "203.0.113.7".into();
        assert!(caddy.generate_config(&bound).contains("    bind 203.0.113.7\n    reverse_proxy"));
        assert!(caddy.generate_staging_http_config(&bound).contains("bind 203.0.113.7"));
        bound.bind_ip = "203.0.113.7 } evil {".into();
        assert!(!caddy.generate_config(&bound).contains("bind"));

        caddy.write_staging_http_config(&p, std::slice::from_ref(&p)).unwrap();
        let disk = fs::read_to_string(dir.join("caddy/shift-demo.caddy")).unwrap();
        assert!(disk.contains("http://app.example.com"));
        let _ = fs::remove_dir_all(&dir);
    }
}

