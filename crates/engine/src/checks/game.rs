//! What the running game itself reported: `[mosim]` problems the runtime only sees while it plays
//! (data code didn't pass, a tap handler on a node that doesn't exist, a feel target that isn't
//! there, an image that didn't load). The daemon keeps the latest run of each link session (and
//! each replay) in `.mosim/local/runtime/issues.json`; the refs check lists them, so they reach
//! `mosim check` and the session nudge like any other free check.

use std::collections::BTreeMap;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};

use super::{Issue, Severity};

/// One problem as the runtime reported it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameIssue {
    /// `data.missing`, `bind.unknown`, `feel.target`, `asset.load`, … (the runtime's codes).
    pub code: String,
    pub message: String,
    /// `ui:shop`, `moment:crit`, `actor:chest` when the runtime knows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
    /// Node trail or name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node: Option<String>,
    /// Content file it concerns, relative to the content folder (`ui/shop.layout.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// Unix milliseconds when it was last seen.
    #[serde(default)]
    pub at: u64,
}

/// Runs (a link session or a replay) → the issues their latest page load reported.
pub type GameIssues = BTreeMap<String, Vec<GameIssue>>;

/// Codes for things players see broken; the rest are warnings.
const BREAKING: [&str; 5] = [
    "data.missing",
    "bind.unknown",
    "feel.target",
    "asset.load",
    "boot.failed",
];

/// Most issues kept per run.
pub const MAX_PER_RUN: usize = 100;

fn path(project: &Project) -> std::path::PathBuf {
    project.local_dir().join("runtime").join("issues.json")
}

#[must_use]
pub fn load(project: &Project) -> GameIssues {
    fsutil::read_json(&path(project)).unwrap_or_default()
}

pub fn save(project: &Project, issues: &GameIssues) -> crate::Result<()> {
    Ok(fsutil::write_json(&path(project), issues)?)
}

/// Replaces one run's issues (a new page load, a finished replay).
pub fn replace_run(project: &Project, run: &str, issues: Vec<GameIssue>) -> crate::Result<()> {
    let mut all = load(project);
    if issues.is_empty() {
        if all.remove(run).is_none() {
            return Ok(());
        }
    } else {
        all.insert(run.to_owned(), issues);
    }
    save(project, &all)
}

/// Adds one issue to a run, refreshing its time when it's already there.
pub fn record(project: &Project, run: &str, issue: GameIssue) -> crate::Result<()> {
    let mut all = load(project);
    let list = all.entry(run.to_owned()).or_default();
    if let Some(old) = list.iter_mut().find(|i| same(i, &issue)) {
        old.at = issue.at;
    } else if list.len() < MAX_PER_RUN {
        list.push(issue);
    }
    save(project, &all)
}

fn same(a: &GameIssue, b: &GameIssue) -> bool {
    a.code == b.code && a.r#ref == b.r#ref && a.node == b.node && a.message == b.message
}

/// The issues as check findings, newest run data deduplicated across runs. `since` keeps only
/// what was seen at or after that time (a session's start).
#[must_use]
pub fn findings(project: &Project, since: Option<u64>) -> Vec<Issue> {
    let content = project.config.content.trim_end_matches('/');
    let mut seen: Vec<&GameIssue> = Vec::new();
    let all = load(project);
    for issue in all.values().flatten() {
        if since.is_some_and(|s| issue.at < s) {
            continue;
        }
        if let Some(old) = seen.iter_mut().find(|i| same(i, issue)) {
            if issue.at > old.at {
                *old = issue;
            }
        } else {
            seen.push(issue);
        }
    }
    seen.into_iter()
        .map(|i| Issue {
            severity: if BREAKING.contains(&i.code.as_str()) {
                Severity::Error
            } else {
                Severity::Warning
            },
            code: format!("game.{}", i.code),
            message: format!("in the running game: {}", i.message),
            path: i.file.as_ref().map(|f| format!("{content}/{f}")),
            line: None,
            r#ref: i.r#ref.clone(),
            device: None,
            state: None,
            node: i.node.clone(),
        })
        .collect()
}
