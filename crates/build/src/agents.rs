//! Agents in Build (doc 16): the four jobs a target offers, as the task text of a `build`
//! section session, and the notes each one leaves. **Set up target** fills the
//! target file; **Fix build** gets the first error, the step, the target and the toolchain, and
//! Mosim rebuilds after it (the daemon runs that build); **Optimize** gets the size report and
//! budget; **Store listing** writes `.mosim/build/store/<target>/<locale>.json`.
//!
//! Agents prepare; the user ships: a session that changes `signing` or the build number has it
//! put back ([`guard`], [`restore`]).

use std::fmt::Write as _;
use std::path::PathBuf;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::capabilities::CodeFacts;
use crate::run::{self, BuildRecord, BuildStatus};
use crate::target::{self, Profile, Target};
use crate::{Error, Result, format_bytes};

/// A Build agent job (the `build` section's jobs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum AgentJob {
    Setup,
    Fix,
    Optimize,
    Listing,
    /// Writes (or updates) the target's publish pipeline.
    Pipeline,
    /// Writes the CI workflow from the targets.
    Ci,
}

impl AgentJob {
    pub const ALL: [Self; 6] = [
        Self::Setup,
        Self::Fix,
        Self::Optimize,
        Self::Listing,
        Self::Pipeline,
        Self::Ci,
    ];

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Setup => "setup",
            Self::Fix => "fix",
            Self::Optimize => "optimize",
            Self::Listing => "listing",
            Self::Pipeline => "pipeline",
            Self::Ci => "ci",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|j| j.as_str() == s)
    }

    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Setup => "Set up target",
            Self::Fix => "Fix build",
            Self::Optimize => "Optimize",
            Self::Listing => "Store listing",
            Self::Pipeline => "Publish pipeline",
            Self::Ci => "CI workflow",
        }
    }
}

/// What a session for a job starts with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentTask {
    pub job: AgentJob,
    pub target: String,
    /// The profile a fix rebuilds.
    pub profile: Option<Profile>,
    pub title: String,
    /// The session's item: `build:<job>:<target>[:<profile>]`.
    pub item: String,
    /// The brief's task block.
    pub task: String,
}

/// `build:fix:android-play:release`.
#[must_use]
pub fn item(job: AgentJob, target: &str, profile: Option<Profile>) -> String {
    match profile {
        Some(p) => format!("build:{}:{target}:{}", job.as_str(), p.as_str()),
        None => format!("build:{}:{target}", job.as_str()),
    }
}

/// The job, target and profile of a session item.
#[must_use]
pub fn parse_item(item: &str) -> Option<(AgentJob, String, Option<Profile>)> {
    let mut parts = item.strip_prefix("build:")?.split(':');
    let job = AgentJob::parse(parts.next()?)?;
    let target = parts.next()?.to_owned();
    let profile = parts.next().and_then(Profile::parse);
    Some((job, target, profile))
}

/// The task for `job` on `target_id`. A fix is about `build` (default: the target's last
/// failed build).
pub fn task(
    project: &Project,
    job: AgentJob,
    target_id: &str,
    build: Option<&str>,
    facts: &CodeFacts,
) -> Result<AgentTask> {
    let target = target::load(project, target_id)?;
    let (text, profile) = match job {
        AgentJob::Setup => (setup_task(project, &target, facts), None),
        AgentJob::Fix => {
            let record = failed_build(project, target_id, build)?;
            let profile = record.profile;
            (fix_task(project, &target, &record), Some(profile))
        }
        AgentJob::Optimize => (optimize_task(project, &target, build)?, None),
        AgentJob::Listing => (listing_task(project, &target)?, None),
        AgentJob::Pipeline => (pipeline_task(project, &target), None),
        AgentJob::Ci => (ci_task(project), None),
    };
    Ok(AgentTask {
        job,
        target: target_id.to_owned(),
        profile,
        title: format!("Build · {} · {target_id}", job.label()),
        item: item(job, target_id, profile),
        task: text,
    })
}

