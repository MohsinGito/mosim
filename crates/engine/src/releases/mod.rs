//! Releases (plan doc 23): the roadmap and the releases it orders, each with its features, tasks
//! and log, for the Roadmap and Releases views and the `mosim task` commands.
//!
//! - `.mosim/roadmap.json`: phases (name, gate lines, decision) and the release order;
//! - `.mosim/releases/<id>/release.md`: one release (goal, exit lines, features, notes);
//! - `.mosim/releases/<id>/tasks/<task>.md`: one task, one agent session's work;
//! - `.mosim/releases/<id>/log.md`: one line per accepted task.
//!
//! This module reads them into [`ReleasesState`]; [`edit`] writes them (keeping files readable and
//! their frontmatter comments in place).

pub mod dag;
pub mod edit;
pub mod trace;

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::Result;
use crate::util::{now_ms, parse_frontmatter, split_frontmatter};

// ---------------------------------------------------------------------------------------------
// Roadmap

/// The user's call at a phase gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum GateChoice {
    /// On to the next phase.
    Go,
    /// One more release in this phase.
    Extend,
    /// The game is parked.
    Stop,
}

impl GateChoice {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Go => "go",
            Self::Extend => "extend",
            Self::Stop => "stop",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct GateDecision {
    pub choice: GateChoice,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Where the whole game stands: Prototype, MVP, Soft launch… Ends at a gate the user signs off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct Phase {
    pub id: String,
    pub name: String,
    /// Exit lines, from the docs or the user (Mosim never fills numbers itself).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gate: Vec<ChecklistItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<GateDecision>,
}

/// `.mosim/roadmap.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, optional_fields)]
pub struct Roadmap {
    pub phases: Vec<Phase>,
    /// Release ids in order.
    pub releases: Vec<String>,
    /// When the user accepted the plan (ms since the epoch).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted: Option<f64>,
}

/// The roadmap; empty when there is none yet.
pub fn load_roadmap(project: &Project) -> Result<Roadmap> {
    let path = project.roadmap_path();
    if !path.is_file() {
        return Ok(Roadmap::default());
    }
    Ok(fsutil::read_json(&path)?)
}

// ---------------------------------------------------------------------------------------------
// Releases

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ReleaseStatus {
    /// On the roadmap; no tasks yet (or not started).
    #[default]
    Planned,
    /// Its plan session runs, or its tasks wait for the user's Build.
    Planning,
    /// The Board runs its tasks.
    Building,
    /// Tasks done; exit lines, play, ship.
    Shipping,
    Shipped,
}

impl ReleaseStatus {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Planned => "planned",
            Self::Planning => "planning",
            Self::Building => "building",
            Self::Shipping => "shipping",
            Self::Shipped => "shipped",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "planned" => Self::Planned,
            "planning" => Self::Planning,
            "building" => Self::Building,
            "shipping" => Self::Shipping,
            "shipped" => Self::Shipped,
            _ => return None,
        })
    }
}

/// `client`: a new build, store review. `content`: configs and content only, no reinstall.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ReleaseKind {
    #[default]
    Client,
    Content,
}

impl ReleaseKind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Client => "client",
            Self::Content => "content",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum FeatureStatus {
    #[default]
    Todo,
    Building,
    Done,
}

/// One thing the player notices: a `### <id> · <title>` block under `## Features`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Feature {
    pub id: String,
    pub title: String,
    pub why: String,
    /// Docs it comes from (`gdd/retention`).
    pub docs: Vec<String>,
    /// Design board frames it builds (`home, battle`): the Journey shows it under their chapter.
    pub board: Vec<String>,
    /// From its tasks: done when they all are.
    pub status: FeatureStatus,
    pub tasks: u32,
    pub done: u32,
    /// What the user thinks about it (`- 2026-11-20 · you: text` lines in its block); every
    /// task of the feature reads them.
    pub comments: Vec<TaskComment>,
}

/// One planned drop to testers or players.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Release {
    pub id: String,
    pub version: String,
    pub name: String,
    pub phase: Option<String>,
    pub kind: ReleaseKind,
    pub status: ReleaseStatus,
    /// The player question it answers.
    pub goal: String,
    /// What must be true to ship.
    pub exit: Vec<ChecklistItem>,
    pub features: Vec<Feature>,
    pub notes: String,
    /// The day it shipped.
    pub shipped: Option<String>,
    /// The reskin it builds (`.mosim/skins/<id>/`, doc 28).
    pub skin: Option<String>,
    pub tasks: Vec<Task>,
    /// `log.md`: one line per accepted task.
    pub log: Vec<String>,
    /// Spend of its tasks, in US dollars.
    pub cost: f64,
    pub path: String,
    /// The plan board above its tasks (`plan/`): what the user and the agent drew and wrote.
    pub plan: crate::board::Board,
}

impl Release {
    /// Its doc says what it is: a goal, features or notes are written.
    #[must_use]
    pub fn has_doc(&self) -> bool {
        !self.goal.trim().is_empty() || !self.features.is_empty() || !self.notes.trim().is_empty()
    }
}

#[derive(Debug, Default, Deserialize)]
struct ReleaseFrontmatter {
    id: Option<String>,
    version: Option<serde_norway::Value>,
    name: Option<String>,
    phase: Option<String>,
    #[serde(default)]
    kind: ReleaseKind,
    status: Option<String>,
    shipped: Option<String>,
    skin: Option<String>,
}

/// `0.3` / `0.3.1` → `v0-3` / `v0-3-1`. `None` when it isn't a version.
#[must_use]
pub fn release_id(version: &str) -> Option<String> {
    let parts = version_parts(version)?;
    Some(format!(
        "v{}",
        parts
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join("-")
    ))
}

