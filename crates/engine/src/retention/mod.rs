//! Retention (doc 22): the game's steps, levels, player types and sets
//! (`.mosim/content/retention/`), and the plays the running game reports over the live link
//! (`.mosim/local/retention/plays/<player>.jsonl`, one event per line). Plays are folded into one
//! [`PlayerTrace`] per player here; the funnel, the stats and the fast model are the runtime's
//! (`runtime/src/retention/`), so the tab, the CLI and the session checks compute the same thing.
//!
//! [`bots`] has the bot runs on the headless runner (R4); [`real`] the real players: quit strips,
//! events from the game's adapter, calibration and split tests (R5).

pub mod bots;
pub mod real;

use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::checks::runtime_lint::run_node;
use crate::error::{Error, Result};
use crate::util::now_ms;

/// The retention core (`runtime/src/retention/`) bundled by `npm run build:lint -w @mosim/runtime`.
const BUNDLE: &str = include_str!("../retention-tool.js");
const TIMEOUT: Duration = Duration::from_secs(60);

/// Most events kept from one link message (a runaway loop can't fill the disk at once).
const MAX_EVENTS_PER_MESSAGE: usize = 500;
/// Plays files bigger than this are skipped (the user can delete them; nothing else reads them).
const MAX_PLAYS_BYTES: u64 = 20 * 1024 * 1024;
const DAY_MS: f64 = 86_400_000.0;

/// The retention files as written: one list per file, player types with their file's id.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RetentionFiles {
    pub steps: Vec<Value>,
    pub levels: Vec<Value>,
    pub sets: Vec<Value>,
    pub players: Vec<Value>,
}

/// One level as one player played it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LevelTrace {
    pub starts: u32,
    pub fails: u32,
    pub dones: u32,
    /// Play time of the attempts that ended (fail or done), in ms.
    pub attempt_ms: f64,
    /// Attempts that ended (the ones `attempt_ms` covers).
    pub timed: u32,
}

/// Everything one player did, folded from their plays.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PlayerTrace {
    pub player: String,
    /// Unix ms of their first event.
    pub first: f64,
    pub last: f64,
    /// Days (0 = the first day) on which they played.
    pub days: Vec<u32>,
    pub sessions: u32,
    /// Pure play time (hidden tab, ads and loading left out), in ms.
    pub play_ms: f64,
    /// Steps reached, in the order reached.
    pub steps: Vec<String>,
    /// Levels in the order first started.
    pub level_order: Vec<String>,
    pub levels: BTreeMap<String, LevelTrace>,
    /// The last step or level they were at (`level:forest-2`, `step:shop`).
    pub at: Option<String>,
    pub errors: u32,
    pub long_frames: u32,
    /// `dev` (your plays over the live link) or `real` (players from the game's adapter).
    #[ts(type = "\"dev\" | \"real\"")]
    pub origin: String,
    /// Split-test variants the player was in, by test id.
    pub variants: BTreeMap<String, String>,
}

/// What the Retention tab and the fast model read: the files and the measured plays.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RetentionState {
    /// Whether `.mosim/content/retention/` exists.
    pub present: bool,
    pub files: RetentionFiles,
    /// Dev plays from the live link and real players from the adapter, one trace per player.
    pub traces: Vec<PlayerTrace>,
    /// Bot runs on the current build (R4).
    pub bots: bots::BotState,
    /// Quit strips, newest first.
    pub strips: Vec<real::StripInfo>,
    /// Where real players come from.
    pub real: real::RealSource,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calibrated: Option<real::CalibrationInfo>,
    /// `ops/split-tests.json` rows.
    #[ts(type = "Array<Record<string, unknown>>")]
    pub tests: Vec<Value>,
    /// Config ids with their presets (what a split test can compare).
    pub presets: BTreeMap<String, Vec<String>>,
    /// Who drives fixes: `drive` (I drive), `propose` (default) or `agent` (doc 22, Tokens).
    pub mode: String,
    /// Weekly token budget when the agent drives.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number")]
    pub budget: Option<u64>,
    /// The v0.1 mark the user set in Design (doc 24) next to what was measured.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark: Option<crate::design::MarkReport>,
}

