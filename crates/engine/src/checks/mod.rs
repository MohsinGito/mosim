//! Free checks (plan doc 02, part 5): gate, schema, refs and UI lint, run with 0 tokens on
//! demand (`mosim check`, the Checks panel). They report; nothing blocks on them.

use std::fmt::Write as _;

pub mod anim;
pub mod config;
pub mod game;
pub mod gate;
pub mod lint;
pub mod names;
pub mod nesting;
pub mod retention;
pub mod runtime_lint;
pub mod schema;

use std::time::Instant;

use mosim_index::Index;
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::util::now_ms;

#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS,
)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Severity {
    #[default]
    Error,
    Warning,
    Info,
}

/// One finding, located as precisely as the check can.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Issue {
    pub severity: Severity,
    /// Stable machine code (`text.raw-size`, `ref.missing`).
    pub code: String,
    pub message: String,
    pub path: Option<String>,
    pub line: Option<u32>,
    pub r#ref: Option<String>,
    pub device: Option<String>,
    pub state: Option<String>,
    /// Node trail in a layout (`Settings/Options/MusicLabel`).
    pub node: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum CheckKind {
    Gate,
    Schema,
    Refs,
    Lint,
}

impl CheckKind {
    pub const FREE: [Self; 4] = [Self::Schema, Self::Refs, Self::Lint, Self::Gate];

    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Gate => "Gate",
            Self::Schema => "Schema",
            Self::Refs => "Refs",
            Self::Lint => "UI lint",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum CheckStatus {
    Pass,
    Warn,
    Fail,
    Skip,
}

/// The result of one check.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CheckReport {
    pub kind: CheckKind,
    pub status: CheckStatus,
    pub summary: String,
    pub issues: Vec<Issue>,
    pub duration_ms: u32,
    /// Unix milliseconds.
    pub ran_at: f64,
    /// Gate only: the per-command results.
    pub steps: Vec<gate::GateStep>,
}

impl CheckReport {
    fn from_issues(kind: CheckKind, issues: Vec<Issue>, started: Instant, noun: &str) -> Self {
        let errors = issues
            .iter()
            .filter(|i| i.severity == Severity::Error)
            .count();
        let warnings = issues
            .iter()
            .filter(|i| i.severity == Severity::Warning)
            .count();
        let (status, summary) = match (errors, warnings) {
            (0, 0) => (CheckStatus::Pass, format!("No {noun} issues")),
            (0, w) => (CheckStatus::Warn, plural(w, "warning")),
            (e, 0) => (CheckStatus::Fail, plural(e, "error")),
            (e, w) => (
                CheckStatus::Fail,
                format!("{}, {}", plural(e, "error"), plural(w, "warning")),
            ),
        };
        Self {
            kind,
            status,
            summary,
            issues,
            duration_ms: elapsed_ms(started),
            ran_at: ran_at(),
            steps: Vec::new(),
        }
    }

    #[must_use]
    pub fn errors(&self) -> usize {
        self.issues
            .iter()
            .filter(|i| i.severity == Severity::Error)
            .count()
    }
}

#[allow(clippy::cast_precision_loss)]
fn ran_at() -> f64 {
    now_ms() as f64
}

fn elapsed_ms(started: Instant) -> u32 {
    u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX)
}

fn plural(n: usize, noun: &str) -> String {
    if n == 1 {
        format!("1 {noun}")
    } else {
        format!("{n} {noun}s")
    }
}

/// Schema check: every content file, `project.json`, goldens and the roadmap.
#[must_use]
pub fn run_schema(project: &Project) -> CheckReport {
    let started = Instant::now();
    CheckReport::from_issues(
        CheckKind::Schema,
        schema::check_project(project),
        started,
        "schema",
    )
}

