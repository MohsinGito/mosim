//! Fetch (plan doc 21): getting the game's app from a link. A link is resolved to the game on
//! every store ([`resolve`]); each platform's copy is fetched by trying the ways in order (a
//! mirror, anonymous Play, the user's accounts, a phone) until one works, and becomes its own app
//! source. A web page that names no store app but is a game gets its files saved instead
//! ([`web`]). The agent drives it (`mosim ref fetch`); the user is asked only when every free way
//! failed.
//!
//! **Ways are plugins** like `Harness` and app decoders: one file here plus one line in
//! [`all`]. Nothing else knows a tool's flags. Each maps its tool's exit codes and output into a
//! typed [`FetchError`], so the order skips, waits or asks without parsing text.
//!
//! Downloads are untrusted: each fetch writes into its own folder
//! (`.mosim/reference/<link>/in/fetch/<way>/`), is checked (Google's SHA-256 through goopdl, one
//! signer across the APKs), and moves into a new source only when complete. Nothing fetched is
//! executed. Accounts come from [`Accounts`] (the OS keychain, set from the UI) and reach a tool
//! only through its environment, never the agent's.

pub mod appstore;
pub mod health;
pub mod phone;
pub mod play_account;
pub mod resolve;

mod apkpure;
mod play_anon;
mod sign;
mod upload;
mod web;

use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::Duration;

use mosim_engine::{Error, Result};
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::sources::{self, Source, SourceKind, SourceStep, StepStatus};

pub use health::{Health, WayHealth};
pub use resolve::{AppRef, Got, Http, IosApp};

/// Which store's copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Platform {
    Android,
    Ios,
    /// A browser game's files ([`web`]), when the link names no store app.
    Web,
}

impl Platform {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Android => "android",
            Self::Ios => "ios",
            Self::Web => "web",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "android" | "play" | "apk" => Some(Self::Android),
            "ios" | "iphone" | "appstore" | "ipa" => Some(Self::Ios),
            "web" | "browser" | "html5" => Some(Self::Web),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Android => "Android",
            Self::Ios => "iOS",
            Self::Web => "Web",
        }
    }
}

/// An account a way signs in with (Settings › Accounts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, rename = "FetchAccountKind")]
pub enum AccountKind {
    Google,
    Apple,
}

impl AccountKind {
    fn missing(self) -> &'static str {
        match self {
            Self::Google => "Google account not set (Settings › Accounts)",
            Self::Apple => "Apple ID not set (Settings › Accounts)",
        }
    }
}

/// What a way needs from the user before it can run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Need {
    Nothing,
    Account(AccountKind),
    /// A phone with USB debugging and the game installed.
    Device,
    /// The file itself.
    File,
}

impl Need {
    fn label(self) -> &'static str {
        match self {
            Self::Nothing => "nothing",
            Self::Account(AccountKind::Google) => "a Google account",
            Self::Account(AccountKind::Apple) => "an Apple ID",
            Self::Device => "a phone",
            Self::File => "the file",
        }
    }
}

/// A signed-in account, as a way's tool gets it. `secret` is never logged or shown.
#[derive(Clone, PartialEq, Eq)]
pub struct Account {
    pub email: String,
    /// Google: the AAS token. Apple: none (ipatool keeps its own session).
    pub secret: Option<String>,
}

impl fmt::Debug for Account {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Account")
            .field("email", &self.email)
            .field("secret", &self.secret.as_ref().map(|_| "…"))
            .finish()
    }
}

/// Where the user's accounts are (the OS keychain in the app and the CLI; none in tests).
pub trait Accounts: Send + Sync {
    fn get(&self, kind: AccountKind) -> Option<Account>;
}

/// No accounts: only the free ways run.
pub struct NoAccounts;

impl Accounts for NoAccounts {
    fn get(&self, _: AccountKind) -> Option<Account> {
        None
    }
}

static ACCOUNTS: OnceLock<Box<dyn Accounts>> = OnceLock::new();