fn failed_build(project: &Project, target: &str, build: Option<&str>) -> Result<BuildRecord> {
    if build.is_some() {
        let record = run::get(project, target, build)?;
        if record.status != BuildStatus::Failed {
            return Err(Error::Invalid(format!(
                "build {} didn't fail: nothing to fix",
                record.id
            )));
        }
        return Ok(record);
    }
    run::list(project, target, 20)
        .into_iter()
        .find(|r| r.status == BuildStatus::Failed)
        .ok_or_else(|| Error::Invalid(format!("{target} has no failed build to fix")))
}

fn rel_target(target: &str) -> String {
    format!(".mosim/build/targets/{target}.target.json")
}

/// The target file as the agent should see it (the build number left out: it's Mosim's).
fn target_json(target: &Target) -> String {
    let mut value = serde_json::to_value(target).unwrap_or_default();
    if let Some(identity) = value.get_mut("identity").and_then(Value::as_object_mut) {
        identity.remove("build");
    }
    serde_json::to_string_pretty(&value).unwrap_or_default()
}

const RULES: &str = "Rules: never change `signing` or `identity.build` (Mosim puts them back), never read \
keystores or keychain secrets, never publish or upload. Add every field you fill to `agentFilled` \
(dotted paths, e.g. `identity.orientation`), so the user sees what you chose.";

fn setup_task(project: &Project, target: &Target, facts: &CodeFacts) -> String {
    let platform = crate::platform::info(target.platform);
    let mut out = format!(
        "Set up build target `{}` ({}{}). Its file `{}` has Mosim's defaults:\n```json\n{}\n```\n",
        target.id,
        platform.label,
        target
            .store
            .as_deref()
            .map(|s| format!(" · {}", crate::rules::store_label(s)))
            .unwrap_or_default(),
        rel_target(&target.id),
        target_json(target)
    );
    out.push_str(
        "\nFill it in from Docs and Direction: `identity.name` (what players call the game), \
`identity.appId` (reverse domain; keep it once builds exist), `identity.orientation` (from the \
design size and the responsive card), and the platform's settings below. Keep values that are \
already right.\n",
    );
    if crate::capabilities::applies(target) {
        if facts.capabilities.is_empty() {
            out.push_str("\nThe code uses no device features that need declaring.\n");
        } else {
            out.push_str("\nDevice features the code uses (from the index):\n");
            let mut seen = Vec::new();
            for u in &facts.capabilities {
                if seen.contains(&u.cap) {
                    continue;
                }
                seen.push(u.cap.clone());
                let _ = writeln!(
                    out,
                    "- {} at {}:{}{}",
                    u.cap,
                    u.path,
                    u.line,
                    u.snippet
                        .as_deref()
                        .map(|s| format!(" `{}`", clip(s, 80)))
                        .unwrap_or_default()
                );
            }
        }
        out.push_str(if target.platform == crate::PlatformId::Ios {
            "Declare each one that needs it as `settings.usage.<feature>` (camera, microphone, \
location, tracking): one plain sentence the player reads when iOS asks, saying why the game \
needs it. Remove usage strings nothing uses.\n"
        } else {
            "Declare exactly these in `settings.permissions` (INTERNET is always there): VIBRATE, \
CAMERA, RECORD_AUDIO, ACCESS_FINE_LOCATION, POST_NOTIFICATIONS, WAKE_LOCK as used. Remove \
permissions nothing uses: stores flag them.\n"
        });
    }
    let rows: Vec<String> = crate::doctor::doctor(project, target, facts)
        .into_iter()
        .filter(|r| r.status != crate::doctor::ReadyStatus::Ok)
        .filter(|r| !matches!(r.id.as_str(), "signing" | "secrets"))
        .map(|r| format!("- {}: {}", r.label, r.detail))
        .collect();
    if !rows.is_empty() {
        out.push_str("\nWhat Setup shows now (fix what the target file can):\n");
        out.push_str(&rows.join("\n"));
        out.push('\n');
    }
    match target.store.as_deref() {
        Some("google-play") => out.push_str(
            "\nGoogle Play: answer Data safety in `settings.dataSafety` from what the code does \
(`collects`, `shares`: lists of data types; `encryptedInTransit`; `deletionUrl`). A privacy policy \
URL goes in `settings.privacyPolicy` only if Docs give one: never invent a URL, ask instead.\n",
        ),
        Some("app-store") => out.push_str(
            "\nApp Store: answer export compliance in `settings.usesEncryption` (false unless the \
game encrypts data itself; HTTPS doesn't count).\n",
        ),
        _ => {}
    }
    if target.identity.icon.is_none() {
        out.push_str(
            "\nThere is no icon. Request one from Art (load the `mosim-art` skill): one 1024 px \
square app icon from the Look card, then `mosim art start <id>`; set `identity.icon` to \
`icons/icon.png` once it is packed into `.mosim/build/icons/`.\n",
        );
    }
    out.push('\n');
    out.push_str(RULES);
    out
}

