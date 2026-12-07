//! Resolve (doc 21): one link, every platform. Turns whatever the user pasted (a store page, a
//! chart page like appmagic, a wiki, the game's site) into the game's ids on Google Play and the
//! App Store, before any download. Plain HTTP and 0 tokens: store URLs give ids directly, other
//! pages are read for store links, the App Store's public lookup gives the name, developer and
//! bundle id, and the other store is found by the same id or a search kept only when the
//! developer and the name match.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::Platform;
use crate::sources::{host_of, percent_encode};
use crate::text;

/// Plain GETs, so tests run on recorded pages.
pub trait Http: Send + Sync {
    /// The body of a 2xx answer, else why not.
    fn get(&self, url: &str) -> Result<String, String>;
}

/// The real web, through `curl`.
pub struct Curl;

impl Http for Curl {
    fn get(&self, url: &str) -> Result<String, String> {
        crate::sources::get_text(url)
    }
}

/// Recorded answers by exact URL; anything else fails like a 404.
#[derive(Debug, Clone, Default)]
pub struct Recorded(pub BTreeMap<String, String>);

impl Recorded {
    #[must_use]
    pub fn with(mut self, url: &str, body: &str) -> Self {
        self.0.insert(url.to_owned(), body.to_owned());
        self
    }
}

impl Http for Recorded {
    fn get(&self, url: &str) -> Result<String, String> {
        self.0
            .get(url)
            .cloned()
            .ok_or_else(|| format!("not recorded: {url}"))
    }
}

/// An App Store app: its track id (`6741567125`) and bundle id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IosApp {
    pub track_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bundle_id: Option<String>,
}

/// A copy fetched for one platform.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Got {
    pub platform: Platform,
    /// The app source it became.
    pub source: String,
    pub way: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<String>,
}

/// The game a link names, on each store.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub developer: Option<String>,
    /// The Play package (`com.example.critters`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub android: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ios: Option<IosApp>,
    /// How the second store's copy was found: `link` (the page links it), `bundle` (the same id
    /// on both stores) or `search` (a store search, kept by developer and name: check it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub matched_by: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub got: Vec<Got>,
}

impl AppRef {
    /// `android com.x  ios 6741567125`, for the first line of a fetch.
    #[must_use]
    pub fn ids_line(&self) -> String {
        let mut parts = Vec::new();
        if let Some(p) = &self.android {
            parts.push(format!("android {p}"));
        }
        if let Some(i) = &self.ios {
            parts.push(format!("ios {}", i.track_id));
        }
        if let Some(m) = self.matched_by.as_deref().filter(|m| *m != "link") {
            parts.push(format!("(matched by {m})"));
        }
        parts.join("  ")
    }
}

static PLAY_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"play\.google\.com/store/apps/details\?(?:[^\x22'\s<>]*?(?:&|&amp;))?id=([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)",
    )
    .expect("regex")
});
static APPLE_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:apps|itunes)\.apple\.com/[^\x22'\s<>]*?/id(\d{6,})").expect("regex")
});
static PACKAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$").expect("regex"));
static PLAY_DEV: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"href="/store/apps/dev(?:eloper)?\?id=[^"]*"[^>]*>(?:\s*<[^>]+>)*\s*([^<]+?)\s*<"#)
        .expect("regex")
});
static PLAY_RESULT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"/store/apps/details\?id=([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)")
        .expect("regex")
});