/// Gives Fetch the user's accounts (the daemon and the CLI, at start). Once per process.
pub fn set_accounts(accounts: Box<dyn Accounts>) {
    let _ = ACCOUNTS.set(accounts);
}

/// Why a way didn't get the app. The order decides from the kind: skip, wait once, or ask.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum FetchError {
    /// This way has no such app (or not that version).
    Missing { why: String },
    /// A paid app: Mosim fetches only what an account could install for free.
    NotFree,
    /// Not offered in the account's or the device's country.
    Region,
    /// Not offered for the way's device.
    Incompatible { why: String },
    /// Throttled; `secs` when the store said how long to wait.
    RateLimited { secs: Option<u32> },
    /// The account must sign in again (a new 2FA code, a revoked token).
    AuthNeeded { why: String },
    /// Its tool isn't installed (a [`crate::tools`] id).
    ToolMissing { tool: String },
    /// The way itself is failing (an API change, a dispenser down): skipped for a while.
    Broken { why: String },
}

impl fmt::Display for FetchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Missing { why } | Self::Incompatible { why } | Self::Broken { why } => {
                f.write_str(why)
            }
            Self::NotFree => f.write_str("a paid app (only free apps are fetched)"),
            Self::Region => f.write_str("not offered in this region"),
            Self::RateLimited { secs: Some(s) } => write!(f, "rate limited (retry in {s} s)"),
            Self::RateLimited { secs: None } => f.write_str("rate limited (try again later)"),
            Self::AuthNeeded { why } => write!(f, "sign in again: {why}"),
            Self::ToolMissing { tool } => write!(f, "needs {tool}"),
        }
    }
}

/// What the caller asked for besides the app.
#[derive(Debug, Clone, Default)]
pub struct FetchOpts {
    /// A version code or name (ways that can fetch old versions only).
    pub version: Option<String>,
}

/// What a way brought into its folder.
#[derive(Debug, Clone)]
pub struct Fetched {
    pub files: Vec<PathBuf>,
    /// The version it got, when the tool says (`10402`, `1.4.2`).
    pub version: Option<String>,
    /// What the files are, in a few words (`base + 3 splits + 1 obb`).
    pub what: String,
}

/// What a way runs with: where tools are, the accounts, HTTP, and `~/.mosim` (health and the
/// tools' own caches). Tests build their own with fakes.
pub struct Ctx<'a> {
    pub locate: &'a (dyn Fn(&str) -> Option<PathBuf> + Sync),
    pub accounts: &'a dyn Accounts,
    pub http: &'a dyn Http,
    pub home: PathBuf,
    /// Most one tool run may take (big games take a while).
    pub timeout: Duration,
}

fn system_locate(id: &str) -> Option<PathBuf> {
    crate::tools::locate(id)
}

impl Ctx<'static> {
    /// The real machine: installed tools, the accounts the app gave ([`set_accounts`]), curl.
    #[must_use]
    pub fn system() -> Self {
        Self {
            locate: &system_locate,
            accounts: ACCOUNTS
                .get()
                .map_or(&NoAccounts as &dyn Accounts, |a| &**a),
            http: &resolve::Curl,
            home: crate::app::python::home(),
            timeout: Duration::from_secs(3600),
        }
    }
}

impl Ctx<'_> {
    /// A tool's path, or why the way can't run.
    pub fn tool(&self, id: &str) -> std::result::Result<PathBuf, FetchError> {
        (self.locate)(id).ok_or_else(|| FetchError::ToolMissing {
            tool: id.to_owned(),
        })
    }

    fn health(&self) -> Health {
        Health::load(&self.home)
    }
}

