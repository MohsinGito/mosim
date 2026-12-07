//! Real players (doc 22, R5): quit strips, events read back from the game's own backend through
//! its `retention.events` adapter, the calibration marker, and split tests.
//!
//! - **Strips** arrive over the live link (dev) or among adapter events (playtest builds) and are
//!   kept in `.mosim/local/retention/strips/<player>-<session>/`: `strip.json` and one JPEG per
//!   frame (served to the tab like replay shots).
//! - **Events**: `.mosim/adapters/retention.ts` exports `events({ since })`, returning
//!   `{ events, next? }` or a plain array; each event carries its `player`. They land in
//!   `.mosim/local/retention/real/<player>.jsonl`, apart from dev plays. Mosim hosts nothing.
//! - **Calibration**: when the user keeps a fit, `.mosim/retention.json` remembers the player count
//!   and a hash of the player and level files; the label says "calibrated on N players" only while
//!   the files are unchanged.
//! - **Split tests** live in `.mosim/content/ops/split-tests.json`; the runtime assigns players by
//!   a stable hash and applies the variant's config preset. Applying a winner writes the preset's
//!   values into the config file (UI only; agents never apply).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use super::{RetentionFiles, append_to, local_dir, project_settings, save_settings, valid_player};
use crate::error::{Error, Result};
use crate::util::now_ms;

/// The game's adapter for real players' events.
pub const ADAPTER: &str = ".mosim/adapters/retention.ts";
/// Strips kept; the oldest go first.
const MAX_STRIPS: usize = 200;
const MAX_FRAMES: usize = 80;
const MAX_FRAME_BYTES: usize = 200 * 1024;
/// Events taken from one adapter call.
const MAX_PULL: usize = 50_000;

fn strips_dir(project: &Project) -> PathBuf {
    local_dir(project).join("strips")
}

pub(super) fn real_dir(project: &Project) -> PathBuf {
    local_dir(project).join("real")
}

fn now() -> f64 {
    #[allow(clippy::cast_precision_loss)]
    let n = now_ms() as f64;
    n
}

/// One frame of a strip, as a file the tab can show.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StripFrameFile {
    pub t: f64,
    /// Project-relative JPEG.
    pub file: String,
}

/// A quit strip: the last 30 s before a session ended without the player moving on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StripInfo {
    pub id: String,
    pub player: String,
    pub session: String,
    /// When the session ended, Unix ms.
    pub t: f64,
    pub play_ms: f64,
    /// The step or level the player was at (`level:forest-2`).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// `dev` (your plays) or `real` (a playtest's players).
    pub origin: String,
    pub frames: Vec<StripFrameFile>,
    #[ts(type = "Array<{ t: number; kind: string; x?: number; y?: number; key?: string }>")]
    pub inputs: Vec<Value>,
    #[ts(type = "Array<{ t: number; type: string; id: string; outcome?: string }>")]
    pub marks: Vec<Value>,
}

fn clean_id(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(64)
        .collect()
}

/// Keeps one strip (`QuitStrip` from the runtime): its frames as JPEGs beside `strip.json`.
pub fn save_strip(project: &Project, player: &str, strip: &Value, origin: &str) -> Result<String> {
    if !valid_player(player) {
        return Err(Error::Invalid(format!("bad player id {player:?}")));
    }
    let session = clean_id(strip.get("session").and_then(Value::as_str).unwrap_or(""));
    if session.is_empty() {
        return Err(Error::Invalid("a strip needs its session".into()));
    }
    let id = format!("{player}-{session}");
    let dir = strips_dir(project).join(&id);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| Error::Invalid(e.to_string()))?;
    let rel_dir = format!(".mosim/local/retention/strips/{id}");
    let mut frames = Vec::new();
    let raw = strip
        .get("frames")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for (i, f) in raw.iter().rev().take(MAX_FRAMES).rev().enumerate() {
        let data = f.get("data").and_then(Value::as_str).unwrap_or("");
        let Some(b64) = data.strip_prefix("data:image/jpeg;base64,") else {
            continue;
        };
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) else {
            continue;
        };
        if bytes.len() > MAX_FRAME_BYTES {
            continue;
        }
        let name = format!("f{i:03}.jpg");
        std::fs::write(dir.join(&name), bytes).map_err(|e| Error::Invalid(e.to_string()))?;
        frames.push(StripFrameFile {
            t: f.get("t").and_then(Value::as_f64).unwrap_or(0.0),
            file: format!("{rel_dir}/{name}"),
        });
    }
    let list = |k: &str, n: usize| -> Vec<Value> {
        strip
            .get(k)
            .and_then(Value::as_array)
            .map(|a| a.iter().rev().take(n).rev().cloned().collect())
            .unwrap_or_default()
    };
    let info = StripInfo {
        id: id.clone(),
        player: player.to_owned(),
        session,
        t: strip.get("t").and_then(Value::as_f64).unwrap_or_else(now),
        play_ms: strip.get("playMs").and_then(Value::as_f64).unwrap_or(0.0),
        at: strip
            .get("at")
            .and_then(Value::as_str)
            .map(|s| s.chars().take(120).collect()),
        origin: origin.to_owned(),
        frames,
        inputs: list("inputs", 600),
        marks: list("marks", 200),
    };
    fsutil::write_json(&dir.join("strip.json"), &info)?;
    prune_strips(project);
    Ok(id)
}

