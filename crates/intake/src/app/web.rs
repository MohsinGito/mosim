//! `web`: HTML5 builds (Phaser, Pixi, Construct, Cocos web, Unity WebGL, `PlayCanvas`…), from a zip
//! or a game URL. Most web games ship readable JSON config, often the richest source of all; the
//! generic step turns it into tables. This plugin adds the engine, the scripts (with source maps
//! unpacked into `raw/code/`), atlases, Spine skeletons and Tiled maps.
//!
//! [`fetch_site`] opens a game URL in headless Chrome and saves what it loads (`har.js`); without
//! Chrome it falls back to the page and the scripts and JSON it names.

use std::path::{Path, PathBuf};
use std::time::Duration;

use regex::Regex;
use serde::Deserialize;
use serde_json::Value;

use super::{Ctx, Decoder, Detected, Listing, Outcome, Report, Step, ext};

pub struct Web;
pub static WEB: Web = Web;

const HAR_JS: &str = concat!(
    include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../engine/src/chrome.js"
    )),
    include_str!("har.js")
);

/// `(marker in the scripts, engine)`.
const ENGINES: &[(&str, &str)] = &[
    ("Phaser.Game", "Phaser"),
    ("phaser", "Phaser"),
    ("PIXI.Application", "Pixi"),
    ("pixi.js", "Pixi"),
    ("C3Runtime", "Construct 3"),
    ("c3runtime", "Construct 3"),
    ("createUnityInstance", "Unity WebGL"),
    ("UnityLoader", "Unity WebGL"),
    ("cc.game", "Cocos (web)"),
    ("CocosEngine", "Cocos (web)"),
    ("pc.Application", "PlayCanvas"),
    ("BABYLON.Engine", "Babylon.js"),
    ("THREE.WebGLRenderer", "three.js"),
    ("gdjs.", "GDevelop"),
    ("defold", "Defold"),
];

/// The scripts of a listing worth reading for markers (biggest first, capped).
fn scripts(files: &Listing) -> Vec<&str> {
    let mut js = files.matching(|p| matches!(ext(p).as_str(), "js" | "mjs"));
    js.sort_by_key(|p| std::cmp::Reverse(std::fs::metadata(files.path(p)).map_or(0, |m| m.len())));
    js.truncate(30);
    js
}

impl Decoder for Web {
    fn id(&self) -> &'static str {
        "web"
    }

    fn detect(&self, files: &Listing) -> Option<Detected> {
        let html = files.any(|p| {
            let depth = p.matches('/').count();
            ext(p) == "html" && depth <= 3
        });
        if !html || files.any(|p| p.ends_with(".so") || p.ends_with("AndroidManifest.xml")) {
            return None;
        }
        let mut engines: Vec<&str> = Vec::new();
        for p in scripts(files) {
            let head = files.head(p, 2 * 1024 * 1024);
            let text = String::from_utf8_lossy(&head);
            for (marker, name) in ENGINES {
                if text.contains(marker) && !engines.contains(name) {
                    engines.push(name);
                }
            }
        }
        if files.any(|p| p.ends_with(".unityweb") || p.ends_with(".loader.js"))
            && !engines.contains(&"Unity WebGL")
        {
            engines.push("Unity WebGL");
        }
        let label = engines
            .first()
            .map_or_else(|| "Web (HTML5)".to_owned(), |e| format!("{e} (web)"));
        Some(Detected {
            plugin: "web".to_owned(),
            label,
            traits: engines.iter().skip(1).map(|e| (*e).to_owned()).collect(),
        })
    }

    fn steps(&self, _: &Detected) -> Vec<Step> {
        vec![
            Step {
                name: "scripts",
                version: "1",
                run: code,
            },
            Step {
                name: "assets",
                version: "2",
                run: assets,
            },
        ]
    }
}

#[derive(Deserialize)]
struct SourceMap {
    #[serde(default)]
    sources: Vec<String>,
    #[serde(default, rename = "sourcesContent")]
    contents: Vec<Option<String>>,
}