/// `0.3.1` → `[0, 3, 1]`. Two or three numbers.
#[must_use]
pub fn version_parts(version: &str) -> Option<Vec<u32>> {
    let v = version.trim().trim_start_matches('v');
    let parts: Option<Vec<u32>> = v.split(['.', '-']).map(|p| p.parse().ok()).collect();
    parts.filter(|p| (2..=3).contains(&p.len()))
}

/// A quoted version. An unquoted `0.10` reads as the number 0.1, so numbers fall back to the
/// folder's id.
fn yaml_string(v: &serde_norway::Value) -> Option<String> {
    match v {
        serde_norway::Value::String(s) => Some(s.clone()),
        _ => None,
    }
}

/// A comma list, backticks trimmed (`a, b` gives `["a", "b"]`).
fn list(text: &str) -> Vec<String> {
    text.split(',')
        .map(|d| d.trim().trim_matches('`').to_owned())
        .filter(|d| !d.is_empty())
        .collect()
}

fn features(body: &str) -> Vec<Feature> {
    let mut out: Vec<Feature> = Vec::new();
    for line in section(body, "Features").lines() {
        let l = line.trim();
        if let Some(head) = l.strip_prefix("### ") {
            let (id, title) = head
                .split_once(" · ")
                .map_or((head.trim(), head.trim()), |(i, t)| (i.trim(), t.trim()));
            out.push(Feature {
                id: id.to_owned(),
                title: title.to_owned(),
                why: String::new(),
                docs: Vec::new(),
                board: Vec::new(),
                status: FeatureStatus::Todo,
                tasks: 0,
                done: 0,
                comments: Vec::new(),
            });
            continue;
        }
        let Some(f) = out.last_mut() else { continue };
        if l.is_empty() {
            continue;
        }
        if let Some(c) = comment_line(l) {
            f.comments.push(c);
            continue;
        }
        let lower = l.to_ascii_lowercase();
        if lower.starts_with("docs:") {
            f.docs = list(&l[5..]);
        } else if lower.starts_with("board:") {
            f.board = list(&l[6..]);
        } else {
            let text = if lower.starts_with("why:") {
                &l[4..]
            } else {
                l
            };
            if !f.why.is_empty() {
                f.why.push(' ');
            }
            f.why.push_str(text.trim());
        }
    }
    out
}

/// Parses one `release.md`. Tasks, log and cost are filled by [`load_release`].
#[must_use]
pub fn parse_release(dir_id: &str, text: &str, path: String) -> Release {
    let (fm, body) = parse_frontmatter::<ReleaseFrontmatter>(text)
        .unwrap_or_else(|_| (ReleaseFrontmatter::default(), split_frontmatter(text).1));
    let version = fm
        .version
        .as_ref()
        .and_then(yaml_string)
        .unwrap_or_else(|| dir_id.trim_start_matches('v').replace('-', "."));
    Release {
        id: fm.id.unwrap_or_else(|| dir_id.to_owned()),
        name: fm.name.unwrap_or_else(|| version.clone()),
        version,
        phase: fm.phase.filter(|p| !p.trim().is_empty()),
        kind: fm.kind,
        status: fm
            .status
            .as_deref()
            .and_then(ReleaseStatus::parse)
            .unwrap_or_default(),
        goal: section(body, "Goal").to_owned(),
        exit: section(body, "Exit lines")
            .lines()
            .filter_map(parse_item)
            .collect(),
        features: features(body),
        notes: section(body, "Notes").to_owned(),
        shipped: fm.shipped,
        skin: fm.skin.filter(|s| !s.trim().is_empty()),
        tasks: Vec::new(),
        log: Vec::new(),
        cost: 0.0,
        path,
        plan: crate::board::Board::default(),
    }
}

/// Release `id`'s plan board (`plan/`, a [`crate::board`]).
pub fn plan_dir(project: &Project, id: &str) -> Result<PathBuf> {
    Ok(release_dir(project, id)?.join("plan"))
}

/// The folder of release `id`, refusing ids that would leave `releases/`.
pub fn release_dir(project: &Project, id: &str) -> Result<PathBuf> {
    if version_parts(id.trim_start_matches('v')).is_none() || !id.starts_with('v') {
        return Err(crate::Error::Invalid(format!(
            "bad release id {id:?} (use the version with dashes: v0-3)"
        )));
    }
    Ok(project.releases_dir().join(id))
}

/// `log.md`'s lines (`- …`).
#[must_use]
pub fn load_log(project: &Project, id: &str) -> Vec<String> {
    let Ok(dir) = release_dir(project, id) else {
        return Vec::new();
    };
    std::fs::read_to_string(dir.join("log.md"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.trim().strip_prefix("- "))
        .map(|l| l.trim().to_owned())
        .filter(|l| !l.is_empty())
        .collect()
}

/// One release with its tasks and log.
pub fn load_release(project: &Project, id: &str) -> Result<Release> {
    let dir = release_dir(project, id)?;
    let path = dir.join("release.md");
    let text = std::fs::read_to_string(&path)
        .map_err(|_| crate::Error::NotFound(format!("release {id}")))?;
    let mut release = parse_release(id, &text, project.relative(&path).unwrap_or_default());
    id.clone_into(&mut release.id);
    release.tasks = load_tasks_in(project, id);
    fill(&mut release);
    release.log = load_log(project, id);
    release.plan = crate::board::load(project.root(), &plan_dir(project, id)?);
    Ok(release)
}

/// Feature progress and cost from the release's tasks.
fn fill(release: &mut Release) {
    for f in &mut release.features {
        let mine: Vec<&Task> = release
            .tasks
            .iter()
            .filter(|t| t.feature.as_deref() == Some(f.id.as_str()))
            .collect();
        f.tasks = u32::try_from(mine.len()).unwrap_or(u32::MAX);
        f.done = u32::try_from(mine.iter().filter(|t| t.status == TaskStatus::Done).count())
            .unwrap_or(u32::MAX);
        f.status = if f.tasks > 0 && f.done == f.tasks {
            FeatureStatus::Done
        } else if mine.iter().any(|t| t.status != TaskStatus::Todo) {
            FeatureStatus::Building
        } else {
            FeatureStatus::Todo
        };
    }
    release.cost = release
        .tasks
        .iter()
        .filter_map(|t| t.cost)
        .fold(0.0, |a, b| a + b);
}

/// Release ids on disk (folders with a `release.md`).
#[must_use]
pub fn release_ids(project: &Project) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(project.releases_dir()) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|e| e.path().join("release.md").is_file())
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|id| release_dir(project, id).is_ok())
        .collect()
}