/// The first error's lines in the log, with some context.
fn excerpt(log: &[String], error: Option<&str>) -> Vec<String> {
    let first = error.and_then(|e| e.lines().next()).map(str::trim);
    let at = first
        .filter(|f| !f.is_empty())
        .and_then(|f| log.iter().position(|l| l.contains(f)));
    let (start, end) = match at {
        Some(i) => (i.saturating_sub(20), (i + 12).min(log.len())),
        None => (log.len().saturating_sub(30), log.len()),
    };
    log[start..end].iter().map(|l| clip(l, 200)).collect()
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_owned();
    }
    let mut out: String = s.chars().take(max - 1).collect();
    out.push('…');
    out
}

fn git(project: &Project, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(project.root())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .filter(|s| !s.is_empty())
}

fn fix_task(project: &Project, target: &Target, record: &BuildRecord) -> String {
    let platform = crate::platform::get(target.platform);
    let log = run::log(project, &target.id, Some(&record.id)).unwrap_or_default();
    let step = record.step.as_deref().unwrap_or("?");
    let mut out = format!(
        "Fix the failed {} build of target `{}` ({}). Build {} failed in step \"{step}\".\n\nFirst error:\n```\n{}\n```\n",
        record.profile.as_str(),
        target.id,
        crate::platform::info(target.platform).label,
        record.id,
        clip(record.error.as_deref().unwrap_or("(none recorded)"), 1500)
    );
    if step != "checks" {
        let lines = excerpt(&log, record.error.as_deref());
        if !lines.is_empty() {
            let _ = write!(
                out,
                "\nThe log around it (`mosim build log {} --build {}` has all of it):\n```\n{}\n```\n",
                target.id,
                record.id,
                lines.join("\n")
            );
        }
    }
    let _ = write!(
        out,
        "\nTarget file `{}`:\n```json\n{}\n```\n",
        rel_target(&target.id),
        target_json(target)
    );
    if let Some(p) = platform {
        let tools: Vec<String> = p
            .tools(Some(target))
            .iter()
            .filter(|t| !t.optional || t.ok())
            .map(|t| {
                format!(
                    "{} {}",
                    t.label,
                    t.version
                        .as_deref()
                        .unwrap_or(if t.ok() { "found" } else { "missing" })
                )
            })
            .collect();
        if !tools.is_empty() {
            let _ = writeln!(out, "\nToolchain: {}.", tools.join(" · "));
        }
    }
    let wrapper = crate::platform::capacitor::dir(project, &target.id);
    if wrapper.is_dir() {
        let _ = writeln!(
            out,
            "\nThe native wrapper project is `{}/` (Capacitor). Before every build Mosim writes the \
id, version, build number, SDK levels, permissions, orientation and name into it from the target \
file; anything else you change there stays.",
            project.relative(&wrapper).unwrap_or_default()
        );
    }
    let mut changes = Vec::new();
    if let Some(log) = git(project, &["log", "-5", "--format=%h %ar %s"]) {
        changes.push(format!("Last commits:\n{log}"));
    }
    if let Some(status) = git(project, &["status", "--short"]) {
        let lines: Vec<&str> = status.lines().take(15).collect();
        changes.push(format!("Uncommitted:\n{}", lines.join("\n")));
    }
    if !changes.is_empty() {
        let _ = write!(out, "\nRecent changes:\n```\n{}\n```\n", changes.join("\n"));
    }
    let _ = write!(
        out,
        "\nFind the cause and make the smallest change that fixes it: the game's code or config, \
the target file, or the wrapper project. Don't rebuild to check: end with `STATUS: done` and Mosim \
rebuilds the {} build and tells you if it still fails.\n\n{RULES}",
        record.profile.as_str()
    );
    out
}

