//! Scenarios and their checks (doc 29). A Scenario is a test-only shortcut into a situation: a
//! `.mosim/scenarios/<group>/<id>.scenario.ts` file exporting `run(game)`, kept in Mosim's folder
//! beside the shortcuts Scenarios share. Only Mosim's dev link imports it, so the game's code and
//! builds never contain it.
//!
//! - **Link check** (reading only, instant, every change): the file still exports `run`, the
//!   scene, sound and image keys it names still exist in code, the code it reaches parses, and
//!   takes point at Scenarios that exist, no other Scenario has its id. Result: ok or broken, with
//!   `file:line`.
//! - **Play check** (headless Chrome, when a task ends or the user presses Replay): the real game
//!   runs the Scenario (seeded, with its latest take's inputs when it has one). Result: works,
//!   broken (an error, or something the take had didn't happen), or looks different (measured %
//!   of pixels against the approved shot). A Scenario whose code changed since says not checked.
//!
//! Files: takes `.mosim/takes/<id>.json`, approved shots beside their Scenario
//! (`.mosim/scenarios/<group>/<id>.png`), the last play check `.mosim/local/scenarios/<id>.{json,png}`.

use std::collections::{BTreeMap, BTreeSet};
use std::io::BufReader;
use std::path::{Path, PathBuf};

use mosim_index::{CodeGraph, Index};
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::show::capture;
use crate::util::now_ms;

/// How long a Scenario without a take runs before its shot (the page's `SCENARIO_MS`).
const SCENARIO_MS: u64 = 3000;
/// Games load their art and player before they are ready.
const READY_MS: u64 = 45_000;
/// How long a Scenario's `run` may take to reach its situation (a game's opening plays first).
const RUN_MS: u64 = 60_000;

/// The link check's result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum LinkStatus {
    Ok,
    Broken,
}

/// The play check's result. `NotChecked` until it runs after the Scenario's code last changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PlayStatus {
    Works,
    Broken,
    LooksDifferent,
    NotChecked,
}

/// Why a Scenario is broken, at a place in the game's code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Problem {
    pub message: String,
    /// Project-relative.
    pub path: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

/// One Scenario with both checks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Scenario {
    pub id: String,
    /// Its `export const name`, when it has one.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Project-relative file.
    pub path: String,
    /// The folder it sits in under `.mosim/scenarios/`, when not at the top.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// A chapter (one jump point to a moment, `<file id>.<chapter>`): the Scenario its file is.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chapter_of: Option<String>,
    pub link: LinkStatus,
    pub problems: Vec<Problem>,
    pub play: PlayStatus,
    /// What the last play check found (errors, things that didn't happen).
    pub play_problems: Vec<String>,
    /// Pixels that differ from the approved shot, in % (measured), when there is one.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<f64>,
    /// The last play check's shot (project-relative), shown while it is current.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shot: Option<String>,
    /// The most two runs of unchanged code differed by (%), when measured.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub noise: Option<f64>,
    /// Its picture for tiles and while it loads (project-relative): what Scene view's open game
    /// last showed of it, else the approved look, else the last play check's shot.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    /// When `picture` was saved (Unix ms), so a new one replaces the old on screen.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture_at: Option<f64>,
    /// The approved shot (project-relative).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved: Option<String>,
    /// When the play check last ran (Unix ms).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<f64>,
    /// When its file last changed (Unix ms): What's new marks it updated.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<f64>,
    /// Its takes' ids, newest first.
    pub takes: Vec<String>,
    /// What it used and the steps it named, the last time the editor's game ran it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace: Option<ScenarioTrace>,
    /// What the user can set before it starts (`export const inputs`, its file's for a chapter):
    /// key → `{ type, label?, default?, options? }`, the same shape as an action's.
    #[ts(
        optional,
        type = "Record<string, { type: string; label?: string; default?: number | string | boolean; options?: string[] }>"
    )]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Value>,
    /// Buttons that fire while it runs (`export const events`, its file's for a chapter).
    #[serde(default)]
    pub events: Vec<ScenarioEvent>,
}

/// One of a Scenario's events ("Drop a loot box"): runs in the game as the action
/// `<file id>:<key>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioEvent {
    /// The action id the game runs it by: `<file id>:<key>`.
    pub id: String,
    /// Its `name`, else its key.
    pub name: String,
    #[ts(
        optional,
        type = "Record<string, { type: string; label?: string; default?: number | string | boolean; options?: string[] }>"
    )]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Value>,
}

