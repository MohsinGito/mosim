//! The commands agents (and people) run inside a game folder: index queries, checks, briefs
//! and Direction writes. They work in-process on the project's files and index, so they are
//! fast and need no running daemon; the daemon's watcher picks up anything they write.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use clap::{Args, Subcommand};
use mosim_engine::checks::{self, CheckKind, CheckReport, CheckStatus, Severity, lint};
use mosim_engine::direction::{self, LearnOutcome};
use mosim_index::Index;
use mosim_project::Project;

/// Options every project command takes.
#[derive(Debug, Args)]
pub struct ProjectArgs {
    /// Game folder (default: the nearest folder with .mosim/project.json above the current one).
    #[arg(long, short = 'C', global = true)]
    pub project: Option<PathBuf>,

    /// Print JSON instead of text.
    #[arg(long, global = true)]
    pub json: bool,
}

#[derive(Debug, Subcommand)]
pub enum DirectionCommand {
    /// Propose a learned line for a Direction card (the user accepts it in Mosim).
    Learn {
        /// Card id: pitch, look, ui, feel, vfx, animation, audio, writing, code, responsive, done, or one the game added.
        card: String,
        /// The line, short and concrete ("Reward icons at least 96 px").
        line: String,
        /// Where it came from (a session id, "dock", "user").
        #[arg(long, default_value = "agent")]
        source: String,
    },
}

pub fn open_project(args: &ProjectArgs) -> Result<Project> {
    let start = match &args.project {
        Some(path) => path.clone(),
        None => std::env::current_dir()?,
    };
    let start = start
        .canonicalize()
        .with_context(|| format!("{} does not exist", start.display()))?;
    let root = Project::find_root(&start).with_context(|| {
        format!(
            "no Mosim project at or above {} (run `mosim init` there)",
            start.display()
        )
    })?;
    let project = Project::open(root)?;
    Ok(project)
}

pub fn open_index(project: &Project) -> Result<Index> {
    let mut index = Index::open(project)?;
    index.refresh()?;
    Ok(index)
}

pub fn print_json(value: &impl serde::Serialize) -> Result<()> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}

/// Copies (or updates) the game player into `.mosim/runtime/` and says what the game still needs.
pub fn cmd_runtime(args: &ProjectArgs) -> Result<()> {
    use mosim_engine::runtime_pkg::{self, PACKAGE, SPEC};
    let project = open_project(args)?;
    let state = runtime_pkg::ensure(&project)?;
    if args.json {
        return print_json(&state);
    }
    println!("{}/ is current", state.path);
    if state.wired {
        println!("package.json uses {PACKAGE}");
    } else {
        println!("next: add \"{PACKAGE}\": \"{SPEC}\" to package.json dependencies, then install");
    }
    Ok(())
}

fn print_report(report: &CheckReport) {
    let mark = match report.status {
        CheckStatus::Pass => "ok  ",
        CheckStatus::Warn => "warn",
        CheckStatus::Fail => "FAIL",
        CheckStatus::Skip => "skip",
    };
    println!(
        "{mark} {:<8} {}  ({} ms)",
        report.kind.label(),
        report.summary,
        report.duration_ms
    );
    for issue in report
        .issues
        .iter()
        .filter(|i| i.severity != Severity::Info)
    {
        let sev = if issue.severity == Severity::Error {
            "error"
        } else {
            "warn "
        };
        let mut place = issue
            .r#ref
            .clone()
            .or_else(|| issue.path.clone())
            .unwrap_or_default();
        if let (Some(line), true) = (issue.line, issue.r#ref.is_none()) {
            let _ = write!(place, ":{line}");
        }
        let node = issue
            .node
            .as_deref()
            .map(|n| format!(" {n}"))
            .unwrap_or_default();
        let device = issue
            .device
            .as_deref()
            .map(|d| format!(" [{d}]"))
            .unwrap_or_default();
        println!("     {sev} {place}{node}{device}: {}", issue.message);
    }
    for step in report.steps.iter().filter(|s| !s.ok && !s.tail.is_empty()) {
        for line in step.tail.lines() {
            println!("     | {line}");
        }
    }
}

/// `mosim check`: the free checks. Exits non-zero when any fails.
pub fn cmd_check(args: &ProjectArgs, kinds: &[CheckKind], gate: bool) -> Result<bool> {
    let project = open_project(args)?;
    let index = open_index(&project)?;
    let mut kinds = if kinds.is_empty() {
        vec![CheckKind::Schema, CheckKind::Refs, CheckKind::Lint]
    } else {
        kinds.to_vec()
    };
    if gate && !kinds.contains(&CheckKind::Gate) {
        kinds.push(CheckKind::Gate);
    }
    let mut reports = Vec::new();
    for kind in &kinds {
        if *kind == CheckKind::Refs {
            checks::anim::refresh_moves(&project);
        }
        reports.push(
            checks::run(
                *kind,
                &project,
                &index,
                Duration::from_secs(mosim_engine::settings::GATE_TIMEOUT_SECS),
            )?
            .0,
        );
    }
    let failed = reports.iter().any(|r| r.status == CheckStatus::Fail);
    if args.json {
        print_json(&serde_json::json!({ "reports": reports }))?;
    } else {
        for report in &reports {
            print_report(report);
        }
    }
    Ok(!failed)
}

/// `mosim lint [screen]`.
pub fn cmd_lint(args: &ProjectArgs, layout: Option<&str>) -> Result<bool> {
    let project = open_project(args)?;
    let layouts = match layout {
        Some(id) => {
            let id = id.trim_start_matches("ui:");
            if !lint::has_screen(&project, id) {
                bail!("no screen {id:?} (`mosim content list` lists them)");
            }
            vec![lint::lint_layout(&project, id)]
        }
        None => lint::lint_all(&project),
    };
    if args.json {
        print_json(&layouts)?;
    } else {
        for l in &layouts {
            let status = if l.errors() > 0 {
                "FAIL"
            } else if l.warnings() > 0 {
                "warn"
            } else {
                "ok  "
            };
            println!(
                "{status} ui:{:<20} {} errors, {} warnings  (states: {})",
                l.id,
                l.errors(),
                l.warnings(),
                l.states.join(", ")
            );
            for i in l.issues.iter().filter(|i| i.severity != Severity::Info) {
                let node = i.node.as_deref().unwrap_or_default();
                let device = i
                    .device
                    .as_deref()
                    .map(|d| format!(" [{d}]"))
                    .unwrap_or_default();
                let state = i
                    .state
                    .as_deref()
                    .map(|s| format!(" @{s}"))
                    .unwrap_or_default();
                println!("     {:<20} {node}{state}{device}: {}", i.code, i.message);
            }
        }
    }
    Ok(layouts.iter().all(|l| l.errors() == 0))
}

pub fn cmd_direction(args: &ProjectArgs, command: DirectionCommand) -> Result<()> {
    let project = open_project(args)?;
    match command {
        DirectionCommand::Learn { card, line, source } => {
            let outcome = direction::learn(&project, &card, &line, &source, false)?;
            if args.json {
                return print_json(&outcome);
            }
            match outcome {
                LearnOutcome::Proposed { proposal } => {
                    println!(
                        "proposed for {}: {} (the user accepts it in Direction)",
                        proposal.card, proposal.text
                    );
                }
                LearnOutcome::Accepted { card, line } => println!("added to {card}: {line}"),
            }
        }
    }
    Ok(())
}