/// One way in. One file in `fetch/` plus one line in [`all`].
pub trait Fetcher: Send + Sync {
    fn id(&self) -> &'static str;
    /// Shown in `--ways` and on Start.
    fn label(&self) -> &'static str;
    /// The store it gets copies for; `None` for any (an upload).
    fn platform(&self) -> Option<Platform>;
    /// [`crate::tools`] ids it runs.
    fn tools(&self) -> &'static [&'static str];
    fn needs(&self) -> Need;
    /// Whether it can fetch an old version (`--version`).
    fn versions(&self) -> bool {
        false
    }
    /// What the user must do first, when its need isn't met here (`None`: it can run).
    fn ask(&self, cx: &Ctx<'_>) -> Option<String> {
        match self.needs() {
            Need::Nothing | Need::Device => None,
            Need::Account(kind) => cx
                .accounts
                .get(kind)
                .is_none()
                .then(|| kind.missing().to_owned()),
            Need::File => Some("upload the app file on Start".to_owned()),
        }
    }
    /// Gets the app into `out` (an empty folder of its own).
    fn fetch(
        &self,
        cx: &Ctx<'_>,
        app: &AppRef,
        opts: &FetchOpts,
        out: &Path,
    ) -> std::result::Result<Fetched, FetchError>;
    /// A cheap check that the way works today (a details call for a small free app, no
    /// download); says what it saw.
    fn probe(&self, cx: &Ctx<'_>) -> std::result::Result<String, FetchError>;
}

/// Every way, in the order they are tried.
#[must_use]
pub fn all() -> Vec<&'static dyn Fetcher> {
    vec![
        &apkpure::ApkPure,
        &play_anon::PlayAnon,
        &play_account::PlayAccount,
        &appstore::AppStore,
        &phone::Phone,
        &upload::Upload,
    ]
}

#[must_use]
pub fn get(id: &str) -> Option<&'static dyn Fetcher> {
    all().into_iter().find(|w| w.id() == id)
}

/// The ways for a platform, in order.
fn order(platform: Platform) -> Vec<&'static dyn Fetcher> {
    all()
        .into_iter()
        .filter(|w| w.platform().is_none_or(|p| p == platform))
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Running the order

/// What `mosim ref fetch` was asked.
#[derive(Debug, Clone, Default)]
pub struct Request {
    /// One way by id, instead of the order.
    pub via: Option<String>,
    pub platform: Option<Platform>,
    pub version: Option<String>,
    /// Fetch a platform again even when a copy was fetched before.
    pub again: bool,
    /// Decode each new copy right away (a link's decode asked for it).
    pub decode: bool,
}

/// How one try went.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Outcome {
    Ok,
    Failed,
    /// Its need isn't met: what the user would do.
    Ask,
    /// Its tool isn't installed.
    Needs,
    /// Not tried (broken lately, can't do versions, already fetched).
    Skipped,
}

/// One line of a fetch: a way tried for a platform.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Try {
    pub platform: Platform,
    pub way: String,
    pub outcome: Outcome,
    pub detail: String,
    /// The app source it made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<FetchError>,
}

/// What a fetch did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FetchReport {
    /// The link source.
    pub source: String,
    pub app: AppRef,
    pub tries: Vec<Try>,
    /// App sources made by this fetch.
    pub made: Vec<String>,
    /// Tools a way couldn't run without (Start offers to install them).
    pub needs: Vec<String>,
}