fn prune_strips(project: &Project) {
    let mut all = strips(project);
    if all.len() <= MAX_STRIPS {
        return;
    }
    all.sort_by(|a, b| b.t.total_cmp(&a.t));
    for s in &all[MAX_STRIPS..] {
        let _ = std::fs::remove_dir_all(strips_dir(project).join(&s.id));
    }
}

/// Every kept strip, newest first.
#[must_use]
pub fn strips(project: &Project) -> Vec<StripInfo> {
    let mut out: Vec<StripInfo> = std::fs::read_dir(strips_dir(project))
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| fsutil::read_json(&e.path().join("strip.json")).ok())
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| b.t.total_cmp(&a.t));
    out
}

/// Forgets every strip.
pub fn clear_strips(project: &Project) -> Result<()> {
    match std::fs::remove_dir_all(strips_dir(project)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(Error::Invalid(e.to_string())),
    }
}

// --- Events from the game's adapter -------------------------------------------------------------

/// Where real players come from and when they were last read.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RealSource {
    /// Whether the game has `.mosim/adapters/retention.ts` with an `events` export.
    pub adapter: bool,
    /// The cursor the next read starts from.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "unknown")]
    pub since: Option<Value>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pulled_at: Option<f64>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Events added by the last read.
    pub added: u32,
}

fn cursor_path(project: &Project) -> PathBuf {
    real_dir(project).join("cursor.json")
}

#[must_use]
pub fn source(project: &Project) -> RealSource {
    let mut s: RealSource = fsutil::read_json(&cursor_path(project)).unwrap_or_default();
    let info = crate::run::adapter_info(project, ADAPTER);
    s.adapter = info.exists && crate::run::adapter::is_exported(&info.exports, "events");
    s
}

/// Reads new events through the adapter and stores them per player. Blocking.
pub fn pull(project: &Project) -> Result<RealSource> {
    let mut state = source(project);
    if !state.adapter {
        return Err(Error::Invalid(format!(
            "no {ADAPTER} exporting events(since): ask the agent to write it for the game's backend"
        )));
    }
    let args = json!({ "since": state.since.clone().unwrap_or(Value::Null) });
    let out = crate::run::adapter::run(
        project,
        ADAPTER,
        "events",
        &args,
        crate::run::adapter::Mode::Read,
        Duration::from_secs(60),
    );
    state.pulled_at = Some(now());
    let value = match out {
        Ok(o) => o.value,
        Err(e) => {
            state.error = Some(e.to_string());
            fsutil::write_json(&cursor_path(project), &state)?;
            return Err(e);
        }
    };
    let (events, next) = match &value {
        Value::Array(a) => (a.clone(), None),
        Value::Object(o) => (
            o.get("events")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            o.get("next").cloned().filter(|v| !v.is_null()),
        ),
        _ => (Vec::new(), None),
    };
    let (added, newest) = store_events(project, &events)?;
    state.added = added;
    state.error = None;
    state.since = next.or_else(|| newest.map(Value::from)).or(state.since);
    fsutil::write_json(&cursor_path(project), &state)?;
    Ok(state)
}