fn optimize_task(project: &Project, target: &Target, build: Option<&str>) -> Result<String> {
    let record = match build {
        Some(_) => run::get(project, &target.id, build)?,
        None => run::list(project, &target.id, 20)
            .into_iter()
            .find(|r| r.download.is_some() && r.profile.optimized())
            .ok_or_else(|| {
                Error::Invalid(format!(
                    "{} has no release build to measure yet: build it first",
                    target.id
                ))
            })
            .and_then(|r| run::get(project, &target.id, Some(&r.id)))?,
    };
    let report = record
        .report
        .as_ref()
        .ok_or_else(|| Error::Invalid(format!("build {} has no size report", record.id)))?;
    let mut out = format!(
        "Make target `{}` smaller and faster to load. Its last {} build ({}) downloads {} and \
installs {}",
        target.id,
        record.profile.as_str(),
        record.id,
        format_bytes(report.download),
        format_bytes(report.install)
    );
    let b = target.budget;
    match (b.download_mb, b.install_mb) {
        (None, None) => out.push_str(" (no budget set).\n"),
        (d, i) => {
            let _ = writeln!(
                out,
                " (budget: download {}, install {}).",
                d.map_or_else(|| "none".into(), |v| format!("{v} MB")),
                i.map_or_else(|| "none".into(), |v| format!("{v} MB"))
            );
        }
    }
    out.push_str("\nBy group (bytes, download):\n");
    for g in &report.groups {
        let _ = writeln!(
            out,
            "- {:?}: {} files, {}, {}",
            g.group,
            g.files,
            format_bytes(g.bytes),
            format_bytes(g.download)
        );
    }
    out.push_str("\nBiggest files:\n");
    for f in report.top.iter().take(20) {
        let _ = writeln!(
            out,
            "- {} ({:?}) {}",
            f.path,
            f.group,
            format_bytes(f.download)
        );
    }
    if !report.checks.is_empty() {
        out.push_str("\nChecks:\n");
        for c in report.checks.iter().take(10) {
            let _ = writeln!(out, "- {:?}: {}", c.level, c.message);
        }
    }
    let _ = write!(
        out,
        "\nTarget file `{}`:\n```json\n{}\n```\n\nChange the target file's settings and profiles \
where that saves the most (format, source maps, quality). For assets, change nothing yourself: \
list the asset jobs in your last message, one per line as `asset: <files> → <what> (saves ~N MB)`, \
e.g. `asset: assets/music/*.wav → Opus 96 kbps (saves ~38 MB)`. Say what each change saves, from \
the numbers above. The next build's report shows the real saving.\n\n{RULES}",
        rel_target(&target.id),
        target_json(target)
    );
    Ok(out)
}