fn list(project: &Project, rel: &str, key: &str) -> Vec<Value> {
    fsutil::read_json::<Value>(&project.content_dir().join(rel))
        .ok()
        .and_then(|v| v.get(key).and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

/// Reads the retention files (missing or broken ones are empty; the schema check reports them).
#[must_use]
pub fn load_files(project: &Project) -> RetentionFiles {
    let dir = project.content_dir().join("retention/players");
    let mut entries: Vec<PathBuf> = std::fs::read_dir(&dir)
        .map(|rd| rd.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    entries.sort();
    let players = entries
        .iter()
        .filter_map(|path| {
            let id = path
                .file_name()?
                .to_str()?
                .strip_suffix(".json")?
                .to_owned();
            let mut json = fsutil::read_json::<Value>(path).ok()?;
            let obj = json.as_object_mut()?;
            obj.insert("id".into(), Value::String(id));
            Some(json)
        })
        .collect();
    RetentionFiles {
        steps: list(project, "retention/steps.json", "steps"),
        levels: list(project, "retention/levels.json", "levels"),
        sets: list(project, "retention/sets.json", "sets"),
        players,
    }
}

/// `.mosim/local/retention/`: plays and the last simulation.
#[must_use]
pub fn local_dir(project: &Project) -> PathBuf {
    project.local_dir().join("retention")
}

fn plays_dir(project: &Project) -> PathBuf {
    local_dir(project).join("plays")
}

/// Player ids are the runtime's random ids (or the game's own); anything else could name a path.
fn valid_player(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Appends a player's events (from one `retention` link message) to their plays file.
pub fn append(project: &Project, player: &str, events: &[Value]) -> Result<usize> {
    append_to(&plays_dir(project), player, events)
}

fn append_to(dir: &Path, player: &str, events: &[Value]) -> Result<usize> {
    if !valid_player(player) {
        return Err(Error::Invalid(format!("bad player id {player:?}")));
    }
    std::fs::create_dir_all(dir).map_err(|e| Error::Invalid(e.to_string()))?;
    let mut text = String::new();
    let mut n = 0;
    for event in events.iter().take(MAX_EVENTS_PER_MESSAGE) {
        if event.get("type").and_then(Value::as_str).is_none() {
            continue;
        }
        text.push_str(&event.to_string());
        text.push('\n');
        n += 1;
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(format!("{player}.jsonl")))
        .map_err(|e| Error::Invalid(e.to_string()))?;
    file.write_all(text.as_bytes())
        .map_err(|e| Error::Invalid(e.to_string()))?;
    Ok(n)
}

/// Forgets every dev play (the tab's "Clear plays").
pub fn clear_plays(project: &Project) -> Result<()> {
    match std::fs::remove_dir_all(plays_dir(project)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(Error::Invalid(e.to_string())),
    }
}

/// One trace per player with plays (dev plays, then real players), ordered by first play.
#[must_use]
pub fn traces(project: &Project) -> Vec<PlayerTrace> {
    let mut out = read_traces(&plays_dir(project), "dev");
    out.extend(read_traces(&real::real_dir(project), "real"));
    out.sort_by(|a, b| a.first.total_cmp(&b.first));
    out
}

fn read_traces(dir: &Path, origin: &str) -> Vec<PlayerTrace> {
    let mut paths: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    paths.sort();
    paths
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .filter(|p| std::fs::metadata(p).is_ok_and(|m| m.len() <= MAX_PLAYS_BYTES))
        .filter_map(|path| {
            let player = path.file_stem()?.to_str()?.to_owned();
            let text = std::fs::read_to_string(path).ok()?;
            let events: Vec<Value> = text
                .lines()
                .filter_map(|l| serde_json::from_str(l).ok())
                .collect();
            let mut trace = fold(&player, &events)?;
            origin.clone_into(&mut trace.origin);
            Some(trace)
        })
        .collect()
}

/// Folds one player's events into a trace. Play time is the last `play` total of each session.
#[must_use]
pub fn fold(player: &str, events: &[Value]) -> Option<PlayerTrace> {
    let t = |e: &Value| e.get("t").and_then(Value::as_f64);
    let first = events.iter().filter_map(t).reduce(f64::min)?;
    let mut trace = PlayerTrace {
        player: player.to_owned(),
        first,
        last: first,
        origin: "dev".to_owned(),
        ..PlayerTrace::default()
    };
    let mut session_ms: BTreeMap<String, f64> = BTreeMap::new();
    // Play time when each level attempt started, by session and level.
    let mut open: BTreeMap<(String, String), f64> = BTreeMap::new();
    let mut play_now: BTreeMap<String, f64> = BTreeMap::new();
    for e in events {
        let Some(at) = t(e) else { continue };
        trace.last = trace.last.max(at);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let day = ((at - first) / DAY_MS).floor().max(0.0) as u32;
        if !trace.days.contains(&day) {
            trace.days.push(day);
        }
        let session = e
            .get("session")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        // Each event carries the session's play time so far, so attempts are timed in play time.
        if let Some(ms) = e.get("playMs").and_then(Value::as_f64) {
            play_now.insert(session.clone(), ms);
            let total = session_ms.entry(session.clone()).or_default();
            *total = total.max(ms);
        }
        let id = e.get("id").and_then(Value::as_str).unwrap_or("");
        match e.get("type").and_then(Value::as_str) {
            Some("session") => {
                trace.sessions += 1;
                if let Some(v) = e.get("variants").and_then(Value::as_object) {
                    for (test, variant) in v {
                        if let Some(variant) = variant.as_str() {
                            trace.variants.insert(test.clone(), variant.to_owned());
                        }
                    }
                }
            }
            Some("step") if !id.is_empty() => {
                if !trace.steps.iter().any(|s| s == id) {
                    trace.steps.push(id.to_owned());
                }
                trace.at = Some(format!("step:{id}"));
            }
            Some("level") if !id.is_empty() => {
                if !trace.levels.contains_key(id) {
                    trace.level_order.push(id.to_owned());
                }
                let level = trace.levels.entry(id.to_owned()).or_default();
                let now = play_now.get(&session).copied().unwrap_or(0.0);
                match e.get("outcome").and_then(Value::as_str) {
                    Some("start") => {
                        level.starts += 1;
                        open.insert((session.clone(), id.to_owned()), now);
                    }
                    Some(end @ ("fail" | "done")) => {
                        if end == "fail" {
                            level.fails += 1;
                        } else {
                            level.dones += 1;
                        }
                        if let Some(started) = open.remove(&(session.clone(), id.to_owned())) {
                            level.attempt_ms += (now - started).max(0.0);
                            level.timed += 1;
                        }
                    }
                    _ => {}
                }
                trace.at = Some(format!("level:{id}"));
            }
            Some("error") => trace.errors += 1,
            Some("long-frame") => trace.long_frames += 1,
            _ => {}
        }
    }
    trace.days.sort_unstable();
    trace.play_ms = session_ms.values().sum();
    Some(trace)
}

/// The tab's state: files, traces and the project's drive mode.
#[must_use]
pub fn state(project: &Project) -> RetentionState {
    let settings = project_settings(project);
    let files = load_files(project);
    let traces = traces(project);
    RetentionState {
        present: project.content_dir().join("retention").is_dir(),
        calibrated: real::calibration(project, &files),
        files,
        mark: crate::design::mark::project_report(project, &traces),
        traces,
        bots: bots::state(project),
        strips: real::strips(project),
        real: real::source(project),
        tests: real::tests(project),
        presets: real::presets(project),
        mode: settings.mode,
        budget: settings.budget,
    }
}

/// `.mosim/retention.json`: who drives fixes, shared with the team.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RetentionSettings {
    /// `drive`, `propose` or `agent`.
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub budget: Option<u64>,
    /// The fit to real players the user kept, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub calibrated: Option<real::Calibrated>,
}

impl Default for RetentionSettings {
    fn default() -> Self {
        Self {
            mode: "propose".into(),
            budget: None,
            calibrated: None,
        }
    }
}

fn settings_path(project: &Project) -> PathBuf {
    project.meta_dir().join("retention.json")
}

#[must_use]
pub fn project_settings(project: &Project) -> RetentionSettings {
    fsutil::read_json(&settings_path(project)).unwrap_or_default()
}

pub fn save_settings(project: &Project, settings: &RetentionSettings) -> Result<()> {
    if !matches!(settings.mode.as_str(), "drive" | "propose" | "agent") {
        return Err(Error::Invalid(format!("unknown mode {:?}", settings.mode)));
    }
    fsutil::write_json(&settings_path(project), settings)?;
    Ok(())
}

/// What `mosim sim` prints and remembers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SimOutcome {
    /// At most five lines.
    pub lines: Vec<String>,
    /// `real`, `measured`, `calibrated` or `what-if`.
    pub label: String,
}

#[derive(Deserialize)]
struct ToolSim {
    lines: Vec<String>,
    fingerprint: Value,
    label: String,
}

#[derive(Deserialize)]
struct ToolLeaks {
    lines: Vec<String>,
    #[serde(default)]
    top: Option<TopLeak>,
}

/// The first leak, as "Agent drives" hands it to a `fix` session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TopLeak {
    /// `step`, `level`, `start`, `day` or `end`.
    pub kind: String,
    pub id: String,
    pub text: String,
    /// `real` or `simulated`.
    pub source: String,
    pub types: Vec<String>,
    pub label: String,
}

fn tool<T: serde::de::DeserializeOwned>(project: &Project, request: Value) -> Result<T> {
    let mut request = request;
    let state = state(project);
    let calibrated = state
        .calibrated
        .filter(|c| c.current)
        .map(|c| serde_json::json!({ "players": c.players }));
    request["input"] = serde_json::json!({
        "files": state.files,
        "traces": state.traces,
        "bots": state.bots.runs,
        "calibrated": calibrated,
    });
    #[allow(clippy::cast_precision_loss)]
    let now = now_ms() as f64;
    request["now"] = Value::from(now);
    let payload = serde_json::to_vec(&request).map_err(|e| Error::Invalid(e.to_string()))?;
    let out = run_node("retention-tool", BUNDLE, &payload, TIMEOUT).map_err(Error::Invalid)?;
    let value: Value =
        serde_json::from_slice(&out).map_err(|e| Error::Invalid(format!("retention tool: {e}")))?;
    if let Some(err) = value.get("error").and_then(Value::as_str) {
        return Err(Error::Invalid(format!("retention tool: {err}")));
    }
    serde_json::from_value(value).map_err(|e| Error::Invalid(format!("retention tool: {e}")))
}

/// Runs the fast model on the current files and plays, compared with the run remembered in
/// `memory` (a file under `.mosim/local/retention/`), which it then replaces. Unchanged inputs
/// print "unchanged since last run".
fn sim_with(project: &Project, set: Option<&str>, memory: &str) -> Result<SimOutcome> {
    let path = local_dir(project).join(memory);
    let previous: Option<Value> = fsutil::read_json(&path).ok();
    let out: ToolSim = tool(
        project,
        serde_json::json!({ "op": "sim", "set": set, "previous": previous }),
    )?;
    fsutil::write_json(&path, &out.fingerprint)?;
    Ok(SimOutcome {
        lines: out.lines,
        label: out.label,
    })
}

/// `mosim sim [--set id]`: top leak, what changed since the last run, the label.
pub fn sim(project: &Project, set: Option<&str>) -> Result<SimOutcome> {
    sim_with(project, set, "last-sim.json")
}

/// `mosim leaks`: one line per leak.
pub fn leaks(project: &Project, set: Option<&str>) -> Result<Vec<String>> {
    let out: ToolLeaks = tool(project, serde_json::json!({ "op": "leaks", "set": set }))?;
    Ok(out.lines)
}

/// A `fix` session "Agent drives" should start now, or why not (doc 22, Tokens): the mode is
/// `agent` with a budget, no retention session is running or waiting, this week's retention
/// sessions used less than the budget, and the top leak isn't the one the last drive tried.
pub fn drive(project: &Project) -> Result<Option<DriveJob>> {
    let settings = project_settings(project);
    let Some(budget) = settings.budget.filter(|b| *b > 0) else {
        return Ok(None);
    };
    if settings.mode != "agent" {
        return Ok(None);
    }
    let sessions = crate::sessions::shown(project);
    let mine = sessions.iter().filter(|s| s.section == "retention");
    if mine
        .clone()
        .any(|s| s.status.is_active() || s.status == crate::sessions::SessionStatus::Waiting)
    {
        return Ok(None);
    }
    let week_ago = crate::sessions::now() - 7.0 * DAY_MS;
    let used: u64 = mine
        .filter(|s| s.started >= week_ago)
        .map(|s| s.tokens.input + s.tokens.output + s.tokens.cache_write + s.tokens.cache_read)
        .sum();
    if used >= budget {
        return Ok(None);
    }
    let out: ToolLeaks = tool(project, serde_json::json!({ "op": "leaks" }))?;
    let Some(top) = out.top else { return Ok(None) };
    let memory = local_dir(project).join("drive.json");
    let last: Option<String> = fsutil::read_json(&memory).ok();
    if last.as_deref() == Some(top.text.as_str()) {
        return Ok(None);
    }
    fsutil::write_json(&memory, &top.text)?;
    Ok(Some(DriveJob::for_leak(&top)))
}

/// A `fix` session for one leak.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveJob {
    pub title: String,
    pub task: String,
    pub targets: Vec<String>,
}