/// A step a Scenario names as it runs (`mosim.step("do", "Walk right")`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum StepKind {
    Start,
    Do,
    Moment,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioStep {
    pub kind: StepKind,
    pub label: String,
    /// Short lines under the label ("Enemy 2 steps ahead").
    #[serde(default)]
    pub details: Vec<String>,
}

/// What a Scenario used while the editor's game ran it (doc 29): noted by the game itself, never
/// written by hand, so the lines between Scenarios, knobs and moments are always the real ones.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioTrace {
    /// Moments played, in order of first play.
    #[serde(default)]
    pub moments: Vec<String>,
    /// The steps it named, in order.
    #[serde(default)]
    pub steps: Vec<ScenarioStep>,
    /// When it ran (Unix ms).
    #[serde(default)]
    pub at: f64,
}

/// Most entries of each list a trace keeps, and the longest text.
const TRACE_MAX: usize = 400;
const TRACE_TEXT: usize = 160;

/// A saved take, for lists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TakeInfo {
    pub id: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scenario: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub ms: f64,
    /// When it was saved (Unix ms).
    pub at: f64,
    /// Why it can't replay (its Scenario is gone).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub broken: Option<String>,
}

/// Topic `project/<id>/scenarios`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenariosState {
    pub scenarios: Vec<Scenario>,
    pub takes: Vec<TakeInfo>,
    /// Scenarios the play check is running now.
    pub running: Vec<String>,
}

/// A take file: what the live link recorded (doc 18) plus when and what it is called.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TakeFile {
    #[serde(default)]
    scenario: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    ms: f64,
    #[serde(default)]
    at: f64,
    #[serde(default)]
    happened: Vec<String>,
    #[serde(default)]
    width: Option<f64>,
    #[serde(default)]
    height: Option<f64>,
    #[serde(flatten)]
    rest: serde_json::Map<String, Value>,
}

/// The last play check of a Scenario.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Checked {
    at: f64,
    status: Option<PlayStatus>,
    problems: Vec<String>,
    diff: Option<f64>,
    /// The stamp of the files the Scenario reached when it ran.
    stamp: String,
    happened: Vec<String>,
    /// The most pixels (%) two runs of unchanged code differed by: falling snow, a flickering
    /// fire. Measured, never guessed; a shot looks different only past it.
    #[serde(default)]
    noise: Option<f64>,
}

fn takes_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("takes")
}

/// Beside the Scenario's file: `fights/boss.scenario.ts` → `fights/boss.png`.
fn approved_path(project: &Project, path: &str, id: &str) -> PathBuf {
    let file = project.root().join(path);
    file.with_file_name(format!("{id}.png"))
}

fn checked_dir(project: &Project) -> PathBuf {
    project.local_dir().join("scenarios")
}

/// What Scene view's open game last showed of a Scenario (local, never committed).
fn live_path(project: &Project, id: &str) -> PathBuf {
    checked_dir(project).join(format!("{id}.live.png"))
}

#[allow(clippy::cast_precision_loss)]
fn modified_ms(path: &Path) -> Option<f64> {
    let at = std::fs::metadata(path).ok()?.modified().ok()?;
    let ms = at.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    Some(ms as f64)
}

/// The picture Scene view's open game sent once it settled on Scenario `id` (doc 29): a PNG,
/// saved as the Scenario's picture. No second copy of the game is started for it.
pub fn save_live_shot(project: &Project, index: &Index, id: &str, png: &[u8]) -> Result<()> {
    file_of(index, id)?;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(Error::Invalid(format!("the picture of {id:?} isn't a PNG")));
    }
    let to = live_path(project, id);
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(|e| mosim_project::Error::io(dir, e))?;
    }
    std::fs::write(&to, png).map_err(|e| mosim_project::Error::io(&to, e))?;
    Ok(())
}

fn trace_path(project: &Project, id: &str) -> PathBuf {
    checked_dir(project).join(format!("{id}.trace.json"))
}

fn short(text: &str) -> String {
    text.chars().take(TRACE_TEXT).collect()
}