fn listing_task(project: &Project, target: &Target) -> Result<String> {
    let store = target.store.as_deref().ok_or_else(|| {
        Error::Invalid(format!(
            "{} has no store: pick one in Settings first",
            target.id
        ))
    })?;
    let dir = crate::listing::dir(project, &target.id);
    let rel = project.relative(&dir).unwrap_or_default();
    let mut out = format!(
        "Write the {} listing for `{}` ({}): one file per language in `{rel}/<locale>.json` \
(`en-US.json` first). Fields and their limits in characters:\n",
        crate::rules::store_label(store),
        target.identity.name,
        target.id
    );
    for f in crate::listing::fields(store) {
        let _ = writeln!(
            out,
            "- `{}` {}{}{}",
            f.key,
            f.label,
            f.max.map(|m| format!(", ≤ {m}")).unwrap_or_default(),
            if f.required { ", required" } else { "" }
        );
    }
    let existing: Vec<String> = crate::listing::list(project, &target.id)
        .into_iter()
        .map(|(locale, _, _)| locale)
        .collect();
    if existing.is_empty() {
        out.push_str("\nThere is no listing yet.\n");
    } else {
        let _ = writeln!(
            out,
            "\nExisting: {} (improve them; keep their locales).",
            existing.join(", ")
        );
    }
    out.push_str(
        "\nWrite from the pitch, Docs and Direction: what the player does, why it's fun, in the \
game's voice; no claims the game can't back, no other games' names, no prices. `whatsNew` comes \
from the current release's done features and tasks (`.mosim/releases/`). Add a \
`screenshots` list of image paths picked from Studio (`.mosim/studio/`) when there are good ones. \
Count characters: the limits are hard, and Mosim checks them.\n\n",
    );
    out.push_str(RULES);
    Ok(out)
}

