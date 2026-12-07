//! The one browser helper (0 tokens): pages shot in headless Chrome, each in its own browser
//! context. Every picture Mosim takes of a page goes through [`run`]: thumbnails, Reskin's Before,
//! board mockups, the Scenario play check, bot runs and `mosim show`. A page can wait for its stage
//! to settle, run a start and poll a result, or hold the page's clock and shoot at exact times.

use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::time::Duration;

use mosim_project::devices::resolve_devices;
use mosim_project::{Device, Project};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::checks::game::GameIssue;
use crate::error::{Error, Result};

const SCRIPT: &str = concat!(include_str!("../chrome.js"), include_str!("capture.js"));
const CLOCK: &str = include_str!("clock.js");

/// One page to open and shoot.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    /// The full URL (see [`game_url`] for the game's dev server).
    pub url: String,
    pub width: f64,
    pub height: f64,
    /// Device pixel ratio (1 when 0).
    pub dpr: f64,
    /// No network for the page (a mockup file must not reach out).
    pub offline: bool,
    /// A JS expression that is truthy once the page can start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ready: Option<String>,
    pub ready_ms: u64,
    /// A JS expression evaluated once ready (promises are awaited).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    /// Shoot once the stage is built and its files are in (`wait_ms` is then the upper bound);
    /// otherwise after `wait_ms`.
    pub settle: bool,
    pub wait_ms: u64,
    /// With `settle`: how long a page that never says it is built waits (default 1.1 s).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_ms: Option<u64>,
    /// A JS expression polled every 0.5 s until it isn't null; its value is returned.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poll: Option<String>,
    pub timeout_ms: u64,
    /// State the game must expose (`globalThis.__mosimState`), dot paths allowed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expect: Option<serde_json::Map<String, Value>>,
    /// The picture, once the page is done.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shot: Option<PathBuf>,
    /// Hold the page's clock and shoot at exact times.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frames: Option<Frames>,
}

/// Frames at exact times on the page's held clock.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frames {
    /// Where `f000.png`, `f001.png`… go.
    pub dir: PathBuf,
    /// Ms after `start`, or after `after` first plays.
    pub times: Vec<f64>,
    /// A moment id: the times count from when the game reports it playing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    /// How long (game time) to wait for `after`.
    pub after_ms: u64,
}

/// One frame shot.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Shot {
    pub file: PathBuf,
    /// Ms from the start (or the moment).
    pub t: f64,
    /// What the game reported at this frame (cameras, time scale), when it could.
    #[serde(default)]
    pub numbers: Option<Value>,
}

/// What one page gave.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Got {
    pub ok: bool,
    #[serde(default)]
    pub value: Value,
    #[serde(default)]
    pub error: Option<String>,
    /// Errors the page logged.
    #[serde(default)]
    pub console: Vec<String>,
    /// What the game's Mosim runtime reported on the page (see [`crate::checks::game`]).
    #[serde(default)]
    pub issues: Vec<GameIssue>,
    #[serde(default)]
    pub frames: Vec<Shot>,
    /// What played while the frames were shot (`{ t, kind, id, label?, of? }`, ms).
    #[serde(default)]
    pub played: Vec<Value>,
}

#[derive(Deserialize)]
struct Out {
    pages: Vec<Got>,
}

/// Opens `pages`, `concurrency` at a time, in one headless Chrome (always muted). Fails before
/// starting when Chrome is missing. Blocking.
pub fn run(pages: &[Page], concurrency: usize) -> Result<Vec<Got>> {
    if pages.is_empty() {
        return Ok(Vec::new());
    }
    let chrome = find_chrome().ok_or_else(|| {
        Error::Invalid(
            "Chrome or Chromium is needed for pictures; set MOSIM_CHROME to its path".to_owned(),
        )
    })?;
    for p in pages {
        for dir in [
            p.shot.as_ref().and_then(|s| s.parent()),
            p.frames.as_ref().map(|f| f.dir.as_path()),
        ]
        .into_iter()
        .flatten()
        {
            std::fs::create_dir_all(dir).map_err(|e| mosim_project::Error::io(dir, e))?;
        }
    }
    let concurrency = concurrency.max(1);
    // Pages run `concurrency` at a time; each may take its waits plus loading, and frames.
    let waves = pages.len().div_ceil(concurrency) as u64;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let longest = pages
        .iter()
        .map(|p| {
            let frames = p.frames.as_ref().map_or(0, |f| {
                f.after_ms
                    + f.times.iter().copied().fold(0.0, f64::max) as u64
                    + 2_000 * f.times.len() as u64
            });
            p.timeout_ms + p.ready_ms + p.wait_ms + frames
        })
        .max()
        .unwrap_or(0);
    let deadline_ms = waves * (longest + 40_000) + 30_000;
    let mut list = Vec::with_capacity(pages.len());
    for p in pages {
        let mut v = serde_json::to_value(p).map_err(|e| Error::Invalid(e.to_string()))?;
        if p.dpr <= 0.0 {
            v["dpr"] = 1.into();
        }
        list.push(v);
    }
    let payload = serde_json::to_vec(&serde_json::json!({
        "chrome": chrome,
        "clock": CLOCK,
        "concurrency": concurrency,
        "deadlineMs": deadline_ms,
        "pages": list,
    }))
    .map_err(|e| Error::Invalid(e.to_string()))?;
    let timeout = Duration::from_millis(deadline_ms + 20_000);
    let out = crate::checks::runtime_lint::run_node("capture", SCRIPT, &payload, timeout)
        .map_err(|e| Error::Invalid(format!("pictures failed: {e}")))?;
    let out: Out = serde_json::from_slice(&out)
        .map_err(|e| Error::Invalid(format!("bad capture output: {e}")))?;
    Ok(out.pages)
}