/// Every release in roadmap order; ones the roadmap doesn't list follow by version.
#[must_use]
pub fn load_releases(project: &Project, roadmap: &Roadmap) -> Vec<Release> {
    let mut out: Vec<Release> = release_ids(project)
        .iter()
        .filter_map(|id| load_release(project, id).ok())
        .collect();
    sort_releases(&mut out, roadmap);
    out
}

fn sort_releases(releases: &mut [Release], roadmap: &Roadmap) {
    releases.sort_by(|a, b| {
        let pos = |id: &str| roadmap.releases.iter().position(|r| r == id);
        match (pos(&a.id), pos(&b.id)) {
            (Some(x), Some(y)) => x.cmp(&y),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => version_parts(&a.version).cmp(&version_parts(&b.version)),
        }
    });
}

/// The release being worked on: the first planning, building or shipping one, else the first
/// not shipped.
#[must_use]
pub fn current(releases: &[Release]) -> Option<&Release> {
    releases
        .iter()
        .find(|r| {
            matches!(
                r.status,
                ReleaseStatus::Planning | ReleaseStatus::Building | ReleaseStatus::Shipping
            )
        })
        .or_else(|| releases.iter().find(|r| r.status != ReleaseStatus::Shipped))
}

// ---------------------------------------------------------------------------------------------
// Tasks

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, PartialOrd, Ord, Serialize, Deserialize, TS,
)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum TaskStatus {
    #[default]
    Todo,
    Building,
    Review,
    Done,
}

impl TaskStatus {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::Building => "building",
            Self::Review => "review",
            Self::Done => "done",
        }
    }

    /// Parses `todo`, `building`, `review`, `done` (and the old Board's `idea`/`next`).
    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "todo" | "to do" | "idea" | "ideas" | "next" => Self::Todo,
            "building" | "build" => Self::Building,
            "review" => Self::Review,
            "done" => Self::Done,
            _ => return None,
        })
    }
}

impl<'de> Deserialize<'de> for TaskStatusField {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Ok(Self(TaskStatus::parse(&s).unwrap_or_default()))
    }
}

/// A frontmatter `status` that also reads the old Board's words.
#[derive(Debug, Default)]
struct TaskStatusField(TaskStatus);

/// One checklist line: `- [x] text · done when: check · evidence: what proved it`.
///
/// A line that starts with a section tag (`- [ ] [art] Hero painting and parts`) is made in that
/// section's tab: the tab lists it as a request until it is ticked, and an agent there can make it
/// and tick it. Nothing else changes: the build session sees it like any other item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ChecklistItem {
    pub text: String,
    /// The section that makes it (`art`, `animation`, `feel`, `ui`), from `[art]`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub section: Option<String>,
    #[serde(default)]
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_when: Option<String>,
    /// What the tick was proved with (`mosim task tick … --evidence`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
    /// A tagged item's small SVG sketch, the markup of `tasks/<task>/<n>.svg` beside the task
    /// file (at most [`SKETCH_MAX`] bytes): the planner draws it so the tab's request card shows
    /// what is asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sketch: Option<String>,
    /// A tagged item's full request, the markdown of `tasks/<task>/<n>.md` beside its sketch (at
    /// most [`BRIEF_MAX`] bytes), without its `## References`: the one line is the card, this is
    /// what the tab's agent makes from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub brief: Option<String>,
    /// What the brief's `## References` lists: project-relative files (a folder as the images in
    /// it) and refs (`art:ui/dialogue`), each with its note.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<ItemReference>>")]
    pub references: Vec<ItemReference>,
    /// What the request's agents made for it (`art:hero`, `character:hero`), from
    /// `tasks/<task>/<n>.json`: it stays in the request, out of its tab, until approved.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub made: Vec<String>,
    /// The user approved what was made: it lands in its tab.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub approved: bool,
}

/// One reference of a request's brief: `- reference/x/preview.png — the dialog's layout`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ItemReference {
    /// A project-relative file, or a ref (`art:ui/dialogue`).
    pub at: String,
    /// What to take from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
}

/// A comment left on a task (`## Comments`: `- 2026-11-07 · you: text`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskComment {
    pub date: String,
    pub author: String,
    pub text: String,
}

/// Something only the user can fix that holds part of a task back (`## Blocked`:
/// `- what's missing · fix: what the user does · suggest: the agent's answer`). The agent records
/// it and carries on; the Board lists it under Blocked until the user fixes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Blocker {
    pub text: String,
    pub fix: Option<String>,
    /// For a decision: the answer the agent would pick and what it is based on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suggest: Option<String>,
}

impl Blocker {
    /// Its `## Blocked` line.
    #[must_use]
    pub fn line(&self) -> String {
        let mut line = format!("- {}", self.text);
        if let Some(f) = &self.fix {
            let _ = write!(line, " · fix: {f}");
        }
        if let Some(s) = &self.suggest {
            let _ = write!(line, " · suggest: {s}");
        }
        line
    }
}