impl FetchReport {
    /// The link source's "download app" step: what was got, else what to do.
    #[must_use]
    pub fn step(&self) -> SourceStep {
        let mut parts = Vec::new();
        let mut any_ok = false;
        for platform in [Platform::Android, Platform::Ios, Platform::Web] {
            let lines: Vec<&Try> = self
                .tries
                .iter()
                .filter(|t| t.platform == platform)
                .collect();
            if lines.is_empty() {
                continue;
            }
            let p = platform.as_str();
            if let Some(ok) = lines.iter().find(|t| t.outcome == Outcome::Ok) {
                any_ok = true;
                parts.push(format!("{p}: {} ({})", ok.detail, ok.way));
            } else if let Some(have) = lines
                .iter()
                .find(|t| t.outcome == Outcome::Skipped && t.source.is_some())
            {
                any_ok = true;
                parts.push(format!("{p}: {}", have.detail));
            } else {
                let asks: Vec<String> = lines
                    .iter()
                    .filter_map(|t| match (&t.outcome, &t.error) {
                        (Outcome::Needs, Some(FetchError::ToolMissing { tool })) => {
                            Some(format!("install {tool}"))
                        }
                        (Outcome::Ask, _) => Some(t.detail.clone()),
                        _ => None,
                    })
                    .collect();
                let last = lines
                    .iter()
                    .rev()
                    .find(|t| t.outcome == Outcome::Failed)
                    .map(|t| format!("{} failed: {}", t.way, t.detail));
                let mut text = last.unwrap_or_else(|| "not fetched".to_owned());
                if !asks.is_empty() {
                    text = format!("{text}; or {}", asks.join(", or "));
                }
                parts.push(format!("{p}: {text}"));
            }
        }
        if parts.is_empty() {
            return sources_step(
                StepStatus::Skipped,
                "No Play or App Store app found from this link, and it isn't a web game. Upload the file instead (.apk, .xapk, .ipa), or paste the store link.".to_owned(),
                Vec::new(),
            );
        }
        sources_step(
            if any_ok {
                StepStatus::Ok
            } else {
                StepStatus::Failed
            },
            parts.join(" · "),
            self.needs.clone(),
        )
    }
}

fn sources_step(status: StepStatus, detail: String, needs: Vec<String>) -> SourceStep {
    SourceStep {
        name: "download app".to_owned(),
        status,
        detail: Some(detail),
        needs,
    }
}

/// Resolves a link source (free, no download) and saves what it found. Returns its app.
pub fn resolve_source(project: &Project, id: &str, http: &dyn Http) -> Result<AppRef> {
    let mut source = sources::load(project, id)?;
    if source.kind != SourceKind::Link {
        return Err(Error::Invalid(format!("{id} is not a link")));
    }
    if let Some(app) = &source.app {
        return Ok(app.clone());
    }
    let app = resolve::resolve(&source.origin, http);
    source.app = Some(app.clone());
    sources::save(project, &source)?;
    Ok(app)
}

/// `mosim ref fetch <link|source>`: notes a URL as a link source when it isn't one yet, then
/// fetches every platform it finds and saves the link's record.
pub fn fetch(project: &Project, target: &str, req: &Request, cx: &Ctx<'_>) -> Result<FetchReport> {
    let target = target.trim();
    let id = if target.starts_with("http://") || target.starts_with("https://") {
        sources::add_url(project, target)?.id
    } else {
        target.to_owned()
    };
    let mut source = sources::load(project, &id)?;
    let report = fetch_into(project, &mut source, req, cx)?;
    // The link's own step shows what the fetch did (Start reads it).
    let step = report.step();
    source.steps.retain(|s| s.name != step.name);
    source.steps.push(step);
    sources::save(project, &source)?;
    Ok(report)
}