/// Finds Chrome or Chromium (`MOSIM_CHROME` first).
#[must_use]
pub fn find_chrome() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("MOSIM_CHROME")
        && !p.is_empty()
    {
        return Some(PathBuf::from(p));
    }
    for name in [
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "chrome",
        "msedge",
    ] {
        if let Ok(p) = which::which(name) {
            return Some(p);
        }
    }
    [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    ]
    .iter()
    .map(PathBuf::from)
    .find(|p| p.is_file())
}

/// The game's dev server URL (`run.client`, else the first run command with a port or URL).
#[must_use]
pub fn dev_url(project: &Project) -> Option<String> {
    let run = &project.config.run;
    let cmd = run.get("client").or_else(|| run.values().next())?;
    cmd.url
        .clone()
        .or_else(|| cmd.port.map(|p| format!("http://localhost:{p}/")))
}

/// Whether the game's dev server answers.
#[must_use]
pub fn dev_server_up(project: &Project) -> bool {
    dev_url(project).is_some_and(|u| reachable(&u))
}

/// The game's dev server base URL, or what to do when it isn't running.
pub fn game_base(project: &Project) -> Result<String> {
    let base = dev_url(project).ok_or_else(|| {
        Error::Invalid(
            "add run.client with a port to .mosim/project.json to picture the game".to_owned(),
        )
    })?;
    if !reachable(&base) {
        let cmd = project
            .config
            .run
            .get("client")
            .map_or("npm run dev", |c| c.cmd.as_str())
            .to_owned();
        return Err(Error::Invalid(format!(
            "the game's dev server isn't running at {base}; start it (`{cmd}`) and try again"
        )));
    }
    Ok(base)
}

/// `base` with `query` added (`mosim=game&scenario=boss`).
#[must_use]
pub fn game_url(base: &str, query: &str) -> String {
    let sep = if base.contains('?') { '&' } else { '?' };
    format!("{base}{sep}{query}")
}

/// The project's first device (or an iPhone 15 when it lists none).
#[must_use]
pub fn default_device(project: &Project) -> Option<Device> {
    resolve_devices(&project.config.devices)
        .into_iter()
        .next()
        .or_else(|| {
            resolve_devices(&["iphone-15".to_owned()])
                .into_iter()
                .next()
        })
}

/// A device of the project by id, or its first.
pub fn device(project: &Project, id: Option<&str>) -> Result<Device> {
    match id {
        Some(d) => resolve_devices(&project.config.devices)
            .into_iter()
            .chain(resolve_devices(&[d.to_owned()]))
            .find(|x| x.id == d)
            .ok_or_else(|| Error::NotFound(format!("device {d}"))),
        None => default_device(project)
            .ok_or_else(|| Error::Invalid("the project has no devices".to_owned())),
    }
}

fn host_port(url: &str) -> Option<(String, u16)> {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next()?;
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) => (h.to_owned(), p.parse().ok()?),
        None => (
            authority.to_owned(),
            if url.starts_with("https") { 443 } else { 80 },
        ),
    };
    Some((host.trim_matches(['[', ']']).to_owned(), port))
}

fn reachable(url: &str) -> bool {
    let Some((host, port)) = host_port(url) else {
        return false;
    };
    // `localhost` may be `::1` only (Vite's default) or `127.0.0.1` only: try each address.
    (host.as_str(), port)
        .to_socket_addrs()
        .is_ok_and(|mut addrs| {
            addrs.any(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(800)).is_ok())
        })
}

/// Whether `url` is on this machine.
#[must_use]
pub fn is_loopback(url: &str) -> bool {
    host_port(url).is_some_and(|(h, _)| matches!(h.as_str(), "localhost" | "127.0.0.1" | "::1"))
}