/// Stores adapter events (each with its `player`): strips apart, the rest per player. Returns
/// how many were kept and the newest event time.
pub fn store_events(project: &Project, events: &[Value]) -> Result<(u32, Option<f64>)> {
    let mut by_player: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut newest: Option<f64> = None;
    let mut added = 0;
    for e in events.iter().take(MAX_PULL) {
        let Some(player) = e.get("player").and_then(Value::as_str) else {
            continue;
        };
        if !valid_player(player) {
            continue;
        }
        if let Some(t) = e.get("t").and_then(Value::as_f64) {
            newest = Some(newest.map_or(t, |n: f64| n.max(t)));
        }
        if let Some(strip) = e.get("strip") {
            if save_strip(project, player, strip, "real").is_ok() {
                added += 1;
            }
            continue;
        }
        let mut ev = e.clone();
        if let Some(o) = ev.as_object_mut() {
            o.remove("player");
        }
        by_player.entry(player.to_owned()).or_default().push(ev);
    }
    let dir = real_dir(project);
    for (player, evs) in by_player {
        for chunk in evs.chunks(super::MAX_EVENTS_PER_MESSAGE) {
            added += u32::try_from(append_to(&dir, &player, chunk)?).unwrap_or(0);
        }
    }
    Ok((added, newest))
}

/// Forgets every real player (and starts reading from the beginning again).
pub fn clear_real(project: &Project) -> Result<()> {
    match std::fs::remove_dir_all(real_dir(project)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(Error::Invalid(e.to_string())),
    }
}

// --- Calibration -------------------------------------------------------------------------------

/// A fit the user kept (`.mosim/retention.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Calibrated {
    pub players: u32,
    #[ts(type = "number")]
    pub at: u64,
    /// Hash of the player and level files right after the fit was written.
    pub hash: String,
}

/// The calibration as the tab shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CalibrationInfo {
    pub players: u32,
    pub at: f64,
    /// False once the player or level files changed after the fit.
    pub current: bool,
}

fn files_hash(files: &RetentionFiles) -> String {
    let text = json!({ "players": files.players, "levels": files.levels }).to_string();
    format!("{:016x}", crate::run::adapter::fnv(text.as_bytes()))
}

/// Remembers that the files now hold a fit to `players` real players.
pub fn save_calibration(project: &Project, players: u32) -> Result<()> {
    let mut settings = project_settings(project);
    settings.calibrated = Some(Calibrated {
        players,
        at: now_ms(),
        hash: files_hash(&super::load_files(project)),
    });
    save_settings(project, &settings)
}

#[must_use]
pub fn calibration(project: &Project, files: &RetentionFiles) -> Option<CalibrationInfo> {
    let c = project_settings(project).calibrated?;
    #[allow(clippy::cast_precision_loss)]
    Some(CalibrationInfo {
        players: c.players,
        at: c.at as f64,
        current: c.hash == files_hash(files),
    })
}

// --- Split tests -------------------------------------------------------------------------------

fn tests_path(project: &Project) -> PathBuf {
    project.content_dir().join("ops/split-tests.json")
}