/// Crash, analytics and backend SDKs the game's `package.json` names.
fn sdks(project: &Project) -> Vec<String> {
    let known = [
        ("@sentry/", "Sentry"),
        ("firebase", "Firebase"),
        ("@capacitor-firebase/", "Firebase (Capacitor)"),
        ("crashlytics", "Crashlytics"),
        ("gameanalytics", "GameAnalytics"),
        ("posthog", "PostHog"),
        ("amplitude", "Amplitude"),
        ("mixpanel", "Mixpanel"),
        ("@supabase/", "Supabase"),
        ("playfab", "PlayFab"),
        ("colyseus", "Colyseus"),
        ("@capacitor-community/admob", "AdMob"),
        (
            "cordova-plugin-purchase",
            "In-app purchases (cordova-plugin-purchase)",
        ),
        ("@revenuecat/", "RevenueCat"),
    ];
    let pkg: Value = std::fs::read_to_string(project.root().join("package.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let mut out = Vec::new();
    for deps in ["dependencies", "devDependencies"] {
        for name in pkg[deps].as_object().into_iter().flat_map(|o| o.keys()) {
            if let Some((_, label)) = known.iter().find(|(k, _)| name.contains(k))
                && !out.iter().any(|o: &String| o == label)
            {
                out.push((*label).to_owned());
            }
        }
    }
    out
}

/// Folders that look like the game's server.
fn server_code(project: &Project) -> Vec<String> {
    [
        "server",
        "backend",
        "api",
        "functions",
        "supabase",
        "firebase.json",
        "netlify",
        "worker",
    ]
    .iter()
    .filter(|d| project.root().join(d).exists())
    .map(|d| (*d).to_owned())
    .collect()
}

#[allow(clippy::too_many_lines)]
fn pipeline_task(project: &Project, target: &Target) -> String {
    let rel = project
        .relative(&crate::publish::path(project, &target.id))
        .unwrap_or_default();
    let mut out = format!(
        "Write the publish pipeline for target `{}` ({}{}) in `{rel}`: what pressing Publish does for \
this game. Load the `mosim-build` skill first (Publish section).\n",
        target.id,
        crate::platform::info(target.platform).label,
        target
            .store
            .as_deref()
            .map(|s| format!(" · {}", crate::rules::store_label(s)))
            .unwrap_or_default()
    );
    match crate::publish::load(project, &target.id) {
        Ok(Some(p)) => {
            let _ = write!(
                out,
                "\nThe pipeline now (update it; keep what still fits):\n```json\n{}\n```\n",
                serde_json::to_string_pretty(&p).unwrap_or_default()
            );
            let problems: Vec<String> = crate::publish::check(project, &p)
                .into_iter()
                .map(|c| format!("- {}", c.message))
                .collect();
            if !problems.is_empty() {
                let _ = write!(out, "\nWhat its checks say:\n{}\n", problems.join("\n"));
            }
        }
        _ => {
            let _ = write!(
                out,
                "\nThere is none yet. The smallest one that ships:\n```json\n{}\n```\n",
                serde_json::to_string_pretty(&crate::publish::starter(target)).unwrap_or_default()
            );
        }
    }
    out.push_str("\nThe game:\n");
    let targets: Vec<String> = crate::target::list(project)
        .iter()
        .map(|t| {
            format!(
                "{} ({}{})",
                t.id,
                t.platform.as_str(),
                t.store
                    .as_deref()
                    .map(|s| format!(", {s}"))
                    .unwrap_or_default()
            )
        })
        .collect();
    let _ = writeln!(out, "- Targets: {}", targets.join(", "));
    let connected: Vec<String> = crate::publish::accounts::connected().into_keys().collect();
    let _ = writeln!(
        out,
        "- Accounts connected: {}",
        if connected.is_empty() {
            "none yet (steps still go in; Publish asks the user to connect)".to_owned()
        } else {
            connected.join(", ")
        }
    );
    let products = crate::publish::steps::services::catalog_products(project);
    let _ = writeln!(
        out,
        "- Catalog: {products} product(s) in .mosim/content/catalog/monetization.json"
    );
    let server = server_code(project);
    let _ = writeln!(
        out,
        "- Server code: {}",
        if server.is_empty() {
            "none found".to_owned()
        } else {
            server.join(", ")
        }
    );
    let sdk = sdks(project);
    let _ = writeln!(
        out,
        "- SDKs in package.json: {}",
        if sdk.is_empty() {
            "no crash, analytics or backend SDKs".to_owned()
        } else {
            sdk.join(", ")
        }
    );
    let adapters: Vec<String> = std::fs::read_dir(project.meta_dir().join("adapters"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let text = std::fs::read_to_string(e.path()).ok()?;
            let exports = mosim_engine::run::adapter::exports(&text);
            Some(format!("{name} ({})", exports.join(", ")))
        })
        .collect();
    let _ = writeln!(
        out,
        "- Adapters in .mosim/adapters/: {}",
        if adapters.is_empty() {
            "none".to_owned()
        } else {
            adapters.join("; ")
        }
    );
    out.push_str("\nSteps Mosim knows (`use`, then its arguments):\n");
    for s in crate::publish::steps::infos() {
        let _ = writeln!(out, "- `{}` ({}): {}", s.id, s.args, s.summary);
    }
    out.push_str(
        "\nStart from the smallest pipeline that ships and add a step only when the game has the \
thing: no `catalog.sync` without products, no `remote-config.set` without a remote config, no \
`symbols.upload` without a crash SDK. Anything game-specific (a server's minimum version, a \
leaderboard reset) is a `game.fn`: export it from `.mosim/adapters/publish.ts`, take one object \
(`dryRun`, `release` with version, build, track…, and the step's `args`), and when `dryRun` is \
true change nothing and return what you would do as `{ message }`. Never write a step that can't \
dry-run. Put `ask` fields for what the user picks each time (track, rollout with `when`, notes \
defaulting to `{release.notes}`), `confirm: true` on the risky step, and `show` for the confirm \
screen. `mosim publish check` lists problems; `mosim publish plan` shows the plan. Never run \
`mosim publish apply`.\n\n",
    );
    out.push_str(RULES);
    out
}

fn ci_task(project: &Project) -> String {
    let mut out = format!(
        "Write the CI workflow `{}` that builds every target headless in the user's own runners \
(GitHub Actions). Mosim's starting point, from the targets:\n```yaml\n{}```\n",
        crate::ci::PATH,
        crate::ci::workflow(project)
    );
    out.push_str(
        "\nAdapt it to the game: the package manager and Node version it uses, caches (npm, Gradle), \
and the secrets each Publish job needs (repository secrets \
named `MOSIM_SECRET_ACCOUNT_<KIND>`, each the account's fields as JSON). Never write a secret's \
value into the file. iOS and macOS jobs run on macOS runners. Keep `mosim build run <target>` for \
every target and `mosim publish apply <target> --yes --by ci` for publishing.\n\n",
    );
    out.push_str(RULES);
    out
}

// ---------------------------------------------------------------------------------------------
// Signing guard

/// What an agent may not change, as it was when its session started.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Guard {
    pub signing: serde_json::Map<String, Value>,
    pub build: u32,
}

fn guard_path(project: &Project, target: &str) -> PathBuf {
    project
        .local_dir()
        .join("build/agents")
        .join(format!("{target}.json"))
}

/// Remembers the target's signing and build number before an agent session starts.
pub fn guard(project: &Project, target_id: &str) -> Result<()> {
    let target = target::load(project, target_id)?;
    let guard = Guard {
        signing: target.signing,
        build: target.identity.build,
    };
    fsutil::write_json(&guard_path(project, target_id), &guard)?;
    Ok(())
}

/// Puts back what an agent changed that is the user's (signing, the build number). True when it
/// had to.
pub fn restore(project: &Project, target_id: &str) -> bool {
    let Ok(guard) = fsutil::read_json::<Guard>(&guard_path(project, target_id)) else {
        return false;
    };
    let Ok(mut target) = target::load(project, target_id) else {
        return false;
    };
    if target.signing == guard.signing && target.identity.build == guard.build {
        return false;
    }
    target.signing = guard.signing;
    target.identity.build = guard.build;
    if let Err(err) = target::write(project, &target) {
        tracing::warn!(%err, target = target_id, "could not restore signing");
    }
    true
}

/// What a setup or CI session left that is worth a note: a target file that cannot be read, code
/// that uses a capability the target does not declare, a workflow that is not YAML. It also puts
/// back signing and the build number (the user's). A fix is checked by rebuilding, in the daemon.
#[must_use]
pub fn problems(
    project: &Project,
    job: AgentJob,
    target_id: &str,
    facts: &CodeFacts,
) -> Vec<String> {
    restore(project, target_id);
    let mut out = Vec::new();
    let target = match target::load(project, target_id) {
        Ok(t) => t,
        Err(err) => {
            out.push(format!("{}: {err}", rel_target(target_id)));
            return out;
        }
    };
    match job {
        AgentJob::Setup => {
            for c in crate::checks::identity(&target) {
                out.push(format!("{}: {}", rel_target(target_id), c.message));
            }
            for m in crate::capabilities::review(&target, facts).missing {
                out.push(format!(
                    "{}: the code uses {} ({}) and the target doesn't declare {}",
                    rel_target(target_id),
                    m.cap,
                    m.at,
                    m.name
                ));
            }
        }
        AgentJob::Ci => out.extend(crate::ci::problems(project)),
        AgentJob::Listing | AgentJob::Pipeline | AgentJob::Optimize | AgentJob::Fix => {}
    }
    out
}

/// The problem line for a rebuild after a fix: `None` when it built.
#[must_use]
pub fn rebuild_problem(record: &BuildRecord) -> Option<String> {
    if record.status == BuildStatus::Ok {
        return None;
    }
    Some(format!(
        "Mosim rebuilt {} ({}) and it still fails in step \"{}\": {}",
        record.target,
        record.profile.as_str(),
        record.step.as_deref().unwrap_or("?"),
        clip(record.error.as_deref().unwrap_or("no error recorded"), 600)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_puts_signing_back() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let mut t = target::create(&project, crate::PlatformId::Web, None, None).unwrap();
        t.signing
            .insert("release".into(), Value::String("secret:key".into()));
        target::write(&project, &t).unwrap();
        guard(&project, &t.id).unwrap();
        assert!(!restore(&project, &t.id));
        t.signing.clear();
        t.identity.build = 9;
        target::write(&project, &t).unwrap();
        assert!(restore(&project, &t.id));
        let back = target::load(&project, &t.id).unwrap();
        assert_eq!(back.signing["release"], "secret:key");
        assert_eq!(back.identity.build, 0);
    }
}