fn blockers(body: &str) -> Vec<Blocker> {
    section(body, "Blocked")
        .lines()
        .filter_map(|l| {
            let l = l.trim().strip_prefix("- ")?.trim();
            let (l, suggest) = match l.rsplit_once(" · suggest: ") {
                Some((t, s)) => (
                    t.trim(),
                    Some(s.trim().to_owned()).filter(|s| !s.is_empty()),
                ),
                None => (l, None),
            };
            let (text, fix) = match l.rsplit_once(" · fix: ") {
                Some((t, f)) => (
                    t.trim(),
                    Some(f.trim().to_owned()).filter(|f| !f.is_empty()),
                ),
                None => (l, None),
            };
            (!text.is_empty()).then(|| Blocker {
                text: text.to_owned(),
                fix,
                suggest,
            })
        })
        .collect()
}

/// One task file, parsed: one job one agent session finishes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Task {
    pub id: String,
    pub title: String,
    /// Just an icon: feature, polish, fix, content, art, tech.
    pub kind: String,
    /// The release it belongs to (its folder).
    pub release: String,
    /// The feature it builds (a `### id` in `release.md`).
    pub feature: Option<String>,
    /// Tasks that must be built (review or done) first.
    pub after: Vec<String>,
    pub status: TaskStatus,
    /// Actual cost in US dollars (Mosim-owned).
    pub cost: Option<f64>,
    /// Content refs it changes (`ui:daily`); tasks side by side never share one.
    pub touches: Vec<String>,
    /// The plan board items it was made from (`from: boss-frame, coins-note`): its build reads them.
    pub from: Vec<String>,
    /// The directions the work touches (`directions: [feel, vfx]`): their skills are named in the
    /// build's brief.
    pub directions: Vec<String>,
    /// The exact recipes it builds (`recipes: [feel/run-attack]`), when the game has them.
    pub recipes: Vec<String>,
    pub why: String,
    pub checklist: Vec<ChecklistItem>,
    pub notes: String,
    pub comments: Vec<TaskComment>,
    /// What only the user can fix; while any is open the task sits in the Board's Blocked list.
    pub blocked: Vec<Blocker>,
    /// Position in To do (lower first); the Board runs To do top to bottom.
    pub order: Option<f64>,
    /// Agent sessions that worked on it (Mosim-owned).
    pub sessions: Vec<String>,
    /// The pipeline step it is in (`build`, `checks`, `nudge`, `blocked`, `stopped`, `failed`).
    pub step: Option<String>,
    /// Checks still failed after the nudges: the task waits for the user.
    pub needs_you: bool,
    /// Done-card items switched off for this task.
    pub done_off: Vec<String>,
    /// The last trace report (doc 25 Part G): what in the running game is hand-editable.
    pub trace: Option<trace::TraceReport>,
    pub path: String,
}

impl Task {
    #[must_use]
    pub fn ticked(&self) -> usize {
        self.checklist.iter().filter(|c| c.done).count()
    }
}

/// A list in a task's frontmatter, written as a YAML list or as one line of words
/// (`from: boss-frame, coins-note`): agents write both, and one shape mustn't make the whole
/// task unreadable.
fn list_or_words<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Shape {
        List(Vec<String>),
        Line(String),
        Empty(()),
    }
    Ok(match Shape::deserialize(d)? {
        Shape::List(list) => list,
        Shape::Line(line) => line
            .split([',', ' '])
            .map(str::trim)
            .filter(|w| !w.is_empty())
            .map(str::to_owned)
            .collect(),
        Shape::Empty(()) => Vec::new(),
    })
}

#[derive(Debug, Default, Deserialize)]
struct TaskFrontmatter {
    id: Option<String>,
    title: Option<String>,
    kind: Option<String>,
    feature: Option<String>,
    #[serde(default, deserialize_with = "list_or_words")]
    after: Vec<String>,
    #[serde(default)]
    status: TaskStatusField,
    cost: Option<f64>,
    #[serde(default, deserialize_with = "list_or_words")]
    touches: Vec<String>,
    #[serde(default, deserialize_with = "list_or_words")]
    from: Vec<String>,
    #[serde(default, deserialize_with = "list_or_words")]
    directions: Vec<String>,
    #[serde(default, deserialize_with = "list_or_words")]
    recipes: Vec<String>,
    order: Option<f64>,
    #[serde(default)]
    sessions: Vec<String>,
    step: Option<String>,
    #[serde(default, rename = "needs-you", alias = "escalated")]
    needs_you: bool,
    #[serde(default)]
    done_off: Vec<String>,
}

/// The text of `## heading` up to the next `## `, trimmed.
pub(crate) fn section<'a>(body: &'a str, heading: &str) -> &'a str {
    let marker = format!("## {heading}");
    let Some(start) = body
        .match_indices(&marker)
        .find(|(i, _)| {
            (*i == 0 || body.as_bytes()[i - 1] == b'\n')
                && body[i + marker.len()..]
                    .chars()
                    .next()
                    .is_none_or(|c| c == '\n' || c == ' ' || c == '\r')
        })
        .map(|(i, _)| i)
    else {
        return "";
    };
    let rest = &body[start + marker.len()..];
    // Skip the rest of the heading line (`## Checklist (draft)`).
    let rest = rest.find('\n').map_or("", |n| &rest[n..]);
    let end = rest.find("\n## ").unwrap_or(rest.len());
    rest[..end].trim()
}