fn texts(v: Option<&Value>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in v.and_then(Value::as_array).into_iter().flatten() {
        if let Some(t) = t.as_str().map(short).filter(|t| !t.is_empty())
            && !out.contains(&t)
        {
            out.push(t);
        }
        if out.len() >= TRACE_MAX {
            break;
        }
    }
    out
}

/// Saves what the editor's game noted while running Scenario `id` (`scenario-trace`): the config
/// values it read, the moments it played and the steps it named. Local, never committed.
pub fn save_trace(project: &Project, index: &Index, id: &str, msg: &Value) -> Result<()> {
    file_of(index, id)?;
    let steps = msg
        .get("steps")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let kind = serde_json::from_value(s.get("kind")?.clone()).ok()?;
            let label = short(s.get("label")?.as_str()?.trim());
            (!label.is_empty()).then(|| ScenarioStep {
                kind,
                label,
                details: texts(s.get("details")).into_iter().take(6).collect(),
            })
        })
        .take(40)
        .collect();
    let trace = ScenarioTrace {
        moments: texts(msg.get("moments")),
        steps,
        #[allow(clippy::cast_precision_loss)]
        at: now_ms() as f64,
    };
    fsutil::write_json(&trace_path(project, id), &trace)?;
    Ok(())
}

fn rel(project: &Project, path: &Path) -> String {
    project
        .relative(path)
        .unwrap_or_else(|| path.display().to_string())
}

/// `(id, name, path)` of every Scenario file, by id.
fn files(index: &Index) -> Result<Vec<(String, Option<String>, String)>> {
    Ok(index
        .items(&["scenario"])?
        .into_iter()
        .filter(|s| mosim_index::scenario_id(&s.item.path).is_some())
        .map(|s| (s.item.id, s.item.title, s.item.path))
        .collect())
}

/// The file of Scenario `id` (the first, when two share it).
fn file_of(index: &Index, id: &str) -> Result<String> {
    files(index)?
        .into_iter()
        .find(|(i, ..)| i == id)
        .map(|(.., path)| path)
        .ok_or_else(|| Error::NotFound(format!("Scenario {id:?}")))
}

/// What each Scenario looks like (project-relative), by id: its approved look, else its last
/// play check. Scenarios with neither are left out.
pub fn pictures(project: &Project, index: &Index) -> Result<BTreeMap<String, String>> {
    Ok(files(index)?
        .into_iter()
        .filter_map(|(id, _, path)| {
            let approved = approved_path(project, &path, &id);
            let checked = checked_dir(project).join(format!("{id}.png"));
            let pic = [approved, checked, live_path(project, &id)]
                .into_iter()
                .find(|p| p.is_file())?;
            Some((id, rel(project, &pic)))
        })
        .collect())
}

/// The link check of one Scenario file; `reach` is what its code reaches.
pub fn link_check(
    index: &Index,
    graph: &CodeGraph,
    path: &str,
    reach: &BTreeSet<String>,
) -> Result<Vec<Problem>> {
    let mut out = Vec::new();
    let problem = |message: String, path: &str, line: Option<u32>| Problem {
        message,
        path: path.to_owned(),
        line,
    };
    if !index.exports(path)?.iter().any(|n| n == "run") {
        out.push(problem("doesn't export `run`".into(), path, Some(1)));
    }
    for u in index.refs_in(path, None)? {
        let Some((kind, id)) = u.to_ref.split_once(':') else {
            continue;
        };
        if !matches!(kind, "scene" | "sound" | "texture") || id.contains('*') {
            continue;
        }
        if !index.defined(kind, id)? {
            let what = if kind == "texture" { "image" } else { kind };
            out.push(problem(
                format!("uses {what} \"{id}\", which no code defines any more"),
                path,
                u.line,
            ));
        }
    }
    for file in reach {
        if let Some(line) = graph.parse_error(file) {
            out.push(problem("doesn't parse".into(), file, Some(line)));
        }
    }
    Ok(out)
}

fn read_takes(project: &Project) -> Vec<(String, TakeFile)> {
    let mut out: Vec<(String, TakeFile)> = std::fs::read_dir(takes_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.strip_suffix(".json")?.to_owned();
            let take = fsutil::read_json::<TakeFile>(&e.path()).ok()?;
            Some((name, take))
        })
        .collect();
    out.sort_by(|a, b| b.1.at.total_cmp(&a.1.at));
    out
}