/// Fetches a link source's app into new app sources; updates `source` (its app, `made`) but
/// doesn't save it.
#[allow(clippy::too_many_lines)]
pub fn fetch_into(
    project: &Project,
    source: &mut Source,
    req: &Request,
    cx: &Ctx<'_>,
) -> Result<FetchReport> {
    if source.kind != SourceKind::Link {
        return Err(Error::Invalid(format!(
            "{} is not a link (fetch takes a store link, a page that names the game, a web game, or a link source)",
            source.id
        )));
    }
    let via = match req.via.as_deref() {
        Some(v) => Some(get(v).ok_or_else(|| {
            Error::Invalid(format!(
                "no way {v} (ways: {})",
                all().iter().map(|w| w.id()).collect::<Vec<_>>().join(", ")
            ))
        })?),
        None => None,
    };
    let mut app = match source.app.clone() {
        Some(app) if app.android.is_some() || app.ios.is_some() => app,
        _ => resolve::resolve(&source.origin, cx.http),
    };
    if let Some(name) = &app.name
        && source.name == sources::host_of(&source.origin)
    {
        source.name = sources::clip(name, 80);
    }
    let mut report = FetchReport {
        source: source.id.clone(),
        app: app.clone(),
        tries: Vec::new(),
        made: Vec::new(),
        needs: Vec::new(),
    };
    let mut platforms = Vec::new();
    if app.android.is_some() {
        platforms.push(Platform::Android);
    }
    if app.ios.is_some() {
        platforms.push(Platform::Ios);
    }
    if let Some(only) = req.platform.or_else(|| via?.platform()) {
        if only != Platform::Web && !platforms.contains(&only) {
            report.tries.push(Try {
                platform: only,
                way: "resolve".to_owned(),
                outcome: Outcome::Failed,
                detail: format!("not found on {}", store_name(only)),
                source: None,
                error: None,
            });
        }
        platforms.retain(|p| *p == only);
    }
    let opts = FetchOpts {
        version: req.version.clone(),
    };
    let mut health = cx.health();
    for platform in platforms {
        if !req.again
            && let Some(got) = app.got.iter().find(|g| g.platform == platform)
            && sources::load(project, &got.source).is_ok()
        {
            report.tries.push(Try {
                platform,
                way: got.way.clone(),
                outcome: Outcome::Skipped,
                detail: format!("have {} (--again fetches it again)", got.source),
                source: Some(got.source.clone()),
                error: None,
            });
            continue;
        }
        let ways = via.map_or_else(|| order(platform), |w| vec![w]);
        for way in ways {
            let t = try_way(
                project,
                source,
                &mut app,
                way,
                platform,
                &opts,
                req,
                cx,
                &mut health,
            );
            if t.outcome == Outcome::Needs
                && let Some(FetchError::ToolMissing { tool }) = &t.error
                && !report.needs.contains(tool)
            {
                report.needs.push(tool.clone());
            }
            let done = t.outcome == Outcome::Ok;
            if let Some(made) = t.source.clone().filter(|_| done) {
                report.made.push(made);
            }
            report.tries.push(t);
            if done {
                break;
            }
        }
    }
    if web::applies(source, &app, req) {
        let t = web::fetch(project, source, &mut app, req, cx, &mut report.needs);
        if let Some(made) = t.source.clone().filter(|_| t.outcome == Outcome::Ok) {
            report.made.push(made);
        }
        report.tries.push(t);
    }
    report.app = app.clone();
    source.app = Some(app);
    for id in &report.made {
        if !source.made.contains(id) {
            source.made.push(id.clone());
        }
    }
    Ok(report)
}

fn store_name(p: Platform) -> &'static str {
    match p {
        Platform::Android => "Google Play",
        Platform::Ios => "the App Store",
        Platform::Web => "the web",
    }
}