/// Parses a checklist line. `None` when it isn't one.
#[must_use]
pub fn parse_item(line: &str) -> Option<ChecklistItem> {
    let l = line.trim();
    let (done, rest) = if let Some(r) = l.strip_prefix("- [x]").or_else(|| l.strip_prefix("- [X]"))
    {
        (true, r)
    } else {
        (false, l.strip_prefix("- [ ]")?)
    };
    let (rest, evidence) = match rest.rsplit_once("evidence:") {
        Some((r, e)) => (
            r.trim().trim_end_matches('·').trim(),
            Some(e.trim().to_owned()),
        ),
        None => (rest.trim(), None),
    };
    let (text, done_when) = match rest.split_once("done when:") {
        Some((t, w)) => (
            t.trim().trim_end_matches('·').trim(),
            Some(w.trim().to_owned()),
        ),
        None => (rest.trim(), None),
    };
    let (section, text) = section_tag(text);
    Some(ChecklistItem {
        text: text.to_owned(),
        section,
        done,
        done_when: done_when.filter(|w| !w.is_empty()),
        evidence: evidence.filter(|e| !e.is_empty()),
        sketch: None,
        brief: None,
        references: Vec::new(),
        made: Vec::new(),
        approved: false,
    })
}

/// `[art] Hero painting` → `(Some("art"), "Hero painting")`. Only a lowercase id counts as a tag.
fn section_tag(text: &str) -> (Option<String>, &str) {
    if let Some(rest) = text.strip_prefix('[')
        && let Some((tag, after)) = rest.split_once(']')
        && !tag.is_empty()
        && tag
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return (Some(tag.to_owned()), after.trim());
    }
    (None, text)
}

/// Writes a checklist item back as one line.
#[must_use]
pub fn format_item(item: &ChecklistItem) -> String {
    let mut out = format!("- [{}] ", if item.done { "x" } else { " " });
    if let Some(s) = &item.section {
        let _ = write!(out, "[{s}] ");
    }
    out.push_str(&item.text);
    if let Some(w) = &item.done_when {
        out.push_str(" · done when: ");
        out.push_str(w);
    }
    if let Some(e) = &item.evidence {
        out.push_str(" · evidence: ");
        out.push_str(e);
    }
    out
}

/// One `- 2026-11-07 · you: text` line.
pub(crate) fn comment_line(line: &str) -> Option<TaskComment> {
    let l = line.trim().strip_prefix("- ")?;
    let (date, rest) = l.split_once(" · ")?;
    let (author, text) = rest.split_once(": ").unwrap_or(("you", rest));
    Some(TaskComment {
        date: date.trim().to_owned(),
        author: author.trim().to_owned(),
        text: text.trim().to_owned(),
    })
}

fn comments(body: &str) -> Vec<TaskComment> {
    section(body, "Comments")
        .lines()
        .filter_map(comment_line)
        .collect()
}

/// Parses one task file of release `release`.
#[must_use]
pub fn parse_task(file_id: &str, release: &str, text: &str, path: String) -> Task {
    let (fm, body) = parse_frontmatter::<TaskFrontmatter>(text)
        .unwrap_or_else(|_| (TaskFrontmatter::default(), split_frontmatter(text).1));
    Task {
        id: fm.id.unwrap_or_else(|| file_id.to_owned()),
        title: fm.title.unwrap_or_else(|| file_id.to_owned()),
        kind: fm.kind.unwrap_or_else(|| "feature".to_owned()),
        release: release.to_owned(),
        feature: fm.feature.filter(|f| !f.trim().is_empty()),
        after: fm.after,
        status: fm.status.0,
        cost: fm.cost,
        touches: fm.touches,
        from: fm.from,
        directions: fm.directions,
        recipes: fm.recipes,
        why: section(body, "Why").to_owned(),
        checklist: section(body, "Checklist")
            .lines()
            .filter_map(parse_item)
            .collect(),
        notes: section(body, "Notes").to_owned(),
        comments: comments(body),
        blocked: blockers(body),
        order: fm.order,
        sessions: fm.sessions,
        step: fm.step,
        needs_you: fm.needs_you,
        done_off: fm.done_off,
        trace: None,
        path,
    }
}

/// Where a task's local files (its trace report) go.
#[must_use]
pub fn shots_dir(project: &Project, task: &str) -> PathBuf {
    project.local_dir().join("shots").join(task)
}

/// Where item `n`'s sketch of the task at `path` goes: `tasks/<task>/<n>.svg`.
#[must_use]
pub fn sketch_path(task_path: &Path, n: usize) -> PathBuf {
    task_path.with_extension("").join(format!("{n}.svg"))
}

/// The largest sketch a request card shows: a small drawing, not a painting.
pub const SKETCH_MAX: u64 = 12 * 1024;

/// Where item `n`'s full request of the task at `path` goes: `tasks/<task>/<n>.md`.
#[must_use]
pub fn brief_path(task_path: &Path, n: usize) -> PathBuf {
    task_path.with_extension("").join(format!("{n}.md"))
}

/// The largest brief read: a full request, not a document.
pub const BRIEF_MAX: u64 = 32 * 1024;

/// Where item `n`'s made things and approval go: `tasks/<task>/<n>.json`.
#[must_use]
pub fn made_path(task_path: &Path, n: usize) -> PathBuf {
    task_path.with_extension("").join(format!("{n}.json"))
}

/// `tasks/<task>/<n>.json`: what a request's agents made for it, and whether the user approved.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MadeState {
    pub made: Vec<String>,
    pub approved: bool,
}

/// Images a folder reference opens as, at most.
const FOLDER_IMAGES: usize = 12;