fn safe_rel(s: &str) -> String {
    s.split(['/', '\\'])
        .filter(|p| !p.is_empty() && *p != "." && *p != ".." && !p.contains(':'))
        .map(|p| {
            p.chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@') {
                        c
                    } else {
                        '_'
                    }
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Scripts into `raw/code/`: the original sources from source maps when there are any.
fn code(cx: &Ctx<'_>) -> Outcome {
    let code = cx.source.join("raw/code");
    let _ = std::fs::remove_dir_all(&code);
    let mut report = Report::default();
    let mut from_maps = 0;
    for m in cx.files.matching(|p| ext(p) == "map") {
        let Ok(map) =
            std::fs::read(cx.files.path(m)).map(|b| serde_json::from_slice::<SourceMap>(&b))
        else {
            continue;
        };
        let Ok(map) = map else { continue };
        for (src, body) in map.sources.iter().zip(map.contents.iter()) {
            let Some(body) = body else { continue };
            if src.contains("node_modules") || src.contains("webpack/") {
                continue;
            }
            let rel = safe_rel(src);
            if rel.is_empty() {
                continue;
            }
            let to = code.join("src").join(&rel);
            if let Some(d) = to.parent() {
                let _ = std::fs::create_dir_all(d);
            }
            if std::fs::write(&to, body).is_ok() {
                from_maps += 1;
            }
        }
    }
    let mut kept = 0;
    for p in cx
        .files
        .matching(|p| matches!(ext(p).as_str(), "js" | "mjs"))
    {
        let to = code.join("bundle").join(p.replace('/', "__"));
        if let Some(d) = to.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        if std::fs::copy(cx.files.path(p), &to).is_ok() {
            kept += 1;
        }
    }
    report.count("scripts", u64::try_from(from_maps + kept).unwrap_or(0));
    report.handled.push("map".to_owned());
    Outcome::Done(
        format!("{kept} scripts, {from_maps} original sources from source maps"),
        report,
    )
}

/// Atlases (`TexturePacker` `frames`), Spine skeletons, Tiled maps, bitmap fonts.
fn assets(cx: &Ctx<'_>) -> Outcome {
    let mut report = Report::default();
    for p in cx
        .files
        .matching(|p| matches!(ext(p).as_str(), "json" | "atlas" | "tmj" | "fnt"))
    {
        let path = cx.files.path(p);
        if std::fs::metadata(&path).map_or(true, |m| m.len() > 16 * 1024 * 1024) {
            continue;
        }
        if ext(p) == "atlas" {
            report.count("atlases", 1);
            continue;
        }
        if ext(p) == "fnt" {
            report.count("fonts", 1);
            continue;
        }
        let Ok(v) = std::fs::read(&path).map(|b| serde_json::from_slice::<Value>(&b)) else {
            continue;
        };
        let Ok(v) = v else { continue };
        if let Some(frames) = v.get("frames") {
            report.count("atlases", 1);
            // UI atlases (buttons, panels) are evidence for the UI as much as for the look.
            if p.to_ascii_lowercase().contains("ui") {
                report.count("ui_atlases", 1);
            }
            let n = frames
                .as_object()
                .map(serde_json::Map::len)
                .or_else(|| frames.as_array().map(Vec::len))
                .unwrap_or(0);
            report.count("sprites", n as u64);
        } else if v.get("skeleton").is_some() && v.get("bones").is_some() {
            report.count("skeletons", 1);
            if let Some(anims) = v.get("animations").and_then(Value::as_object) {
                report.count("animations", anims.len() as u64);
            }
        } else if v.get("layers").is_some() && v.get("tilesets").is_some() {
            report.count("levels", 1);
        }
    }
    report
        .handled
        .extend(["atlas".to_owned(), "fnt".to_owned()]);
    Outcome::Done(
        format!(
            "{} atlases · {} sprites · {} levels",
            report.counts.get("atlases").copied().unwrap_or(0),
            report.counts.get("sprites").copied().unwrap_or(0),
            report.counts.get("levels").copied().unwrap_or(0)
        ),
        report,
    )
}

// ---------------------------------------------------------------------------------------------
// Fetching a web game

#[derive(Debug, Deserialize)]
struct HarOut {
    #[serde(default)]
    files: Vec<HarFile>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HarFile {
    #[allow(dead_code)]
    url: String,
}

/// What a site fetch saved.
#[derive(Debug, Clone, Default)]
pub struct Fetched {
    pub files: usize,
    pub title: Option<String>,
    pub shot: Option<PathBuf>,
    /// How: `Chrome` or `page + linked files`.
    pub how: &'static str,
}

/// Saves a web game's files into `dest` (`<host>/<path>`) and a screenshot to `shot`.
pub fn fetch_site(url: &str, page_html: &str, dest: &Path, shot: &Path) -> Result<Fetched, String> {
    // The page itself, where the decoders look for it (`<host>/index.html`).
    let page = dest.join(safe_rel(host(url))).join("index.html");
    if let Some(dir) = page.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&page, page_html);
    if let (Some(chrome), Ok(_)) = (
        mosim_engine::show::capture::find_chrome(),
        crate::tools::locate("node").ok_or(()),
    ) {
        let payload = serde_json::to_vec(&serde_json::json!({
            "chrome": chrome,
            "url": url,
            "dest": dest,
            "shot": shot,
            "waitMs": 10_000,
            "maxFiles": 300,
        }))
        .map_err(|e| e.to_string())?;
        if let Ok(out) = mosim_engine::checks::runtime_lint::run_node(
            "intake-har",
            HAR_JS,
            &payload,
            Duration::from_secs(90),
        ) {
            if let Ok(out) = serde_json::from_slice::<HarOut>(&out) {
                if !out.files.is_empty() {
                    return Ok(Fetched {
                        files: out.files.len(),
                        title: (!out.title.is_empty()).then_some(out.title),
                        shot: shot.is_file().then(|| shot.to_path_buf()),
                        how: "Chrome",
                    });
                }
                if let Some(e) = out.error {
                    tracing::debug!(err = %e, "headless fetch found nothing; trying links");
                }
            }
        }
    }
    // Without Chrome: the page, its scripts, and the JSON/atlas paths named in them.
    let n = fetch_linked(url, page_html, dest);
    if n == 0 {
        return Err("found no scripts or data files on the page".to_owned());
    }
    Ok(Fetched {
        files: n,
        title: None,
        shot: None,
        how: "page + linked files",
    })
}

/// Resolves `href` against `base` (absolute, protocol-relative, root-relative, relative).
#[must_use]
pub fn join_url(base: &str, href: &str) -> Option<String> {
    let href = href.trim();
    if href.starts_with("http://") || href.starts_with("https://") {
        return Some(href.to_owned());
    }
    if href.starts_with("data:") || href.starts_with("javascript:") || href.starts_with('#') {
        return None;
    }
    let (scheme, rest) = base.split_once("://")?;
    if let Some(r) = href.strip_prefix("//") {
        return Some(format!("{scheme}://{r}"));
    }
    let host = rest.split(['/', '?', '#']).next()?;
    if href.starts_with('/') {
        return Some(format!("{scheme}://{host}{href}"));
    }
    let path = rest[host.len()..].split(['?', '#']).next().unwrap_or("/");
    let dir = path.rsplit_once('/').map_or("", |(d, _)| d);
    let mut parts: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
    for seg in href.split('/') {
        match seg {
            "." | "" => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    Some(format!("{scheme}://{host}/{}", parts.join("/")))
}

fn host(url: &str) -> &str {
    url.split("://")
        .nth(1)
        .and_then(|r| r.split(['/', '?', '#']).next())
        .unwrap_or("")
}

fn fetch_linked(url: &str, html: &str, dest: &Path) -> usize {
    let src_re = Regex::new(r#"<script[^>]+src\s*=\s*["']([^"']+)["']"#).expect("regex");
    let asset_re = Regex::new(r#"["'`]([\w./@-]+\.(?:json|atlas|csv|tmj))["'`]"#).expect("regex");
    let save = |u: &str| -> Option<Vec<u8>> {
        let rel = safe_rel(&format!(
            "{}/{}",
            host(u),
            u.split("://")
                .nth(1)?
                .split_once('/')
                .map_or("index.html", |(_, p)| p)
                .split(['?', '#'])
                .next()
                .unwrap_or("")
        ));
        let to = dest.join(rel);
        crate::sources::fetch(u, &to).ok()
    };
    let mut n = 0;
    let mut scripts = Vec::new();
    for c in src_re.captures_iter(html).take(40) {
        if let Some(u) = join_url(url, &c[1]) {
            if let Some(body) = save(&u) {
                n += 1;
                // A source map next to it, when the server has one.
                if save(&format!("{u}.map")).is_some() {
                    n += 1;
                }
                scripts.push((u, String::from_utf8_lossy(&body).into_owned()));
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    for (script_url, body) in std::iter::once((url.to_owned(), html.to_owned())).chain(scripts) {
        for c in asset_re.captures_iter(&body) {
            if seen.len() >= 200 {
                break;
            }
            // Paths in game code are usually relative to the page, not the script.
            for base in [url, script_url.as_str()] {
                if let Some(u) = join_url(base, &c[1]).filter(|u| host(u) == host(url)) {
                    if seen.insert(u.clone()) && save(&u).is_some() {
                        n += 1;
                        break;
                    }
                }
            }
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_resolve_like_a_browser() {
        let base = "https://game.example/play/index.html?x=1";
        assert_eq!(
            join_url(base, "data/items.json").unwrap(),
            "https://game.example/play/data/items.json"
        );
        assert_eq!(
            join_url(base, "../cfg.json").unwrap(),
            "https://game.example/cfg.json"
        );
        assert_eq!(
            join_url(base, "/a.js").unwrap(),
            "https://game.example/a.js"
        );
        assert_eq!(
            join_url(base, "//cdn.x/b.js").unwrap(),
            "https://cdn.x/b.js"
        );
        assert!(join_url(base, "data:x").is_none());
        assert_eq!(safe_rel("webpack:///../src/../Shop.ts"), "src/Shop.ts");
    }
}