/// The rows of `ops/split-tests.json`.
#[must_use]
pub fn tests(project: &Project) -> Vec<Value> {
    fsutil::read_json::<Value>(&tests_path(project))
        .ok()
        .and_then(|v| v.get("tests").and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

/// Config ids with their preset names (what a split test can compare).
#[must_use]
pub fn presets(project: &Project) -> BTreeMap<String, Vec<String>> {
    crate::configs::load_all(project)
        .into_iter()
        .filter(|f| !f.presets.is_empty())
        .map(|f| (f.id, f.presets.into_iter().map(|p| p.name).collect()))
        .collect()
}

/// What to do with a split test.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "lowercase")]
#[ts(export)]
pub enum TestAction {
    /// Starts a test of a config's presets (`base` is the file's own values).
    Start {
        id: String,
        config: String,
        variants: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        says: Option<String>,
    },
    Stop {
        id: String,
    },
    /// Writes the winner's preset values into the config and ends the test.
    Apply {
        id: String,
        variant: String,
    },
    Remove {
        id: String,
    },
}

fn write_tests(project: &Project, rows: Vec<Value>) -> Result<()> {
    let path = tests_path(project);
    let mut file: Value = fsutil::read_json(&path).unwrap_or_else(|_| json!({}));
    if !file.is_object() {
        file = json!({});
    }
    file["tests"] = Value::Array(rows);
    fsutil::write_atomic(&path, fsutil::format_json(&file).as_bytes())?;
    Ok(())
}

pub fn test_action(project: &Project, action: TestAction) -> Result<()> {
    let mut rows = tests(project);
    let find = |rows: &[Value], id: &str| {
        rows.iter()
            .position(|r| r.get("id").and_then(Value::as_str) == Some(id))
            .ok_or_else(|| Error::NotFound(format!("split test {id}")))
    };
    match action {
        TestAction::Start {
            id,
            config,
            variants,
            says,
        } => {
            if !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                || id.is_empty()
            {
                return Err(Error::Invalid(format!("bad test id {id:?} (a-z, 0-9, -)")));
            }
            if rows
                .iter()
                .any(|r| r.get("id").and_then(Value::as_str) == Some(&id))
            {
                return Err(Error::Invalid(format!("a split test {id} exists")));
            }
            let have = presets(project).remove(&config).unwrap_or_default();
            let mut seen = Vec::new();
            for v in &variants {
                if v != "base" && !have.contains(v) {
                    return Err(Error::Invalid(format!("config {config} has no preset {v}")));
                }
                if seen.contains(v) {
                    return Err(Error::Invalid(format!("variant {v} twice")));
                }
                seen.push(v.clone());
            }
            if variants.len() < 2 {
                return Err(Error::Invalid("a split test needs two variants".into()));
            }
            let mut row =
                json!({ "id": id, "config": config, "variants": variants, "status": "running" });
            if let Some(s) = says {
                row["says"] = Value::String(s);
            }
            rows.push(row);
        }
        TestAction::Stop { id } => {
            let i = find(&rows, &id)?;
            rows[i]["status"] = json!("stopped");
        }
        TestAction::Remove { id } => {
            let i = find(&rows, &id)?;
            rows.remove(i);
        }
        TestAction::Apply { id, variant } => {
            let i = find(&rows, &id)?;
            let config = rows[i]
                .get("config")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if variant != "base" {
                let file = crate::configs::load_all(project)
                    .into_iter()
                    .find(|f| f.id == config)
                    .ok_or_else(|| Error::NotFound(format!("config {config}")))?;
                let preset = file
                    .presets
                    .iter()
                    .find(|p| p.name == variant)
                    .ok_or_else(|| Error::NotFound(format!("preset {variant} in {config}")))?;
                for (path, v) in &preset.values {
                    crate::configs::set(project, &format!("{config}.{path}"), v.clone())?;
                }
            }
            rows[i]["status"] = json!("applied");
            rows[i]["winner"] = json!(variant);
        }
    }
    write_tests(project, rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
        let project = Project::open(dir.path()).unwrap();
        (dir, project)
    }

    #[test]
    fn split_tests_start_stop_and_apply_a_preset() {
        let (_d, p) = project();
        let cfg = p.content_dir().join("config");
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::write(
            cfg.join("player.json"),
            r#"{ "values": { "jump": { "height": 400 } }, "presets": { "floaty": { "jump.height": 520 } } }"#,
        )
        .unwrap();
        let start = |variants: Vec<&str>| {
            test_action(
                &p,
                TestAction::Start {
                    id: "jump".into(),
                    config: "player".into(),
                    variants: variants.into_iter().map(str::to_owned).collect(),
                    says: None,
                },
            )
        };
        assert!(start(vec!["base", "missing"]).is_err());
        start(vec!["base", "floaty"]).unwrap();
        assert_eq!(tests(&p)[0]["status"], "running");
        test_action(
            &p,
            TestAction::Apply {
                id: "jump".into(),
                variant: "floaty".into(),
            },
        )
        .unwrap();
        let file: Value = fsutil::read_json(&cfg.join("player.json")).unwrap();
        assert_eq!(file["values"]["jump"]["height"], 520);
        assert_eq!(tests(&p)[0]["winner"], "floaty");
    }
}