/// Fills the tagged items' sketches and briefs that exist beside the task file.
fn fill_requests(project: &Project, task: &mut Task, path: &Path) {
    let small = |file: &Path, max: u64| {
        std::fs::metadata(file).is_ok_and(|m| m.is_file() && m.len() <= max)
    };
    for (i, item) in task.checklist.iter_mut().enumerate() {
        if item.section.is_none() {
            continue;
        }
        let file = sketch_path(path, i + 1);
        if small(&file, SKETCH_MAX) {
            item.sketch = std::fs::read_to_string(&file).ok();
        }
        let file = brief_path(path, i + 1);
        if small(&file, BRIEF_MAX)
            && let Ok(text) = std::fs::read_to_string(&file)
        {
            let (brief, refs) = split_brief(&text);
            item.brief = (!brief.is_empty()).then(|| brief.to_owned());
            item.references = refs
                .into_iter()
                .flat_map(|(at, note)| resolve_reference(project, at, note))
                .collect();
        }
        if let Ok(state) = fsutil::read_json::<MadeState>(&made_path(path, i + 1)) {
            item.made = state.made;
            item.approved = state.approved;
        }
    }
}

/// A brief's body and its `## References` lines (`- path — note`).
fn split_brief(text: &str) -> (&str, Vec<(&str, Option<&str>)>) {
    let text = split_frontmatter(text).1;
    let Some(start) = text
        .match_indices("## References")
        .find(|(i, _)| *i == 0 || text[..*i].ends_with('\n'))
        .map(|(i, _)| i)
    else {
        return (text.trim(), Vec::new());
    };
    let rest = text[start..].split_once('\n').map_or("", |(_, r)| r);
    let end = rest.find("\n## ").unwrap_or(rest.len());
    let refs = rest[..end]
        .lines()
        .filter_map(|l| {
            let l = l
                .trim()
                .strip_prefix("- ")
                .or_else(|| l.trim().strip_prefix("* "))?;
            let (at, note) = match l.split_once(" — ").or_else(|| l.split_once(" - ")) {
                Some((a, n)) => (a, Some(n.trim()).filter(|n| !n.is_empty())),
                None => (l, None),
            };
            let at = at.trim().trim_matches('`').trim();
            (!at.is_empty()).then_some((at, note))
        })
        .collect();
    let after = rest.get(end..).unwrap_or("").trim();
    let body = text[..start].trim();
    // Anything after the references (another `##`) stays part of the brief.
    if after.is_empty() {
        (body, refs)
    } else {
        (text.trim(), refs)
    }
}

fn is_image(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        matches!(
            e.to_ascii_lowercase().as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg"
        )
    })
}

/// A reference as files the UI can show: a ref stays as is; a path (from the project root or
/// `.mosim/`) is its file, or a folder's images (a few levels down, `preview.png` first).
fn resolve_reference(project: &Project, at: &str, note: Option<&str>) -> Vec<ItemReference> {
    let reference = |at: String| ItemReference {
        at,
        note: note.map(str::to_owned),
    };
    let is_ref = at
        .split_once(':')
        .is_some_and(|(k, _)| !k.is_empty() && k.chars().all(|c| c.is_ascii_lowercase()));
    if is_ref {
        return vec![reference(at.to_owned())];
    }
    let rel = at.trim_start_matches("./");
    let inside = !rel.starts_with('/') && !rel.split(['/', '\\']).any(|c| c == "..");
    let Some(full) = [project.root().join(rel), project.meta_dir().join(rel)]
        .into_iter()
        .find(|p| inside && p.exists())
    else {
        return vec![reference(at.to_owned())];
    };
    if full.is_file() {
        return vec![reference(
            project.relative(&full).unwrap_or_else(|| at.to_owned()),
        )];
    }
    let mut images = Vec::new();
    collect_images(&full, 3, &mut images);
    images.sort_by_key(|p| {
        let preview = p.file_stem().is_some_and(|s| s == "preview");
        (!preview, p.components().count(), p.clone())
    });
    images
        .into_iter()
        .take(FOLDER_IMAGES)
        .filter_map(|p| project.relative(&p))
        .map(reference)
        .collect()
}

fn collect_images(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            if depth > 0 {
                collect_images(&p, depth - 1, out);
            }
        } else if is_image(&p) {
            out.push(p);
        }
    }
}

/// `(id, path)` of every task file in release `release`.
fn task_files(project: &Project, release: &str) -> Vec<(String, PathBuf)> {
    let Ok(dir) = release_dir(project, release) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(dir.join("tasks")) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let id = path.file_name()?.to_str()?.strip_suffix(".md")?.to_owned();
            Some((id, path))
        })
        .collect()
}

fn sort_tasks(tasks: &mut [Task]) {
    tasks.sort_by(|a, b| {
        a.order
            .unwrap_or(f64::MAX)
            .total_cmp(&b.order.unwrap_or(f64::MAX))
            .then_with(|| a.id.cmp(&b.id))
    });
}

/// The tasks of one release, in order.
#[must_use]
pub fn load_tasks_in(project: &Project, release: &str) -> Vec<Task> {
    let mut tasks: Vec<Task> = task_files(project, release)
        .into_iter()
        .filter_map(|(id, path)| {
            let text = std::fs::read_to_string(&path).ok()?;
            let mut task = parse_task(
                &id,
                release,
                &text,
                project.relative(&path).unwrap_or_default(),
            );
            task.trace = trace::last(project, &task.id);
            fill_requests(project, &mut task, &path);
            Some(task)
        })
        .collect();
    sort_tasks(&mut tasks);
    tasks
}

/// Every task of every release.
#[must_use]
pub fn load_tasks(project: &Project) -> Vec<Task> {
    let mut out = Vec::new();
    for id in release_ids(project) {
        out.extend(load_tasks_in(project, &id));
    }
    out
}

/// The file of task `id` (task ids are unique across releases).
pub fn find_task(project: &Project, id: &str) -> Result<(String, PathBuf)> {
    edit::check_task_id(id)?;
    for release in release_ids(project) {
        let path = project
            .releases_dir()
            .join(&release)
            .join("tasks")
            .join(format!("{id}.md"));
        if path.is_file() {
            return Ok((release, path));
        }
    }
    Err(crate::Error::NotFound(format!("task {id}")))
}