/// Refs check: references with no definition, layouts with no states, calls whose id is built at
/// run time, what code makes outside Mosim (see [`outside`]) and what the running game reported
/// (see [`game`]).
pub fn run_refs(index: &Index, project: &Project) -> crate::Result<CheckReport> {
    let started = Instant::now();
    let report = index.missing()?;
    let mut issues = Vec::new();
    for missing in &report.missing {
        let first = missing.uses.first();
        let more = missing.uses.len().saturating_sub(1);
        let mut message = format!("{} is used but never defined", missing.r#ref);
        if more > 0 {
            let _ = write!(message, " ({more} more uses)");
        }
        issues.push(Issue {
            severity: Severity::Error,
            code: "ref.missing".into(),
            message,
            path: first.map(|u| u.path.clone()),
            line: first.and_then(|u| u.line),
            r#ref: Some(missing.r#ref.clone()),
            ..Issue::default()
        });
    }
    for u in index.missing_keys()? {
        let (kind, id) = u.to_ref.split_once(':').unwrap_or(("", &u.to_ref));
        let what = if kind == "texture" { "image" } else { kind };
        issues.push(Issue {
            severity: Severity::Warning,
            code: "key.missing".into(),
            message: format!("{what} \"{id}\" is used here, but no code loads it (by code scan)"),
            path: Some(u.path.clone()),
            line: u.line,
            r#ref: Some(u.to_ref.clone()),
            ..Issue::default()
        });
    }
    for unused in &report.unused {
        issues.push(Issue {
            severity: Severity::Info,
            code: "ref.unused".into(),
            message: format!("{} is defined but nothing uses it", unused.r#ref),
            path: Some(unused.path.clone()),
            line: unused.line,
            r#ref: Some(unused.r#ref.clone()),
            ..Issue::default()
        });
    }
    for dynamic in &report.dynamic {
        // A pattern with literal parts that reaches nothing can't play anything; a bare `*`
        // is only something Mosim can't follow (the runtime still reports what's missing).
        let (severity, message) = if dynamic.pattern == "*" {
            (
                Severity::Info,
                format!(
                    "the {} id is a variable here, so Mosim can't tell which one plays",
                    dynamic.kind
                ),
            )
        } else if dynamic.matches == 0 {
            (
                Severity::Warning,
                format!(
                    "{} is built at run time, but no {} matches it",
                    dynamic.r#ref, dynamic.kind
                ),
            )
        } else {
            continue;
        };
        for usage in &dynamic.uses {
            issues.push(Issue {
                severity,
                code: "ref.dynamic".into(),
                message: message.clone(),
                path: Some(usage.path.clone()),
                line: usage.line,
                r#ref: Some(dynamic.r#ref.clone()),
                ..Issue::default()
            });
        }
    }
    issues.extend(game::findings(project, None));
    let code_files = index.code_files()?;
    issues.extend(names::findings_for(project, &code_files));
    issues.extend(config::findings(project));
    issues.extend(anim::findings(project));
    issues.extend(nesting::findings(project));
    issues.extend(crate::releases::dag::findings(project));
    issues.extend(crate::runtime_pkg::findings(project));
    issues.extend(crate::game_rig::findings(project));
    issues.extend(retention::findings(project));
    issues.extend(crate::sheets::findings(project));
    Ok(CheckReport::from_issues(
        CheckKind::Refs,
        issues,
        started,
        "reference",
    ))
}

/// UI lint check over every layout plus the kit tokens.
#[must_use]
pub fn run_lint(project: &Project) -> (CheckReport, Vec<lint::LayoutLint>) {
    let started = Instant::now();
    let layouts = lint::lint_all(project);
    let issues = layouts
        .iter()
        .flat_map(|l| l.issues.iter().cloned())
        .collect();
    let report = CheckReport::from_issues(CheckKind::Lint, issues, started, "lint");
    (report, layouts)
}

/// Gate check: the game's own commands.
#[must_use]
pub fn run_gate(project: &Project, timeout: std::time::Duration) -> CheckReport {
    gate::run(project, timeout)
}

/// Runs one check. Lint also returns the per-layout findings the UI draws.
pub fn run(
    kind: CheckKind,
    project: &Project,
    index: &Index,
    gate_timeout: std::time::Duration,
) -> crate::Result<(CheckReport, Option<Vec<lint::LayoutLint>>)> {
    Ok(match kind {
        CheckKind::Schema => (run_schema(project), None),
        CheckKind::Refs => (run_refs(index, project)?, None),
        CheckKind::Lint => {
            let (report, layouts) = run_lint(project);
            (report, Some(layouts))
        }
        CheckKind::Gate => (run_gate(project, gate_timeout), None),
    })
}