/// Ids a URL names by itself: store links, and chart and tracker pages that put the id in the
/// path (`appmagic.rocks/iphone/<slug>/<n>`, `…/google-play/<slug>/<pkg>`, Sensor Tower's
/// `/ios/…/<n>` and `/android/…/<pkg>`).
#[must_use]
pub fn ids_in_url(url: &str) -> (Option<String>, Option<String>) {
    let host = host_of(url);
    let path = url
        .split("://")
        .nth(1)
        .unwrap_or(url)
        .split_once('/')
        .map_or("", |(_, p)| p);
    if host == "play.google.com" {
        return (PLAY_LINK.captures(url).map(|c| c[1].to_owned()), None);
    }
    if host == "apps.apple.com" || host == "itunes.apple.com" {
        return (None, APPLE_LINK.captures(url).map(|c| c[1].to_owned()));
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    let segs: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let has = |names: &[&str]| {
        segs.iter()
            .any(|s| names.contains(&s.to_ascii_lowercase().as_str()))
    };
    let mut android = None;
    let mut ios = None;
    if has(&["iphone", "ipad", "ios", "app-store", "appstore"]) {
        ios = segs
            .iter()
            .rev()
            .map(|s| s.trim_start_matches("id"))
            .find(|s| s.len() >= 6 && s.chars().all(|c| c.is_ascii_digit()))
            .map(str::to_owned);
    }
    if has(&["google-play", "googleplay", "android", "play"]) {
        android = segs
            .iter()
            .rev()
            .find(|s| PACKAGE.is_match(s) && !s.contains(".htm") && !s.contains(".php"))
            .map(|s| (*s).to_owned());
    }
    (android, ios)
}

/// Whether a link names an app in its address alone (so decoding it fetches the app).
#[must_use]
pub fn names_app(url: &str) -> bool {
    let (a, i) = ids_in_url(url);
    a.is_some() || i.is_some()
}

/// Store ids a page links (the first of each).
#[must_use]
pub fn ids_in_page(html: &str) -> (Option<String>, Option<String>) {
    (
        PLAY_LINK.captures(html).map(|c| c[1].to_owned()),
        APPLE_LINK.captures(html).map(|c| c[1].to_owned()),
    )
}

/// What the App Store's public lookup says about an app.
#[derive(Debug, Clone, Default)]
struct AppleInfo {
    track_id: String,
    name: String,
    developer: String,
    bundle_id: Option<String>,
    seller_url: Option<String>,
}

fn apple_infos(body: &str) -> Vec<AppleInfo> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    v["results"]
        .as_array()
        .map(|rs| {
            rs.iter()
                .filter_map(|r| {
                    let track_id = r["trackId"]
                        .as_u64()
                        .map(|n| n.to_string())
                        .or_else(|| r["trackId"].as_str().map(str::to_owned))?;
                    Some(AppleInfo {
                        track_id,
                        name: r["trackName"].as_str().unwrap_or_default().to_owned(),
                        developer: r["artistName"]
                            .as_str()
                            .or_else(|| r["sellerName"].as_str())
                            .unwrap_or_default()
                            .to_owned(),
                        bundle_id: r["bundleId"].as_str().map(str::to_owned),
                        seller_url: r["sellerUrl"].as_str().map(str::to_owned),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn apple_lookup(http: &dyn Http, query: &str) -> Option<AppleInfo> {
    let body = http
        .get(&format!("https://itunes.apple.com/lookup?{query}"))
        .ok()?;
    apple_infos(&body).into_iter().next()
}

/// What a Play store page says: the name and developer (none when there is no such app).
#[derive(Debug, Clone, Default)]
struct PlayInfo {
    name: String,
    developer: Option<String>,
}

#[must_use]
fn play_url(package: &str) -> String {
    format!("https://play.google.com/store/apps/details?id={package}&hl=en&gl=us")
}

fn play_info(http: &dyn Http, package: &str) -> Option<PlayInfo> {
    let html = http.get(&play_url(package)).ok()?;
    let name = text::html_meta(&html, "og:title")
        .or_else(|| text::html_title(&html))?
        .replace(" - Apps on Google Play", "")
        .replace(" – Apps on Google Play", "")
        .trim()
        .to_owned();
    if name.is_empty() {
        return None;
    }
    let developer = PLAY_DEV
        .captures(&html)
        .map(|c| text::decode_entities(c[1].trim()));
    Some(PlayInfo { name, developer })
}

/// Turns a link into the game's ids on every store it is on.
#[must_use]
pub fn resolve(url: &str, http: &dyn Http) -> AppRef {
    let mut app = AppRef::default();
    let (mut android, mut ios) = ids_in_url(url);
    if android.is_none() && ios.is_none() {
        if let Ok(html) = http.get(url) {
            (android, ios) = ids_in_page(&html);
        }
    }
    if android.is_some() && ios.is_some() {
        app.matched_by = Some("link".to_owned());
    }
    let mut seller_url = None;
    if let Some(track) = ios {
        let info = apple_lookup(http, &format!("id={track}"));
        app.ios = Some(IosApp {
            track_id: track,
            bundle_id: info.as_ref().and_then(|i| i.bundle_id.clone()),
        });
        if let Some(info) = info {
            app.name = Some(info.name).filter(|n| !n.is_empty());
            app.developer = Some(info.developer).filter(|d| !d.is_empty());
            seller_url = info.seller_url;
        }
    }
    if let Some(pkg) = android {
        if let Some(info) = play_info(http, &pkg) {
            app.name.get_or_insert(info.name);
            if app.developer.is_none() {
                app.developer = info.developer;
            }
        }
        app.android = Some(pkg);
    }
    if app.ios.is_none() && app.android.is_some() {
        find_ios(&mut app, http);
    }
    if app.android.is_none() && app.ios.is_some() {
        find_android(&mut app, http, seller_url.as_deref());
    }
    app
}

/// The App Store copy of a Play app: the same bundle id, else a search kept by developer and
/// name.
fn find_ios(app: &mut AppRef, http: &dyn Http) {
    let Some(pkg) = app.android.clone() else {
        return;
    };
    if let Some(info) = apple_lookup(http, &format!("bundleId={pkg}"))
        && app
            .developer
            .as_deref()
            .is_none_or(|d| same_developer(d, &info.developer))
    {
        app.ios = Some(IosApp {
            track_id: info.track_id,
            bundle_id: info.bundle_id,
        });
        app.matched_by = Some("bundle".to_owned());
        return;
    }
    let (Some(name), Some(dev)) = (app.name.clone(), app.developer.clone()) else {
        return;
    };
    let url = format!(
        "https://itunes.apple.com/search?term={}&entity=software&limit=10",
        percent_encode(&short(&name))
    );
    let Ok(body) = http.get(&url) else {
        return;
    };
    if let Some(hit) = apple_infos(&body)
        .into_iter()
        .find(|i| same_developer(&dev, &i.developer) && same_name(&name, &i.name))
    {
        app.ios = Some(IosApp {
            track_id: hit.track_id,
            bundle_id: hit.bundle_id,
        });
        app.matched_by = Some("search".to_owned());
    }
}

/// The Play copy of an App Store app: the developer's site links it, else the same id as a
/// package, else a Play search kept by developer and name.
fn find_android(app: &mut AppRef, http: &dyn Http, seller_url: Option<&str>) {
    if let Some(site) = seller_url
        && let Ok(html) = http.get(site)
        && let (Some(pkg), _) = ids_in_page(&html)
    {
        app.android = Some(pkg);
        app.matched_by = Some("link".to_owned());
        return;
    }
    let dev = app.developer.clone();
    let name = app.name.clone();
    let matches = |info: &PlayInfo| {
        let dev_ok = match (&dev, &info.developer) {
            (Some(a), Some(b)) => same_developer(a, b),
            _ => false,
        };
        dev_ok && name.as_deref().is_none_or(|n| same_name(n, &info.name))
    };
    if let Some(bundle) = app.ios.as_ref().and_then(|i| i.bundle_id.clone())
        && PACKAGE.is_match(&bundle)
        && play_info(http, &bundle).is_some_and(|i| matches(&i))
    {
        app.android = Some(bundle);
        app.matched_by = Some("bundle".to_owned());
        return;
    }
    let Some(name) = app.name.clone() else {
        return;
    };
    let url = format!(
        "https://play.google.com/store/search?q={}&c=apps&hl=en&gl=us",
        percent_encode(&short(&name))
    );
    let Ok(html) = http.get(&url) else {
        return;
    };
    let mut seen = Vec::new();
    for c in PLAY_RESULT.captures_iter(&html) {
        let pkg = c[1].to_owned();
        if seen.contains(&pkg) {
            continue;
        }
        seen.push(pkg.clone());
        if seen.len() > 5 {
            break;
        }
        if play_info(http, &pkg).is_some_and(|i| matches(&i)) {
            app.android = Some(pkg);
            app.matched_by = Some("search".to_owned());
            return;
        }
    }
}

/// Words that say what a company is, not which one.
const COMPANY_WORDS: &[&str] = &[
    "ltd",
    "limited",
    "inc",
    "llc",
    "co",
    "corp",
    "corporation",
    "gmbh",
    "pte",
    "plc",
    "sa",
    "srl",
    "bv",
    "ab",
    "oy",
    "kk",
    "the",
    "company",
    "pty",
    "sas",
    "sl",
];

fn norm_words(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Whether two developer names are the same company (`Supercell Oy` = `Supercell`).
#[must_use]
pub fn same_developer(a: &str, b: &str) -> bool {
    let key = |s: &str| -> String {
        norm_words(s)
            .into_iter()
            .filter(|w| !COMPANY_WORDS.contains(&w.as_str()))
            .collect()
    };
    let (a, b) = (key(a), key(b));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    a == b || (a.len().min(b.len()) >= 4 && (a.contains(&b) || b.contains(&a)))
}

/// A name without its subtitle (`Clash of Critters: Arena PvP` → `Clash of Critters`).
fn short(name: &str) -> String {
    let head = name.split([':', '|', '–', '—']).next().unwrap_or(name);
    head.split(" - ").next().unwrap_or(head).trim().to_owned()
}

/// Whether two store titles are the same game (subtitles and case aside).
#[must_use]
pub fn same_name(a: &str, b: &str) -> bool {
    let key = |s: &str| norm_words(&short(s)).concat();
    let (a, b) = (key(a), key(b));
    !a.is_empty() && !b.is_empty() && (a == b || a.starts_with(&b) || b.starts_with(&a))
}