impl DriveJob {
    #[must_use]
    pub fn for_leak(top: &TopLeak) -> Self {
        let types = if top.types.is_empty() {
            String::new()
        } else {
            format!(" Player types lost there: {}.", top.types.join(", "))
        };
        Self {
            title: format!(
                "Fix leak: {}",
                top.text.split(':').next().unwrap_or(&top.id)
            ),
            task: format!(
                "Fix this retention leak ({}, {}): {}.{types} Change values first (config, economy, level data); change code only if no knob can. End with one line in player words of what should change.",
                top.source, top.label, top.text
            ),
            targets: matches!(top.kind.as_str(), "step" | "level")
                .then(|| format!("{}:{}", top.kind, top.id))
                .into_iter()
                .collect(),
        }
    }
}

/// `mosim players list`: one line per type.
#[must_use]
pub fn player_lines(project: &Project) -> Vec<String> {
    let files = load_files(project);
    if files.players.is_empty() {
        return vec![
            "No player types yet: add .mosim/content/retention/players/<id>.json".to_owned(),
        ];
    }
    files
        .players
        .iter()
        .map(|p| {
            let id = p.get("id").and_then(Value::as_str).unwrap_or("?");
            let numbers: Vec<String> = [
                "skill",
                "learns",
                "patience",
                "sessionMinutes",
                "boredom",
                "returnDrive",
                "mistakes",
                "reactionMs",
            ]
            .iter()
            .filter_map(|k| p.get(*k).map(|v| format!("{k} {v}")))
            .collect();
            let says = p.get("says").and_then(Value::as_str).unwrap_or("");
            format!("{id} | {} | {says}", numbers.join(", "))
        })
        .collect()
}

