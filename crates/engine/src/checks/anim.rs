//! Animation checks (doc 19), part of Refs: nothing under the game's content folder may point
//! into `.mosim/reference/` (decoded reference games are study only), and every rigged
//! character's body and moves pass the free move checks (fit, reach, foot slide, loop seam, pop,
//! lockstep, even spacing, dangle keyed, beat, length). The rig core bakes under node and the
//! builder judges (`anim_tool::lint`, `rig::lint`), only for characters whose files changed since
//! the last run (`mosim check refs` runs [`refresh_moves`]); Refs reports the last run. They are
//! advisory: warnings, never errors. `mosim anim lint` runs them directly.

use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};

use super::{Issue, Severity};
use crate::anim_tool::{self, AnimIssue};

/// Files larger than this are not read (art and audio never hold paths worth reporting).
const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;
const NEEDLE: &str = ".mosim/reference/";

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            walk(&path, out);
        } else {
            out.push(path);
        }
    }
}

/// `anim.reference` errors and the last known move checks of every rigged character. The move
/// checks take seconds for a big character, so they run apart, in [`refresh_moves`].
#[must_use]
pub fn findings(project: &Project) -> Vec<Issue> {
    let mut issues = reference_findings(project);
    issues.extend(known_move_findings(project));
    issues
}

/// One character's last move-check run: a fingerprint of its files then, and what it found.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Run {
    print: u64,
    issues: Vec<Issue>,
}

/// Runs by character id, per project root. Saved under `.mosim/local/cache/`, so opening a
/// project whose characters did not change runs nothing.
type Cache = HashMap<PathBuf, BTreeMap<String, Run>>;

fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_file(project: &Project) -> PathBuf {
    project.local_dir().join("cache").join("anim-checks.json")
}

/// This project's runs, read from disk the first time.
fn with_runs<T>(project: &Project, f: impl FnOnce(&mut BTreeMap<String, Run>) -> T) -> T {
    let mut cache = cache().lock().unwrap_or_else(PoisonError::into_inner);
    let runs = cache
        .entry(project.root().to_path_buf())
        .or_insert_with(|| fsutil::read_json(&cache_file(project)).unwrap_or_default());
    f(runs)
}

/// Names, sizes and modified times of a character's body, moves and parts.
fn fingerprint(dir: &Path) -> u64 {
    let mut files = Vec::new();
    walk(dir, &mut files);
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for f in files {
        let Ok(meta) = std::fs::metadata(&f) else {
            continue;
        };
        f.hash(&mut h);
        meta.len().hash(&mut h);
        if let Ok(m) = meta.modified() {
            m.hash(&mut h);
        }
    }
    h.finish()
}

/// Rigged characters: `.mosim/characters/<id>/` folders with a `body.json`.
fn rig_ids(project: &Project) -> Vec<String> {
    let mut ids: Vec<String> = std::fs::read_dir(project.meta_dir().join("characters"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("body.json").is_file())
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|id| mosim_project::content::is_valid_id(id))
        .collect();
    ids.sort();
    ids
}

/// One move-check finding as a check issue, located at its move file.
#[must_use]
pub fn to_issue(id: &str, a: &AnimIssue) -> Issue {
    let severity = match a.severity.as_str() {
        "info" => Severity::Info,
        _ => Severity::Warning,
    };
    let (path, r#ref) = match &a.r#move {
        Some(m) => (
            format!(".mosim/characters/{id}/moves/{m}.move.json"),
            Some(format!("move:{id}/{m}")),
        ),
        None => (format!(".mosim/characters/{id}/body.json"), None),
    };
    Issue {
        severity,
        code: a.code.clone(),
        message: a.message.clone(),
        path: Some(path),
        r#ref,
        node: a.target.clone(),
        ..Issue::default()
    }
}

/// The last run's findings of every rigged character (none for one never checked).
fn known_move_findings(project: &Project) -> Vec<Issue> {
    let ids = rig_ids(project);
    with_runs(project, |runs| {
        ids.iter()
            .filter_map(|id| runs.get(id))
            .flat_map(|run| run.issues.iter().cloned())
            .collect()
    })
}

/// Runs the move checks of every rigged character whose files changed since its last run, one
/// at a time (nothing without node). True when any ran, so the Refs report is worth redoing.
pub fn refresh_moves(project: &Project) -> bool {
    let ids = rig_ids(project);
    if ids.is_empty() || !anim_tool::available() {
        return false;
    }
    let mut ran = false;
    for id in &ids {
        let print = fingerprint(&project.meta_dir().join("characters").join(id));
        if with_runs(project, |runs| {
            runs.get(id).is_some_and(|r| r.print == print)
        }) {
            continue;
        }
        let issues: Vec<Issue> = match anim_tool::lint(project, id, None) {
            Ok(found) => found.iter().map(|a| to_issue(id, a)).collect(),
            Err(e) => {
                tracing::warn!(character = id, error = %e, "move checks failed");
                Vec::new()
            }
        };
        let runs = with_runs(project, |runs| {
            runs.retain(|known, _| ids.contains(known));
            runs.insert(id.clone(), Run { print, issues });
            runs.clone()
        });
        if let Err(e) = fsutil::write_json(&cache_file(project), &runs) {
            tracing::warn!(error = %e, "could not save the move checks");
        }
        ran = true;
    }
    ran
}

/// `anim.reference` errors: content files that mention `.mosim/reference/`.
#[must_use]
pub fn reference_findings(project: &Project) -> Vec<Issue> {
    let mut files = Vec::new();
    walk(&project.content_dir(), &mut files);
    let mut issues = Vec::new();
    for path in files {
        if std::fs::metadata(&path).map_or(true, |m| m.len() > MAX_TEXT_BYTES) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Some(rel) = project.relative(&path) else {
            continue;
        };
        for (i, line) in text.lines().enumerate() {
            if line.contains(NEEDLE) {
                issues.push(Issue {
                    severity: Severity::Error,
                    code: "anim.reference".into(),
                    message: "points into .mosim/reference/ (study only, never in the game)".into(),
                    path: Some(rel.clone()),
                    line: u32::try_from(i + 1).ok(),
                    ..Issue::default()
                });
                break;
            }
        }
    }
    issues
}