/// One task by id.
pub fn load_task(project: &Project, id: &str) -> Result<Task> {
    let (release, path) = find_task(project, id)?;
    let text =
        std::fs::read_to_string(&path).map_err(|_| crate::Error::NotFound(format!("task {id}")))?;
    let mut task = parse_task(
        id,
        &release,
        &text,
        project.relative(&path).unwrap_or_default(),
    );
    task.trace = trace::last(project, id);
    fill_requests(project, &mut task, &path);
    Ok(task)
}

// ---------------------------------------------------------------------------------------------
// Requests: what tasks ask other tabs to make

/// One tagged checklist item (`[art] …`) of a task still being built, in an unshipped release.
#[derive(Debug, Clone, Copy)]
pub struct Request<'a> {
    pub release: &'a Release,
    pub task: &'a Task,
    /// 1-based, as `mosim task tick` numbers it.
    pub n: usize,
    pub item: &'a ChecklistItem,
}

/// The section a tab name means (`characters` is the Animation tab's `animation`).
#[must_use]
pub fn request_section(tab: &str) -> String {
    match tab.trim().to_ascii_lowercase().as_str() {
        "characters" | "anim" => "animation".to_owned(),
        other => other.to_owned(),
    }
}

/// Every tagged item of the unshipped releases' unfinished tasks, in release and build order;
/// only `section`'s when given.
#[must_use]
pub fn requests<'a>(releases: &'a [Release], section: Option<&str>) -> Vec<Request<'a>> {
    let want = section.map(request_section);
    let mut out = Vec::new();
    for release in releases
        .iter()
        .filter(|r| r.status != ReleaseStatus::Shipped)
    {
        for task in release
            .tasks
            .iter()
            .filter(|t| t.status != TaskStatus::Done)
        {
            for (i, item) in task.checklist.iter().enumerate() {
                let Some(tag) = item.section.as_deref() else {
                    continue;
                };
                if want.as_deref().is_none_or(|w| request_section(tag) == w) {
                    out.push(Request {
                        release,
                        task,
                        n: i + 1,
                        item,
                    });
                }
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// State

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ReleasesState {
    pub roadmap: Roadmap,
    /// In roadmap order, each with its tasks.
    pub releases: Vec<Release>,
    /// The release being worked on.
    pub current: Option<String>,
    /// The Direction · Done card's items: added to every plan as chips the user can switch off.
    pub done_items: Vec<String>,
    /// Agent spend over the last 7 days (session records), in US dollars.
    pub cost_week: f64,
    /// A decided doc changed after the plan was accepted.
    pub docs_changed: bool,
}

/// The Done card's bullet items (`.mosim/direction/done.md`).
#[must_use]
pub fn done_items(project: &Project) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(project.direction_dir().join("done.md")) else {
        return Vec::new();
    };
    let (_, body) = split_frontmatter(&text);
    let body = body.split("\n## Learned").next().unwrap_or(body);
    body.lines()
        .filter_map(|l| l.trim().strip_prefix("- "))
        .map(|l| l.trim().to_owned())
        .filter(|l| !l.is_empty())
        .collect()
}

/// Agent spend since `since_ms`, from `.mosim/local/sessions/*/session.json` (`cost`, `started`).
#[must_use]
pub fn cost_since(project: &Project, since_ms: u64) -> f64 {
    #[derive(Deserialize)]
    struct Record {
        #[serde(default)]
        cost: f64,
        #[serde(default)]
        started: Option<serde_json::Value>,
    }
    let Ok(entries) = std::fs::read_dir(project.local_dir().join("sessions")) else {
        return 0.0;
    };
    let mut total = 0.0;
    for entry in entries.flatten() {
        let Ok(record) = fsutil::read_json::<Record>(&entry.path().join("session.json")) else {
            continue;
        };
        let started = record.started.as_ref().and_then(serde_json::Value::as_f64);
        // Records without a numeric start count as this week only if the file is recent.
        let recent = match started {
            #[allow(clippy::cast_precision_loss)]
            Some(ms) => ms >= since_ms as f64,
            None => modified_ms(&entry.path().join("session.json")) >= since_ms,
        };
        if recent {
            total += record.cost;
        }
    }
    total
}

fn modified_ms(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Whether a decided doc (or `decisions.md`) changed after `since_ms`.
#[must_use]
pub fn docs_changed_since(project: &Project, since_ms: u64) -> bool {
    crate::docs::list(project).is_ok_and(|docs| {
        docs.iter()
            .filter(|d| d.status == "decided" || d.id == "decisions")
            .any(|d| {
                project
                    .resolve(&d.path)
                    .is_ok_and(|p| modified_ms(&p) > since_ms)
            })
    })
}

pub fn load(project: &Project) -> Result<ReleasesState> {
    let roadmap = load_roadmap(project)?;
    let releases = load_releases(project, &roadmap);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let docs_changed = roadmap
        .accepted
        .is_some_and(|ms| docs_changed_since(project, ms as u64));
    Ok(ReleasesState {
        current: current(&releases).map(|r| r.id.clone()),
        roadmap,
        releases,
        done_items: done_items(project),
        cost_week: cost_since(project, now_ms().saturating_sub(7 * 86_400_000)),
        docs_changed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_task() {
        let text = "---\nid: daily-calendar\ntitle: Daily login calendar\nkind: feature\nfeature: daily\nafter: [save-days]\nstatus: review\ncost: 1.84\ntouches: [ui:daily, moment:daily.claim]\n---\n## Why\nPlayers return.\n\n## Checklist\n- [x] Calendar screen · done when: `ui:daily` renders · evidence: ui:daily@long\n- [ ] Claim burst feel\n## Notes\nG3.\n## Comments\n- 2026-11-07 · you: bigger days\n";
        let task = parse_task("daily-calendar", "v0-3", text, String::new());
        assert_eq!(task.status, TaskStatus::Review);
        assert_eq!(task.release, "v0-3");
        assert_eq!(task.feature.as_deref(), Some("daily"));
        assert_eq!(task.after, ["save-days"]);
        assert_eq!(task.touches.len(), 2);
        assert_eq!(task.why, "Players return.");
        assert_eq!(task.notes, "G3.");
        assert_eq!(task.checklist.len(), 2);
        assert!(task.checklist[0].done);
        assert_eq!(task.checklist[0].text, "Calendar screen");
        assert_eq!(
            task.checklist[0].done_when.as_deref(),
            Some("`ui:daily` renders")
        );
        assert_eq!(task.checklist[0].evidence.as_deref(), Some("ui:daily@long"));
        assert_eq!(task.comments[0].author, "you");
        assert_eq!(
            format_item(&task.checklist[0]),
            "- [x] Calendar screen · done when: `ui:daily` renders · evidence: ui:daily@long"
        );
        // A section tag: the tab that makes it.
        let tagged =
            parse_item("- [ ] [art] Hero painting · done when: `art:hero` is drawn").unwrap();
        assert_eq!(tagged.section.as_deref(), Some("art"));
        assert_eq!(tagged.text, "Hero painting");
        assert_eq!(
            format_item(&tagged),
            "- [ ] [art] Hero painting · done when: `art:hero` is drawn"
        );
        assert_eq!(parse_item("- [ ] [Draft] x").unwrap().section, None);
        // The old Board's words still read.
        let old = parse_task("a", "v0-1", "---\nstatus: next\n---\n", String::new());
        assert_eq!(old.status, TaskStatus::Todo);
    }

    #[test]
    fn parses_a_release() {
        let text = "---\nid: v0-3\nversion: 0.3\nname: Come back tomorrow\nphase: alpha\nkind: client\nstatus: building\n---\n## Goal\nDo players come back on day 2?\n\n## Exit lines\n- [ ] A new player reaches day 2 in the replay\n- [x] No crash in replays · evidence: replay\n\n## Features\n### daily · Daily login calendar\nwhy: A reason to return.\ndocs: gdd/retention, economy\nboard: `home`, chest\n\n### streaks · Streaks\nKeeps the habit.\n\n## Notes\nSoft.\n";
        let r = parse_release("v0-3", text, String::new());
        assert_eq!(r.version, "0.3");
        assert_eq!(r.name, "Come back tomorrow");
        assert_eq!(r.phase.as_deref(), Some("alpha"));
        assert_eq!(r.status, ReleaseStatus::Building);
        assert_eq!(r.goal, "Do players come back on day 2?");
        assert_eq!(r.exit.len(), 2);
        assert!(r.exit[1].done);
        assert_eq!(r.features.len(), 2);
        assert_eq!(r.features[0].id, "daily");
        assert_eq!(r.features[0].title, "Daily login calendar");
        assert_eq!(r.features[0].why, "A reason to return.");
        assert_eq!(r.features[0].docs, ["gdd/retention", "economy"]);
        assert_eq!(r.features[0].board, ["home", "chest"]);
        assert_eq!(r.features[1].why, "Keeps the habit.");
        assert_eq!(r.notes, "Soft.");
    }

    #[test]
    fn made_things_wait_in_their_request_until_approved() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let tasks = project.releases_dir().join("v0-2").join("tasks");
        std::fs::create_dir_all(&tasks).unwrap();
        std::fs::write(
            tasks.with_file_name("release.md"),
            "---\nstatus: building\n---\n",
        )
        .unwrap();
        std::fs::write(
            tasks.join("hero.md"),
            "---\nid: hero\n---\n## Checklist\n\n- [ ] [art] Hero\n- [ ] Fights\n",
        )
        .unwrap();
        let meta = project.relative(&project.meta_dir()).unwrap();
        assert_eq!(
            edit::made_ref(&project, &format!("{meta}/art/ui/gem/results/v2/a.png")).as_deref(),
            Some("art:ui/gem")
        );
        assert_eq!(
            edit::made_ref(&project, &format!("{meta}/characters/hero/character.json")).as_deref(),
            Some("character:hero")
        );
        assert_eq!(edit::made_ref(&project, "src/main.ts"), None);

        assert!(edit::add_made(&project, "hero", 1, "art:hero/a").unwrap());
        assert!(edit::add_made(&project, "hero", 1, "art:hero/b").unwrap());
        assert!(!edit::add_made(&project, "hero", 1, "art:hero/a").unwrap());
        let item = load_task(&project, "hero").unwrap().checklist[0].clone();
        assert_eq!(item.made, ["art:hero/a", "art:hero/b"]);
        assert!(!item.done && !item.approved);

        let task = edit::approve(&project, "hero", 1).unwrap();
        let item = &task.checklist[0];
        assert!(item.done && item.approved);
        assert_eq!(item.evidence.as_deref(), Some("art:hero/a, art:hero/b"));
        assert!(!task.checklist[1].done);

        // Unticked: it goes back to waiting.
        edit::tick(&project, "hero", 1, false, "").unwrap();
        assert!(!load_task(&project, "hero").unwrap().checklist[0].approved);

        // Accepting the task approves every request with it (a plain item has nothing to approve).
        edit::update(
            &project,
            "hero",
            &edit::TaskPatch {
                status: Some(TaskStatus::Review),
                ..edit::TaskPatch::default()
            },
        )
        .unwrap();
        let (task, _) = edit::accept(&project, "hero", false, "").unwrap();
        assert!(task.checklist[0].approved && !task.checklist[1].approved);
    }
}