/// How long a `Broken` way is skipped.
const BROKEN_FOR_MS: f64 = 60.0 * 60.0 * 1000.0;
/// A rate limit this short is waited out once.
const WAIT_ONCE_SECS: u32 = 60;

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn try_way(
    project: &Project,
    link: &Source,
    app: &mut AppRef,
    way: &dyn Fetcher,
    platform: Platform,
    opts: &FetchOpts,
    req: &Request,
    cx: &Ctx<'_>,
    health: &mut Health,
) -> Try {
    let row = |outcome: Outcome, detail: String, error: Option<FetchError>| Try {
        platform,
        way: way.id().to_owned(),
        outcome,
        detail,
        source: None,
        error,
    };
    if req.via.is_none()
        && let Some((at, why)) = health.broken_since(way.id())
    {
        let mins = ((mosim_engine::sessions::now() - at) / 60_000.0).max(0.0);
        if mins * 60_000.0 < BROKEN_FOR_MS {
            return row(
                Outcome::Skipped,
                format!(
                    "broken {mins:.0} min ago: {why} (--via {} tries it)",
                    way.id()
                ),
                None,
            );
        }
    }
    for tool in way.tools() {
        if let Err(e) = cx.tool(tool) {
            return row(
                Outcome::Needs,
                format!("{tool} is not installed (Start installs it; mosim doctor lists it)"),
                Some(e),
            );
        }
    }
    if let Some(ask) = way.ask(cx) {
        return row(Outcome::Ask, ask, None);
    }
    if opts.version.is_some() && !way.versions() {
        return row(
            Outcome::Skipped,
            "can't fetch an old version".to_owned(),
            None,
        );
    }
    let out = sources::reference_dir(project)
        .join(&link.id)
        .join("in/fetch")
        .join(way.id());
    let fresh = || {
        let _ = std::fs::remove_dir_all(&out);
        std::fs::create_dir_all(&out)
    };
    if let Err(e) = fresh() {
        return row(Outcome::Failed, format!("{}: {e}", out.display()), None);
    }
    let mut result = way.fetch(cx, app, opts, &out);
    if let Err(FetchError::RateLimited { secs: Some(s) }) = &result
        && *s <= WAIT_ONCE_SECS
    {
        std::thread::sleep(Duration::from_secs(u64::from(*s)));
        let _ = fresh();
        result = way.fetch(cx, app, opts, &out);
    }
    let result = result.and_then(|f| checked(f, &out));
    let made = result.and_then(|f| {
        keep(project, app, way, platform, &f, &out)
            .map(|id| (id, f))
            .map_err(|e| FetchError::Broken { why: e.to_string() })
    });
    let _ = std::fs::remove_dir_all(&out);
    // `in/fetch/` and `in/` go too when nothing else is in them (fails, harmlessly, if so).
    if let Some(fetch_dir) = out.parent() {
        let _ = std::fs::remove_dir(fetch_dir);
        let _ = fetch_dir.parent().map(std::fs::remove_dir);
    }
    match made {
        Ok((id, f)) => {
            health.record_ok(way.id());
            if req.decode
                && let Err(e) = sources::scan(project, &id)
            {
                tracing::warn!(source = id, err = %e, "fetch: decode failed");
            }
            app.got.retain(|g| g.platform != platform);
            app.got.push(Got {
                platform,
                source: id.clone(),
                way: way.id().to_owned(),
                version: f.version.clone(),
            });
            let version = f
                .version
                .as_deref()
                .map(|v| format!("v{v}  "))
                .unwrap_or_default();
            let size = f
                .files
                .iter()
                .filter_map(|p| std::fs::metadata(p).ok())
                .map(|m| m.len())
                .sum::<u64>();
            let size = sources::load(project, &id)
                .ok()
                .and_then(|s| s.bytes)
                .unwrap_or(size);
            Try {
                source: Some(id.clone()),
                ..row(
                    Outcome::Ok,
                    format!(
                        "{version}{}  {}  → source {id}",
                        f.what,
                        sources::human_bytes(size)
                    ),
                    None,
                )
            }
        }
        Err(e) => {
            let e = redact(e, cx.accounts);
            health.record(way.id(), &e);
            let outcome = match &e {
                FetchError::ToolMissing { .. } => Outcome::Needs,
                FetchError::AuthNeeded { .. } => Outcome::Ask,
                _ => Outcome::Failed,
            };
            row(outcome, e.to_string(), Some(e))
        }
    }
}

/// A way's files are all inside its folder, not empty, and one signer made every APK.
fn checked(f: Fetched, out: &Path) -> std::result::Result<Fetched, FetchError> {
    if f.files.is_empty() {
        return Err(FetchError::Missing {
            why: "no file came back".to_owned(),
        });
    }
    for file in &f.files {
        let inside = file
            .canonicalize()
            .ok()
            .zip(out.canonicalize().ok())
            .is_some_and(|(p, o)| p.starts_with(o));
        let size = std::fs::metadata(file).map_or(0, |m| m.len());
        if !inside || size == 0 {
            return Err(FetchError::Broken {
                why: format!("bad file {}", file.display()),
            });
        }
    }
    sign::same_signer(&f.files, out)?;
    Ok(f)
}

