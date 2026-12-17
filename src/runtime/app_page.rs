//! The pages visitors see on an app's domain instead of the app: offline (stopped, crashed or still
//! starting), under maintenance, or "this is a game server". One template, so they look alike.
//!
//! Caddy serves the offline and game pages from files next to its config, so they need neither the
//! app nor the panel to be running (see `Caddy::offline_block`). The maintenance page is served by
//! the panel on the app's own port (see `maintenance.rs`).

use crate::projects::Project;

const TEMPLATE: &str = include_str!("app_page.html");
const LOGO: &str = include_str!("../../public/logo-mark.svg");

const ICON_WEBSITE: &str = r#"<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>"#;
const ICON_SERVICE: &str = r#"<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>"#;
const ICON_WRENCH: &str = r#"<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>"#;
const ICON_GAME: &str = r#"<path d="M7 7h10a5 5 0 0 1 5 5.5c-.2 3-1 5.5-3 5.5-1.8 0-2.5-3-4-3H9c-1.5 0-2.2 3-4 3-2 0-2.8-2.5-3-5.5A5 5 0 0 1 7 7z"/><path d="M8 10v3M6.5 11.5h3M15.5 10.5h.01M17.5 12.5h.01"/>"#;

/// Game servers are services stored with the type `game` or `game:<catalog id>`.
pub fn is_game(p: &Project) -> bool {
    p.project_kind == "service" && (p.project_type == "game" || p.project_type.starts_with("game:"))
}

/// Whether a refused TCP connection proves the app is down. Not for most games: they listen on UDP,
/// which the web server cannot see. Minecraft is TCP.
pub fn refused_means_down(p: &Project) -> bool {
    !is_game(p) || p.project_type.starts_with("game:minecraft")
}

/// "This app is offline"; keeps checking and loads the app once it answers.
pub fn render_offline(p: &Project) -> String {
    let name = escape(&p.name);
    let (kind, icon, message) = if is_game(p) {
        ("Game", ICON_GAME, "The game server isn’t running right now, so you can’t join it yet. Try again in a few minutes.")
    } else if p.project_kind == "service" {
        ("Service", ICON_SERVICE, "This service isn’t running right now. This page will open it as soon as it’s back.")
    } else {
        ("Website", ICON_WEBSITE, "This website isn’t running right now. This page will open it as soon as it’s back.")
    };
    render(&format!("{name} is offline"), "offline", "is-down", kind, icon, message)
}

/// Maintenance mode, switched on in the panel.
pub fn render_maintenance(p: &Project) -> String {
    let (kind, message) = if is_game(p) {
        ("Game", "The game server is being worked on, so you can’t join it yet. It will be back soon.")
    } else {
        let kind = if p.project_kind == "service" { "Service" } else { "Website" };
        (kind, "We’re working on it and it will be back soon. This page will open it as soon as it’s ready.")
    };
    render(&format!("{} is under maintenance", escape(&p.name)), "maintenance", "is-busy", kind, ICON_WRENCH, message)
}

/// For a game server that may well be up, but has no web page to show.
pub fn render_game_info(p: &Project) -> String {
    render(
        &format!("{} is a game server", escape(&p.name)),
        "game",
        "is-info",
        "Game",
        ICON_GAME,
        "It can’t be opened in a browser. Start the game and add this address to your server list to join. If the game can’t connect either, the server is offline.",
    )
}

/// `headline` must already be escaped. `page` is also what the response's `X-WebDep-Page` header
/// says: the page's script reloads once it sees anything else.
fn render(headline: &str, page: &str, state: &str, kind: &str, icon: &str, message: &str) -> String {
    TEMPLATE
        .replace("{{PAGE}}", page)
        .replace("{{STATE}}", state)
        .replace("{{ICON}}", icon)
        .replace("{{KIND}}", kind)
        .replace("{{MESSAGE}}", message)
        .replace("{{RETRY}}", if page == "game" { "hidden" } else { "" })
        .replace("{{LOGO}}", LOGO)
        // Last: the app's name is the only text here that people choose.
        .replace("{{TITLE}}", headline)
        .replace("{{HEADLINE}}", headline)
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_name_themselves_the_way_their_response_header_does() {
        let p = crate::caddy::tests::sample_project();
        for (html, page, title) in [
            (render_offline(&p), "offline", "is offline"),
            (render_maintenance(&p), "maintenance", "is under maintenance"),
            (render_game_info(&p), "game", "is a game server"),
        ] {
            assert!(html.contains(&format!("data-page=\"{page}\"")));
            assert!(html.contains(title));
            assert!(!html.contains("{{"), "every placeholder is filled in");
        }
    }
}
