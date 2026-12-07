//! Retention checks (doc 22), part of Refs: duplicate step or level ids, a set whose shares don't
//! add up to 1, a player type no set uses. Notes only. Unknown ids in code and sets naming a
//! missing player type are `ref.missing` (the index).

use std::collections::BTreeSet;

use mosim_project::Project;
use serde_json::Value;

use super::{Issue, Severity};
use crate::retention::{self, RetentionFiles};

/// How far a set's shares may be from 1 (rounding in hand-written files).
const MIX_TOLERANCE: f64 = 0.005;

fn issue(
    severity: Severity,
    code: &str,
    message: String,
    path: String,
    r#ref: Option<String>,
) -> Issue {
    Issue {
        severity,
        code: code.to_owned(),
        message,
        path: Some(path),
        r#ref,
        ..Issue::default()
    }
}

/// Everything the retention checks find; nothing when the game has no `retention/` folder.
#[must_use]
pub fn findings(project: &Project) -> Vec<Issue> {
    if !project.content_dir().join("retention").is_dir() {
        return Vec::new();
    }
    let files = retention::load_files(project);
    let content = &project.config.content;
    let mut issues = Vec::new();
    for (list, kind) in [("steps", "step"), ("levels", "level")] {
        let rows = match list {
            "steps" => &files.steps,
            _ => &files.levels,
        };
        let mut seen = BTreeSet::new();
        for row in rows {
            let Some(id) = row.get("id").and_then(Value::as_str) else {
                continue;
            };
            if !seen.insert(id) {
                issues.push(issue(
                    Severity::Warning,
                    "retention.duplicate",
                    format!("{kind} \"{id}\" is listed twice"),
                    format!("{content}/retention/{list}.json"),
                    Some(format!("{kind}:{id}")),
                ));
            }
        }
    }
    issues.extend(set_findings(
        &files,
        &format!("{content}/retention/sets.json"),
    ));
    issues
}

fn set_findings(files: &RetentionFiles, path: &str) -> Vec<Issue> {
    let mut issues = Vec::new();
    let mut used = BTreeSet::new();
    for set in &files.sets {
        let Some(id) = set.get("id").and_then(Value::as_str) else {
            continue;
        };
        let mix = set.get("mix").and_then(Value::as_object);
        let total: f64 = mix
            .into_iter()
            .flatten()
            .filter_map(|(_, v)| v.as_f64())
            .sum();
        used.extend(mix.into_iter().flatten().map(|(k, _)| k.clone()));
        if (total - 1.0).abs() > MIX_TOLERANCE {
            issues.push(issue(
                Severity::Warning,
                "retention.mix",
                format!("set \"{id}\" mixes to {total:.3}; its shares must add up to 1"),
                path.to_owned(),
                None,
            ));
        }
    }
    for player in &files.players {
        let Some(id) = player.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !files.sets.is_empty() && !used.contains(id) {
            issues.push(issue(
                Severity::Info,
                "retention.unused-player",
                format!("player type \"{id}\" is in no set, so no simulation plays it"),
                path.to_owned(),
                Some(format!("player:{id}")),
            ));
        }
    }
    issues
}