/// Moves a fetch into a new app source: one file as it is, several (base, splits, OBBs) zipped
/// as one `.xapk` so unpack reads them together.
fn keep(
    project: &Project,
    app: &AppRef,
    way: &dyn Fetcher,
    platform: Platform,
    f: &Fetched,
    out: &Path,
) -> Result<String> {
    let id_part = match platform {
        Platform::Android => app.android.clone().unwrap_or_default(),
        Platform::Ios => app
            .ios
            .as_ref()
            .map(|i| i.bundle_id.clone().unwrap_or_else(|| i.track_id.clone()))
            .unwrap_or_default(),
        // No way fetches the web; [`web`] keeps its own folder.
        Platform::Web => String::new(),
    };
    let file = if let [one] = f.files.as_slice() {
        one.clone()
    } else {
        let parts = out.join(".parts");
        std::fs::create_dir_all(&parts).map_err(|e| Error::Invalid(e.to_string()))?;
        for file in &f.files {
            let name = file.file_name().unwrap_or_default();
            std::fs::rename(file, parts.join(name)).map_err(|e| Error::Invalid(e.to_string()))?;
        }
        let name = if id_part.is_empty() { "app" } else { &id_part };
        let dest = out.join(format!("{name}.xapk"));
        sources::zip_dir(&parts, &dest).map_err(Error::Invalid)?;
        let _ = std::fs::remove_dir_all(&parts);
        dest
    };
    let game = app.name.clone().unwrap_or_else(|| {
        if id_part.is_empty() {
            "app".to_owned()
        } else {
            id_part.clone()
        }
    });
    let base = format!("{} {}", short_name(&game), platform.as_str());
    let name = format!("{game} ({})", platform.label());
    let origin = format!("fetch:{}:{id_part}", way.id());
    let source = sources::add_fetched(project, &file, &base, &name, &origin)?;
    Ok(source.id)
}

/// A game's name for an id: the part before a subtitle (`Clash of Critters: Arena` → the first).
fn short_name(name: &str) -> String {
    let head = name
        .split([':', '|', '–', '—'])
        .next()
        .unwrap_or(name)
        .split(" - ")
        .next()
        .unwrap_or(name)
        .trim();
    let head: String = head.chars().take(32).collect();
    if head.is_empty() {
        name.to_owned()
    } else {
        head
    }
}

/// Account secrets never reach a step's text, logs or `source.json`.
fn redact(e: FetchError, accounts: &dyn Accounts) -> FetchError {
    let secrets: Vec<String> = [AccountKind::Google, AccountKind::Apple]
        .into_iter()
        .filter_map(|k| accounts.get(k)?.secret)
        .filter(|s| s.len() >= 8)
        .collect();
    let clean = |s: String| {
        secrets
            .iter()
            .fold(s, |s, secret| s.replace(secret.as_str(), "…"))
    };
    match e {
        FetchError::Missing { why } => FetchError::Missing { why: clean(why) },
        FetchError::Incompatible { why } => FetchError::Incompatible { why: clean(why) },
        FetchError::AuthNeeded { why } => FetchError::AuthNeeded { why: clean(why) },
        FetchError::Broken { why } => FetchError::Broken { why: clean(why) },
        other => other,
    }
}

// ---------------------------------------------------------------------------------------------
// Ways and their health

/// A tool a way runs, and whether it is here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WayTool {
    pub id: String,
    pub installed: bool,
}

/// One way as `--ways` and Settings › Tools show it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WayInfo {
    pub id: String,
    pub label: String,
    /// `None`: any platform.
    #[ts(optional)]
    pub platform: Option<Platform>,
    pub tools: Vec<WayTool>,
    /// What it needs from the user (`nothing`, `a Google account`…).
    pub need: String,
    /// What the user must do first (`None`: nothing).
    #[ts(optional)]
    pub ask: Option<String>,
    pub versions: bool,
    pub health: WayHealth,
    /// What the last check saw.
    #[ts(optional)]
    pub checked: Option<String>,
}