/// What the Scenario's code is now: the reached files' sizes and times, and its takes.
fn stamp(project: &Project, reach: &BTreeSet<String>, takes: &[&TakeFile]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |s: &str| {
        for b in s.bytes() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    };
    for file in reach {
        let meta = std::fs::metadata(project.root().join(file)).ok();
        let modified = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        eat(&format!(
            "{file}|{}|{modified};",
            meta.map_or(0, |m| m.len())
        ));
    }
    for t in takes {
        eat(&format!("take {};", t.at));
    }
    format!("{h:016x}")
}

/// Every Scenario with both checks, and the saved takes.
pub fn state(project: &Project, index: &Index, running: &[String]) -> Result<ScenariosState> {
    let takes = read_takes(project);
    let list = files(index)?;
    let ids: BTreeSet<&str> = list.iter().map(|(id, ..)| id.as_str()).collect();
    let graph = index.code_graph()?;
    let mut scenarios = Vec::new();
    for (id, name, path) in &list {
        let reach = graph.reach(path);
        let mut problems = link_check(index, &graph, path, &reach)?;
        // Ids are file names, so two folders can hold the same one; the game can jump to one only.
        for (_, _, other) in list.iter().filter(|(o, _, p)| o == id && p != path) {
            problems.push(Problem {
                message: format!("{other} has the same name; rename one"),
                path: path.clone(),
                line: None,
            });
        }
        let own: Vec<&TakeFile> = takes
            .iter()
            .filter(|(_, t)| t.scenario.as_deref() == Some(id))
            .map(|(_, t)| t)
            .collect();
        let checked: Option<Checked> =
            fsutil::read_json(&checked_dir(project).join(format!("{id}.json"))).ok();
        // Results saved when the game's server was down (before those were skipped) say nothing.
        let current = checked.as_ref().filter(|c| {
            let down = !c.problems.is_empty() && c.problems.iter().all(|p| unreachable(p));
            !down && stamp(project, &reach, &own) == c.stamp
        });
        let shot = checked_dir(project).join(format!("{id}.png"));
        let approved = approved_path(project, path, id);
        let picture = [live_path(project, id), approved.clone(), shot.clone()]
            .into_iter()
            .find(|p| p.is_file());
        // What its file lets the user change (a chapter shares its file's).
        let file_id = mosim_index::scenario_id(path);
        let meta = std::fs::read_to_string(project.root().join(path))
            .ok()
            .zip(mosim_index::Lang::from_path(path))
            .map(|(text, lang)| mosim_index::scenario_meta(lang, &text))
            .unwrap_or_default();
        let events = meta
            .events
            .into_iter()
            .map(|(key, name, inputs)| ScenarioEvent {
                id: format!("{}:{key}", file_id.as_deref().unwrap_or(id)),
                name: name.unwrap_or(key),
                inputs,
            })
            .collect();
        scenarios.push(Scenario {
            id: id.clone(),
            name: name.clone(),
            path: path.clone(),
            group: mosim_index::scenario_group(path),
            chapter_of: file_id.filter(|file| file != id),
            link: if problems.is_empty() {
                LinkStatus::Ok
            } else {
                LinkStatus::Broken
            },
            problems,
            play: current
                .and_then(|c| c.status)
                .unwrap_or(PlayStatus::NotChecked),
            play_problems: current.map(|c| c.problems.clone()).unwrap_or_default(),
            diff: current.and_then(|c| c.diff),
            noise: checked.as_ref().and_then(|c| c.noise),
            shot: (current.is_some() && shot.is_file()).then(|| rel(project, &shot)),
            picture: picture.as_ref().map(|p| rel(project, p)),
            picture_at: picture.as_deref().and_then(modified_ms),
            approved: approved.is_file().then(|| rel(project, &approved)),
            checked: checked.as_ref().map(|c| c.at),
            modified: modified_ms(&project.root().join(path)),
            takes: takes
                .iter()
                .filter(|(_, t)| t.scenario.as_deref() == Some(id))
                .map(|(n, _)| n.clone())
                .collect(),
            trace: fsutil::read_json(&trace_path(project, id)).ok(),
            inputs: meta.inputs,
            events,
        });
    }
    let takes = takes
        .into_iter()
        .map(|(tid, t)| TakeInfo {
            broken: t
                .scenario
                .as_deref()
                .filter(|s| !ids.contains(s))
                .map(|s| format!("its Scenario \"{s}\" is gone")),
            id: tid,
            scenario: t.scenario,
            name: t.name,
            ms: t.ms,
            at: t.at,
        })
        .collect();
    Ok(ScenariosState {
        scenarios,
        takes,
        running: running.to_vec(),
    })
}