/// The done-nudge's retention lines (doc 22, Tokens): only when the session touched game code
/// or retention files, the result changed since the last nudge, and it comes from measured
/// inputs (a what-if never reaches an agent). Errors stay quiet: this is information, not a check.
#[must_use]
pub fn done_lines(project: &Project, touched: &[String]) -> Option<Vec<String>> {
    if !project.content_dir().join("retention").is_dir() {
        return None;
    }
    let content = format!("{}/", project.config.content);
    let retention = format!("{content}retention/");
    let relevant = touched.iter().any(|t| {
        t.starts_with(&retention)
            || (!t.starts_with(&content)
                && !t.starts_with(".mosim/")
                && [".ts", ".tsx", ".js", ".jsx", ".mjs"]
                    .iter()
                    .any(|e| t.ends_with(e)))
    });
    if !relevant {
        return None;
    }
    let out = sim_with(project, None, "last-nudge.json").ok()?;
    if out.label == "what-if" || out.lines == ["unchanged since last run"] {
        return None;
    }
    Some(out.lines)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn folds_plays_into_a_trace() {
        let day = DAY_MS;
        let events = vec![
            json!({ "t": 1000.0, "type": "session", "session": "a", "playMs": 0 }),
            json!({ "t": 1100.0, "type": "step", "id": "move", "session": "a", "playMs": 100 }),
            json!({ "t": 1200.0, "type": "level", "id": "forest-1", "outcome": "start", "session": "a", "playMs": 200 }),
            json!({ "t": 9000.0, "type": "level", "id": "forest-1", "outcome": "fail", "session": "a", "playMs": 8000 }),
            json!({ "t": 9100.0, "type": "level", "id": "forest-1", "outcome": "start", "session": "a", "playMs": 8100 }),
            json!({ "t": 15000.0, "type": "level", "id": "forest-1", "outcome": "done", "session": "a", "playMs": 14100 }),
            json!({ "t": 15100.0, "type": "step", "id": "move", "session": "a", "playMs": 14200 }),
            json!({ "t": 16000.0, "type": "play", "session": "a", "playMs": 15000 }),
            json!({ "t": 1000.0 + day, "type": "session", "session": "b", "playMs": 0 }),
            json!({ "t": 2000.0 + day, "type": "level", "id": "forest-2", "outcome": "start", "session": "b", "playMs": 1000 }),
            json!({ "t": 2100.0 + day, "type": "error", "session": "b", "message": "x" }),
        ];
        let t = fold("p1", &events).unwrap();
        assert_eq!(t.days, [0, 1]);
        assert_eq!(t.sessions, 2);
        assert_eq!(t.steps, ["move"]);
        assert_eq!(t.level_order, ["forest-1", "forest-2"]);
        let f1 = &t.levels["forest-1"];
        assert_eq!((f1.starts, f1.fails, f1.dones, f1.timed), (2, 1, 1, 2));
        assert!((f1.attempt_ms - 13_800.0).abs() < 1e-6);
        assert!((t.play_ms - 16_000.0).abs() < 1e-6);
        assert_eq!(t.at.as_deref(), Some("level:forest-2"));
        assert_eq!(t.errors, 1);
    }

    #[test]
    fn rejects_player_ids_that_could_be_paths() {
        assert!(valid_player("a1b2-c3"));
        assert!(!valid_player("../x"));
        assert!(!valid_player(""));
    }
}