/// Every way: its tools, its need and its health here.
#[must_use]
pub fn ways(cx: &Ctx<'_>) -> Vec<WayInfo> {
    let health = cx.health();
    all()
        .into_iter()
        .map(|w| WayInfo {
            id: w.id().to_owned(),
            label: w.label().to_owned(),
            platform: w.platform(),
            tools: w
                .tools()
                .iter()
                .map(|t| WayTool {
                    id: (*t).to_owned(),
                    installed: (cx.locate)(t).is_some(),
                })
                .collect(),
            need: w.needs().label().to_owned(),
            ask: w.ask(cx),
            versions: w.versions(),
            health: health.get(w.id()),
            checked: None,
        })
        .collect()
}

/// `mosim ref fetch --check`: runs each way's cheap probe (where its tools are here and its need
/// is met) and records the result in the health file.
#[must_use]
pub fn check(cx: &Ctx<'_>) -> Vec<WayInfo> {
    let mut health = cx.health();
    let mut out = ways(cx);
    for info in &mut out {
        let Some(way) = get(&info.id) else { continue };
        if info.tools.iter().any(|t| !t.installed) || info.ask.is_some() {
            continue;
        }
        match way.probe(cx) {
            Ok(saw) => {
                health.record_ok(way.id());
                info.checked = Some(saw);
            }
            Err(e) => {
                let e = redact(e, cx.accounts);
                health.record(way.id(), &e);
                info.checked = Some(e.to_string());
            }
        }
        info.health = health.get(way.id());
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Helpers the ways share

/// Files in `dir` (not hidden) with one of `exts`, sorted.
fn files_with(dir: &Path, exts: &[&str]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|d| {
            d.flatten()
                .map(|e| e.path())
                .filter(|p| p.is_file())
                .filter(|p| {
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    !name.starts_with('.')
                        && p.extension()
                            .and_then(|e| e.to_str())
                            .is_some_and(|e| exts.contains(&e.to_ascii_lowercase().as_str()))
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

/// `base + 3 splits + 1 obb` for a set of Android files.
fn describe_android(files: &[PathBuf]) -> String {
    let ext = |p: &PathBuf| {
        p.extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    let apks = files.iter().filter(|p| ext(p) == "apk").count();
    let obbs = files.iter().filter(|p| ext(p) == "obb").count();
    let bundles = files
        .iter()
        .filter(|p| matches!(ext(p).as_str(), "xapk" | "apks"))
        .count();
    let mut parts = Vec::new();
    if bundles > 0 {
        parts.push(sources::plural(bundles, "bundle"));
    }
    if apks > 0 {
        parts.push("base".to_owned());
    }
    if apks > 1 {
        parts.push(sources::plural(apks - 1, "split"));
    }
    if obbs > 0 {
        parts.push(format!("{obbs} obb"));
    }
    if parts.is_empty() {
        sources::plural(files.len(), "file")
    } else {
        parts.join(" + ")
    }
}

/// Runs a way's tool: the timeout is the context's, its environment is the caller's.
fn run(cmd: &mut Command, cx: &Ctx<'_>) -> std::result::Result<crate::app::Ran, FetchError> {
    crate::app::run_capture(cmd, cx.timeout, None).map_err(|why| FetchError::Broken { why })
}

/// A tool's failure text sorted into a kind (for tools without typed exit codes).
fn classify(text: &str) -> FetchError {
    let l = text.to_ascii_lowercase();
    let why = sources::clip(text, 200);
    if l.contains("rate limit") || l.contains("429") || l.contains("too many requests") {
        FetchError::RateLimited { secs: None }
    } else if l.contains("not available in your country") || l.contains("region") {
        FetchError::Region
    } else if l.contains("paid") || l.contains("purchase required") {
        FetchError::NotFree
    } else if l.contains("not compatible") || l.contains("incompatible") {
        FetchError::Incompatible { why }
    } else if l.contains("not found") || l.contains("404") || l.contains("no such app") {
        FetchError::Missing { why }
    } else {
        FetchError::Broken { why }
    }
}

#[cfg(all(test, unix))]
mod tests;