/// Scenarios whose code reaches any of `changed` (project-relative paths).
pub fn affected(index: &Index, changed: &[String]) -> Result<Vec<String>> {
    let graph = index.code_graph()?;
    let mut out = Vec::new();
    for (id, _, path) in files(index)? {
        let reach = graph.reach(&path);
        if changed.iter().any(|c| reach.contains(c)) {
            out.push(id);
        }
    }
    Ok(out)
}

/// Scenarios a task's touches reach: for briefs ("keep these working").
pub fn reaching(index: &Index, touches: &[String]) -> Result<Vec<(String, String)>> {
    let graph = index.code_graph()?;
    let mut out = Vec::new();
    for (id, _, path) in files(index)? {
        let reach = graph.reach(&path);
        if touches.iter().any(|t| reach.contains(t)) {
            out.push((id, path));
        }
    }
    Ok(out)
}

/// Scenarios that show one of the game's own content files (`/src/ui/shop.screen.json`, doc 30):
/// the one the file names in `see` first, then those whose code reaches a file that loads it,
/// directly or through a screen or actor that uses it.
pub fn showing(project: &Project, index: &Index, file: &str) -> Result<Vec<String>> {
    let rel = file.trim_start_matches('/');
    let mut out = Vec::new();
    let known: BTreeSet<String> = files(index)?.into_iter().map(|(id, ..)| id).collect();
    let see = fsutil::read_json::<Value>(&project.root().join(rel))
        .ok()
        .and_then(|v| v.get("see")?.as_str().map(str::to_owned));
    if let Some(see) = see.filter(|s| known.contains(s)) {
        out.push(see);
    }
    let Some(key) = mosim_project::classify_owned(rel).and_then(|f| {
        let kind = match f.kind {
            mosim_project::ContentKind::Layout => "ui",
            mosim_project::ContentKind::Actor => "actor",
            mosim_project::ContentKind::Feel => "moment",
            _ => return None,
        };
        Some(format!("{kind}:{}", f.id?))
    }) else {
        return Ok(out);
    };
    let mut code = Vec::new();
    let mut seen = BTreeSet::new();
    let mut todo = vec![key];
    while let Some(key) = todo.pop() {
        if !seen.insert(key.clone()) {
            continue;
        }
        for usage in index.uses(&key)? {
            match usage.from_ref {
                Some(from) => todo.push(from),
                None => code.push(usage.path),
            }
        }
    }
    for (id, _) in reaching(index, &code)? {
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

/// Makes the last play check's shot the approved look.
pub fn approve(project: &Project, index: &Index, id: &str) -> Result<()> {
    let shot = checked_dir(project).join(format!("{id}.png"));
    if !shot.is_file() {
        return Err(Error::NotFound(format!("a play check shot of {id:?}")));
    }
    let to = approved_path(project, &file_of(index, id)?, id);
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(|e| mosim_project::Error::io(dir, e))?;
    }
    std::fs::copy(&shot, &to).map_err(|e| mosim_project::Error::io(&to, e))?;
    let path = checked_dir(project).join(format!("{id}.json"));
    if let Ok(mut c) = fsutil::read_json::<Checked>(&path) {
        // What differed from the old look was the change, not wobble.
        c.diff = Some(0.0);
        if c.status == Some(PlayStatus::LooksDifferent) {
            c.status = Some(PlayStatus::Works);
        }
        fsutil::write_json(&path, &c)?;
    }
    Ok(())
}

#[derive(Deserialize, Default)]
struct PageValue {
    #[serde(default)]
    happened: Vec<String>,
    #[serde(default)]
    missing: bool,
    /// The page reloaded while the Scenario ran (the game's code changed).
    #[serde(default)]
    reloaded: bool,
    /// What the Scenario read and played while it ran (as the editor's game sends it).
    #[serde(default)]
    trace: Option<Value>,
}

/// Runs the play check for `ids` (all Scenarios when empty), one at a time, and saves each
/// result. Fails before starting when the dev server or Chrome is missing. Blocking.
#[allow(clippy::too_many_lines)]
pub fn play_check(project: &Project, index: &Index, ids: &[String]) -> Result<Vec<String>> {
    let takes = read_takes(project);
    let list: Vec<_> = files(index)?
        .into_iter()
        .filter(|(id, ..)| ids.is_empty() || ids.contains(id))
        .collect();
    if list.is_empty() {
        return Ok(Vec::new());
    }
    // The running dev server serves the link from this copy: keep it this Mosim's.
    if !crate::runtime_pkg::state(project).wired {
        crate::runtime_pkg::ensure_link(project)?;
    }
    let device = capture::default_device(project);
    let base = capture::game_base(project)?;
    let dir = checked_dir(project);
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    let mut pages = Vec::new();
    for (id, _, _) in &list {
        let take = takes
            .iter()
            .find(|(_, t)| t.scenario.as_deref() == Some(id))
            .map(|(_, t)| t);
        let mut input = serde_json::json!({ "scenario": id, "ms": SCENARIO_MS });
        if let Some(t) = take {
            input["take"] = serde_json::to_value(t).unwrap_or_default();
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let ms = take.map_or(SCENARIO_MS, |t| t.ms.max(0.0) as u64);
        pages.push(capture::Page {
            url: capture::game_url(&base, "mosimCheck=1"),
            width: take
                .and_then(|t| t.width)
                .or(device.as_ref().map(|d| d.width))
                .unwrap_or(390.0),
            height: take
                .and_then(|t| t.height)
                .or(device.as_ref().map(|d| d.height))
                .unwrap_or(844.0),
            ready: Some("globalThis.__mosimCheck?.ready() === true".into()),
            ready_ms: READY_MS,
            start: Some(format!("globalThis.__mosimCheck.start({input})")),
            // A page that reloaded (its code changed mid-check) has no check any more.
            poll: Some(
                "globalThis.__mosimCheck ? globalThis.__mosimCheck.result() : { reloaded: true }"
                    .into(),
            ),
            timeout_ms: ms + RUN_MS,
            shot: Some(dir.join(format!("{id}.png"))),
            ..capture::Page::default()
        });
    }
    let results = capture::run(&pages, 1)?;
    let mut done = Vec::new();
    for ((id, _, path), page) in list.iter().zip(results) {
        let own: Vec<&TakeFile> = takes
            .iter()
            .filter(|(_, t)| t.scenario.as_deref() == Some(id))
            .map(|(_, t)| t)
            .collect();
        // The game's server wasn't there (it stopped mid-run): says nothing about the Scenario,
        // so its last result stays.
        if !page.ok && page.error.as_deref().is_some_and(unreachable) {
            tracing::debug!(id, "play check skipped: the game's server wasn't reachable");
            continue;
        }
        let value: PageValue = serde_json::from_value(page.value.clone()).unwrap_or_default();
        // The check links the Scenario to its knobs and moments too, so nobody has to play it
        // by hand first.
        if let Some(trace) = value.trace.as_ref().filter(|_| page.ok) {
            save_trace(project, index, id, trace)?;
        }
        let problems = page_problems(id, &page, &value, own.first().copied());
        let shot = dir.join(format!("{id}.png"));
        let approved = approved_path(project, path, id);
        let diff = (page.ok && approved.is_file() && shot.is_file())
            .then(|| pixel_diff(&approved, &shot))
            .flatten();
        let stamp = stamp(project, &index.reach(path)?, &own);
        let before: Option<Checked> = fsutil::read_json(&dir.join(format!("{id}.json"))).ok();
        let mut noise = before.as_ref().and_then(|c| c.noise);
        // Same code as the last run: whatever differs now is the Scenario's own wobble.
        if let (Some(b), Some(d)) = (&before, diff)
            && b.stamp == stamp
            && problems.is_empty()
        {
            noise = Some(noise.map_or(d, |n| n.max(d)));
        }
        let status = if !problems.is_empty() {
            PlayStatus::Broken
        } else if diff.is_some_and(|d| d > noise.unwrap_or(0.0)) {
            PlayStatus::LooksDifferent
        } else {
            PlayStatus::Works
        };
        #[allow(clippy::cast_precision_loss)]
        let checked = Checked {
            at: now_ms() as f64,
            status: Some(status),
            problems,
            diff,
            stamp,
            happened: value.happened,
            noise,
        };
        fsutil::write_json(&dir.join(format!("{id}.json")), &checked)?;
        done.push(id.clone());
    }
    Ok(done)
}

/// A page error meaning the game's dev server couldn't be reached, not that the Scenario failed.
fn unreachable(error: &str) -> bool {
    error.starts_with("can't open ")
}

/// What a play check's page found wrong: its error, the console's, and what its take had that
/// didn't happen this time.
fn page_problems(
    id: &str,
    page: &capture::Got,
    value: &PageValue,
    take: Option<&TakeFile>,
) -> Vec<String> {
    let mut problems = Vec::new();
    if !page.ok {
        let error = page.error.clone().unwrap_or_default();
        problems.push(if error == "not ready" {
            "the game didn't start in time, or runs without Mosim's link (start it from Mosim)"
                .to_owned()
        } else {
            error
        });
    } else if value.reloaded {
        problems
            .push("the game reloaded during the check (its code changed); check again".to_owned());
        return problems;
    } else if value.missing {
        problems.push(format!("the running game has no Scenario file \"{id}\""));
    }
    problems.extend(page.console.iter().map(|c| format!("error: {c}")));
    if let Some(take) = take {
        let seen: BTreeSet<&str> = value.happened.iter().map(String::as_str).collect();
        let missing: BTreeSet<&str> = take
            .happened
            .iter()
            .map(String::as_str)
            .filter(|w| !seen.contains(w))
            .collect();
        if !missing.is_empty() {
            let list: Vec<&str> = missing.into_iter().collect();
            problems.push(format!("didn't happen: {}", list.join(", ")));
        }
    }
    problems
}

/// RGBA8 pixels of a PNG.
fn rgba(path: &Path) -> Option<(u32, u32, Vec<u8>)> {
    let file = std::fs::File::open(path).ok()?;
    let mut decoder = png::Decoder::new(BufReader::new(file));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut buf).ok()?;
    let bytes = &buf[..info.buffer_size()];
    let px: Vec<u8> = match info.color_type {
        png::ColorType::Rgba => bytes.to_vec(),
        png::ColorType::Rgb => bytes
            .chunks_exact(3)
            .flat_map(|c| [c[0], c[1], c[2], 255])
            .collect(),
        png::ColorType::Grayscale => bytes.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        png::ColorType::GrayscaleAlpha => bytes
            .chunks_exact(2)
            .flat_map(|c| [c[0], c[0], c[0], c[1]])
            .collect(),
        png::ColorType::Indexed => return None,
    };
    Some((info.width, info.height, px))
}

/// The % of pixels that differ between two PNGs (100 when their sizes differ).
#[must_use]
pub fn pixel_diff(a: &Path, b: &Path) -> Option<f64> {
    let (aw, ah, ap) = rgba(a)?;
    let (bw, bh, bp) = rgba(b)?;
    if (aw, ah) != (bw, bh) {
        return Some(100.0);
    }
    let total = ap.len() / 4;
    if total == 0 {
        return Some(0.0);
    }
    let differ = ap
        .chunks_exact(4)
        .zip(bp.chunks_exact(4))
        .filter(|(x, y)| x != y)
        .count();
    #[allow(clippy::cast_precision_loss)]
    let pct = differ as f64 * 100.0 / total as f64;
    Some((pct * 100.0).round() / 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reload_mid_check_says_so_not_the_reload_noise() {
        let page = capture::Got {
            ok: true,
            value: serde_json::json!({ "reloaded": true }),
            error: None,
            console: vec!["Texture key already in use: ui".into()],
            ..capture::Got::default()
        };
        let value: PageValue = serde_json::from_value(page.value.clone()).unwrap();
        assert_eq!(
            page_problems("hotel", &page, &value, None),
            vec!["the game reloaded during the check (its code changed); check again".to_owned()]
        );
    }

    fn game() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (dir, project)
    }

    fn write(project: &Project, rel: &str, text: &str) {
        let path = project.root().join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn link_check_reads_the_scenario_and_what_it_reaches() {
        let (_dir, project) = game();
        write(
            &project,
            "src/level.ts",
            "import { hp } from './rules';\nexport class Level extends Phaser.Scene {\n  constructor() { super('Level'); }\n  preload() { this.load.audio('jump', 'j.ogg'); }\n}\n",
        );
        write(&project, "src/rules.ts", "export const hp = 3;\n");
        write(
            &project,
            "src/boss.ts",
            "export class Boss { constructor() { super('Boss'); } }\n",
        );
        write(
            &project,
            ".mosim/scenarios/pit.scenario.ts",
            "import { hp } from '../../src/rules';\nexport const name = \"The pit\";\nexport function run(game) {\n  game.scene.start('Level');\n  game.sound.play('jump');\n}\n",
        );
        write(
            &project,
            ".mosim/scenarios/levels/gone.scenario.ts",
            "export function go(game) {\n  game.scene.start('Castle');\n}\n",
        );
        let mut index = Index::open(&project).unwrap();
        index.refresh().unwrap();
        assert_eq!(
            index.reach(".mosim/scenarios/pit.scenario.ts").unwrap(),
            [
                ".mosim/scenarios/pit.scenario.ts",
                "src/level.ts",
                "src/rules.ts",
            ]
            .map(String::from)
            .into_iter()
            .collect()
        );
        let s = state(&project, &index, &[]).unwrap();
        let ids: Vec<_> = s
            .scenarios
            .iter()
            .map(|s| (s.id.as_str(), s.link))
            .collect();
        assert_eq!(ids, [("gone", LinkStatus::Broken), ("pit", LinkStatus::Ok)]);
        let pit = &s.scenarios[1];
        assert_eq!(pit.name.as_deref(), Some("The pit"));
        assert_eq!(pit.group, None);
        assert_eq!(s.scenarios[0].group.as_deref(), Some("levels"));
        assert_eq!(pit.play, PlayStatus::NotChecked);
        let gone: Vec<_> = s.scenarios[0]
            .problems
            .iter()
            .map(|p| (p.message.as_str(), p.line))
            .collect();
        assert_eq!(
            gone,
            [
                ("doesn't export `run`", Some(1)),
                (
                    "uses scene \"Castle\", which no code defines any more",
                    Some(2)
                )
            ]
        );
        assert_eq!(affected(&index, &["src/rules.ts".into()]).unwrap(), ["pit"]);
        assert_eq!(
            affected(&index, &["src/boss.ts".into()]).unwrap(),
            Vec::<String>::new()
        );

        // A file it reaches stops parsing: broken, at the line.
        write(&project, "src/rules.ts", "export const hp = (3;\n");
        index.refresh().unwrap();
        let pit = state(&project, &index, &[]).unwrap().scenarios.remove(1);
        assert_eq!(pit.link, LinkStatus::Broken);
        assert_eq!(pit.problems[0].path, "src/rules.ts");
        assert_eq!(pit.problems[0].message, "doesn't parse");

        // The same id in two folders: both are broken.
        write(&project, "src/rules.ts", "export const hp = 3;\n");
        write(
            &project,
            ".mosim/scenarios/levels/pit.scenario.ts",
            "export function run() {}\n",
        );
        // A Scenario left in the game's own code isn't one.
        write(
            &project,
            "src/old.scenario.ts",
            "export function run() {}\n",
        );
        index.refresh().unwrap();
        let s = state(&project, &index, &[]).unwrap();
        let twins: Vec<_> = s
            .scenarios
            .iter()
            .filter(|s| s.id == "pit")
            .map(|s| s.problems[0].message.as_str())
            .collect();
        assert_eq!(twins.len(), 2);
        assert!(
            twins
                .iter()
                .all(|m| m.ends_with("has the same name; rename one"))
        );
        assert!(s.scenarios.iter().all(|s| s.id != "old"));
    }

    #[test]
    fn measures_pixel_differences() {
        let dir = tempfile::tempdir().unwrap();
        let png = |name: &str, px: &[u8]| {
            let path = dir.path().join(name);
            let file = std::fs::File::create(&path).unwrap();
            let mut enc = png::Encoder::new(std::io::BufWriter::new(file), 2, 1);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().unwrap().write_image_data(px).unwrap();
            path
        };
        let a = png("a.png", &[0, 0, 0, 255, 9, 9, 9, 255]);
        let b = png("b.png", &[0, 0, 0, 255, 9, 9, 8, 255]);
        assert_eq!(pixel_diff(&a, &a), Some(0.0));
        assert_eq!(pixel_diff(&a, &b), Some(50.0));
    }
}
