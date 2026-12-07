//! `web`: a browser game's files, when a link names no store app (Poki, itch.io, the game's own
//! site). The page is opened in headless Chrome and what the game loads is saved
//! ([`crate::app::web::fetch_site`]); the folder becomes its own app source, read like an unpacked
//! app. Without Chrome only the page and the files it names are saved. Nothing is run outside the
//! browser, and no site check (a cookie, a domain lock) is worked around.

use super::{AppRef, Ctx, Got, Outcome, Platform, Request, Try};
use crate::sources::{self, LinkKind, Source};
use mosim_project::Project;

/// The way id on report lines.
pub const WAY: &str = "web";

/// Whether to look for a web game: the link is a plain web page (not a store, video or wiki) and
/// either named no store app or `--platform web` asked for the web build (a site that has both).
#[must_use]
pub fn applies(link: &Source, app: &AppRef, req: &Request) -> bool {
    let no_store = app.android.is_none() && app.ios.is_none();
    link.link.unwrap_or(LinkKind::Web) == LinkKind::Web
        && req.via.is_none()
        && match req.platform {
            Some(p) => p == Platform::Web,
            None => no_store,
        }
}

/// Saves the page's game into a new app source. Missing tools go into `needs`.
pub fn fetch(
    project: &Project,
    link: &Source,
    app: &mut AppRef,
    req: &Request,
    cx: &Ctx<'_>,
    needs: &mut Vec<String>,
) -> Try {
    let row = |outcome: Outcome, detail: String, source: Option<String>| Try {
        platform: Platform::Web,
        way: WAY.to_owned(),
        outcome,
        detail,
        source,
        error: None,
    };
    if !req.again
        && let Some(got) = app.got.iter().find(|g| g.platform == Platform::Web)
        && sources::load(project, &got.source).is_ok()
    {
        return row(
            Outcome::Skipped,
            format!("have {} (--again fetches it again)", got.source),
            Some(got.source.clone()),
        );
    }
    let url = &link.origin;
    let html = match cx.http.get(url) {
        Ok(html) => html,
        Err(why) => return row(Outcome::Failed, format!("page: {why}"), None),
    };
    if !sources::looks_like_game(&html) {
        return row(
            Outcome::Failed,
            "no store app and the page isn't a game (no canvas or engine script)".to_owned(),
            None,
        );
    }
    let out = sources::reference_dir(project)
        .join(&link.id)
        .join("in/fetch")
        .join(WAY);
    let _ = std::fs::remove_dir_all(&out);
    let site = out.join("site");
    let made =
        crate::app::web::fetch_site(url, &html, &site, &out.join("page.png")).and_then(|f| {
            let game = app
                .name
                .clone()
                .or(f.title.clone())
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| sources::host_of(url));
            let game = sources::clip(&game, 80);
            app.name.get_or_insert_with(|| game.clone());
            let base = format!("{} web", super::short_name(&game));
            let name = format!("{game} (Web)");
            sources::add_fetched_dir(project, &site, &base, &name, &format!("fetch:web:{url}"))
                .map(|s| (s, f))
                .map_err(|e| e.to_string())
        });
    let _ = std::fs::remove_dir_all(&out);
    if let Some(fetch_dir) = out.parent() {
        let _ = std::fs::remove_dir(fetch_dir);
        let _ = fetch_dir.parent().map(std::fs::remove_dir);
    }
    let (source, f) = match made {
        Ok(made) => made,
        Err(why) => return row(Outcome::Failed, why, None),
    };
    // Without a headless Chrome only the files the page names are seen, not what the game
    // loads at run time.
    for tool in ["chrome", "node"] {
        if (cx.locate)(tool).is_none() && !needs.iter().any(|t| t == tool) {
            needs.push(tool.to_owned());
        }
    }
    if req.decode
        && let Err(e) = sources::scan(project, &source.id)
    {
        tracing::warn!(source = source.id, err = %e, "fetch: decode failed");
    }
    app.got.retain(|g| g.platform != Platform::Web);
    app.got.push(Got {
        platform: Platform::Web,
        source: source.id.clone(),
        way: WAY.to_owned(),
        version: None,
    });
    let bytes = sources::human_bytes(source.bytes.unwrap_or_default());
    row(
        Outcome::Ok,
        format!(
            "{} files ({})  {bytes}  → source {}",
            f.files, f.how, source.id
        ),
        Some(source.id),
    )
}
