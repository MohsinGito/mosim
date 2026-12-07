//! `mosim build` (doc 16): targets, the Ready rows, builds, logs and size reports. A build goes
//! through the running app when there is one (so the Build tab shows it live), else runs here.

use std::fmt::Write as _;
use std::sync::atomic::AtomicBool;

use anyhow::{Context, Result, bail};
use clap::Subcommand;
use mosim_build::doctor::{ReadyRow, ReadyStatus};
use mosim_build::report::BuildReport;
use mosim_build::run::Hooks;
use mosim_build::{BuildRecord, BuildStatus, Profile, format_bytes};
use mosim_project::Project;
use serde_json::json;

use crate::agent::{ProjectArgs, open_project};
use crate::daemon_client;

#[derive(Debug, Subcommand)]
pub enum BuildCommand {
    /// Every target with its ready mark and last build.
    Targets,
    /// What a target needs, one line each (the Build tab's Ready card).
    Doctor { target: Option<String> },
    /// Build a target: steps, package, size report, checks. Exits 1 when it fails.
    Run {
        target: Option<String>,
        /// dev, release (default) or profile.
        #[arg(long, default_value = "release")]
        profile: String,
        /// Then install and launch on this device (`mosim device list`; a name like pixel-8
        /// works). Needs the app running.
        #[arg(long)]
        device: Option<String>,
    },
    /// The last build's log (or BUILD's), first error first with --errors.
    Log {
        target: Option<String>,
        #[arg(long)]
        build: Option<String>,
        /// Only the last N lines.
        #[arg(long, default_value_t = 80)]
        tail: usize,
        /// Only the first error and the warnings.
        #[arg(long)]
        errors: bool,
    },
    /// The last build's size by group, biggest files and checks.
    Report {
        target: Option<String>,
        #[arg(long)]
        build: Option<String>,
    },
    /// Mosim's CI workflow for every target (GitHub Actions), printed; `--write` saves it to
    /// .github/workflows/mosim.yml.
    Ci {
        #[arg(long)]
        write: bool,
    },
    /// Start a Build agent job in the running app: setup, fix, optimize, listing, pipeline or ci.
    Agent {
        /// setup, fix, optimize, listing, pipeline or ci.
        job: String,
        target: Option<String>,
        /// The build a fix or optimization is about (default: the last failed or measured).
        #[arg(long)]
        build: Option<String>,
    },
}

/// What the index knows about the game's code that Build checks.
fn facts(project: &Project) -> mosim_build::CodeFacts {
    let capabilities = crate::agent::open_index(project)
        .and_then(|index| Ok(index.capabilities()?))
        .unwrap_or_default();
    mosim_build::CodeFacts { capabilities }
}

pub fn cmd_build(args: &ProjectArgs, command: BuildCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        BuildCommand::Targets => targets(&project, args.json),
        BuildCommand::Doctor { target } => {
            let target = mosim_build::target::load(&project, &pick(&project, target)?)?;
            let rows = mosim_build::doctor::doctor(&project, &target, &facts(&project));
            if args.json {
                println!("{}", serde_json::to_string_pretty(&rows)?);
            } else {
                print!("{}", format_rows(&rows));
            }
            Ok(mosim_build::doctor::ready(&rows))
        }
        BuildCommand::Run {
            target,
            profile,
            device,
        } => {
            let profile = Profile::parse(&profile)
                .with_context(|| format!("unknown profile {profile:?} (dev, release, profile)"))?;
            let target = pick(&project, target)?;
            if device.is_some() && daemon_client::running().is_none() {
                bail!("running on a device needs Mosim running (start the app, or `mosim daemon`)");
            }
            let device = device
                .map(|d| crate::device::resolve(&d).map(|d| d.id))
                .transpose()?;
            let record = if daemon_client::running().is_some() {
                let id = daemon_client::open_project(project.root())?;
                let mut params = json!({ "project": id, "target": target, "profile": profile,
                                         "wait": true, "by": "cli" });
                if let Some(device) = &device {
                    params["device"] = json!(device);
                }
                let value = daemon_client::call("build.run", &params)?;
                serde_json::from_value(value)?
            } else {
                run_here(&project, &target, profile)?
            };
            if args.json {
                println!("{}", serde_json::to_string_pretty(&record)?);
            } else {
                print!("{}", format_record(&record));
            }
            Ok(record.status == BuildStatus::Ok && record.device.as_ref().is_none_or(|d| d.ok))
        }
        BuildCommand::Log {
            target,
            build,
            tail,
            errors,
        } => {
            let target = pick(&project, target)?;
            let lines = mosim_build::run::log(&project, &target, build.as_deref())?;
            if errors {
                match mosim_build::report::first_error(&lines) {
                    Some(e) => println!("{e}"),
                    None => println!("no error in the log"),
                }
                for w in mosim_build::report::warnings(&lines) {
                    println!("{w}");
                }
            } else {
                for line in lines.iter().skip(lines.len().saturating_sub(tail)) {
                    println!("{line}");
                }
            }
            Ok(true)
        }
        BuildCommand::Report { target, build } => {
            let target = pick(&project, target)?;
            let record = mosim_build::run::get(&project, &target, build.as_deref())?;
            if args.json {
                println!("{}", serde_json::to_string_pretty(&record)?);
                return Ok(true);
            }
            print!("{}", format_record(&record));
            match &record.report {
                Some(report) => print!("{}", format_report(report)),
                None => println!("no report: the build didn't get as far as packaging"),
            }
            Ok(record.status == BuildStatus::Ok)
        }
        BuildCommand::Ci { write } => {
            let text = mosim_build::ci::workflow(&project);
            if write {
                let path = project.root().join(mosim_build::ci::PATH);
                mosim_project::fsutil::write_atomic(&path, text.as_bytes())?;
                println!("wrote {}", mosim_build::ci::PATH);
            } else {
                print!("{text}");
            }
            Ok(true)
        }
        BuildCommand::Agent { job, target, build } => {
            agent(&project, args.json, &job, target, build.as_deref())
        }
    }
}

/// `mosim build agent <job>`: starts a Build agent job in the running app.
fn agent(
    project: &Project,
    json_out: bool,
    job: &str,
    target: Option<String>,
    build: Option<&str>,
) -> Result<bool> {
    let job = mosim_build::agents::AgentJob::parse(job).with_context(|| {
        format!("unknown job {job:?} (setup, fix, optimize, listing, pipeline, ci)")
    })?;
    // CI is about every target: any one names the session.
    let target = match (job, target) {
        (mosim_build::agents::AgentJob::Ci, None) => mosim_build::target::list(project)
            .first()
            .map(|t| t.id.clone())
            .context("no build targets yet: add one in Mosim's Build tab")?,
        (_, target) => pick(project, target)?,
    };
    if daemon_client::running().is_none() {
        bail!("agent jobs run in the app: start Mosim (or `mosim daemon`) first");
    }
    let id = daemon_client::open_project(project.root())?;
    let mut params = json!({ "project": id, "target": target, "job": job });
    if let Some(build) = build {
        params["build"] = json!(build);
    }
    let record: mosim_engine::sessions::SessionRecord =
        serde_json::from_value(daemon_client::call("build.agent", &params)?)?;
    if json_out {
        println!("{}", serde_json::to_string_pretty(&record)?);
    } else {
        println!(
            "started {} ({}): `mosim session show {}`",
            record.title, record.harness, record.id
        );
    }
    Ok(true)
}

/// The target named, or the only one.
pub(crate) fn pick(project: &Project, target: Option<String>) -> Result<String> {
    if let Some(t) = target {
        return Ok(t);
    }
    let all = mosim_build::target::list(project);
    if all.len() > 1 {
        if let Some(active) = mosim_build::active::current(project) {
            return Ok(active);
        }
    }
    match all.as_slice() {
        [only] => Ok(only.id.clone()),
        [] => bail!("no build targets yet: add one in Mosim's Build tab"),
        many => bail!(
            "which target? {}",
            many.iter()
                .map(|t| t.id.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ),
    }
}

fn targets(project: &Project, json: bool) -> Result<bool> {
    let state = mosim_build::state(project, &[], &facts(project));
    if json {
        println!("{}", serde_json::to_string_pretty(&state.targets)?);
        return Ok(true);
    }
    if state.targets.is_empty() {
        println!("no build targets yet: add one in Mosim's Build tab");
    }
    for t in &state.targets {
        let mark = if t.ready_ok { "ready" } else { "not ready" };
        let last = t.builds.first().map_or_else(
            || "never built".to_owned(),
            |b| format!("last {} {:?}", b.profile.as_str(), b.status).to_lowercase(),
        );
        println!(
            "{}  {} · {} {} ({}) · {mark} · {last}",
            t.target.id,
            t.target.platform.as_str(),
            t.target.identity.name,
            t.target.identity.version,
            t.target.identity.build
        );
    }
    for b in &state.broken {
        println!("{}: unreadable: {}", b.file, b.error);
    }
    Ok(true)
}

pub(crate) fn run_here(project: &Project, target: &str, profile: Profile) -> Result<BuildRecord> {
    let cancelled = AtomicBool::new(false);
    let mut last_step = String::new();
    let mut on_start = |_: &BuildRecord| {};
    let mut on_line = |_: &str| {};
    let mut on_step = |step: &str, _pid: Option<u32>| {
        if step != last_step {
            eprintln!("▸ {step}");
            step.clone_into(&mut last_step);
        }
    };
    let mut hooks = Hooks {
        on_start: &mut on_start,
        on_line: &mut on_line,
        on_step: &mut on_step,
        cancelled: &cancelled,
    };
    Ok(mosim_build::run::run(
        project, target, profile, "cli", &mut hooks,
    )?)
}

fn format_rows(rows: &[ReadyRow]) -> String {
    let mut out = String::new();
    for r in rows {
        let mark = match r.status {
            ReadyStatus::Ok => "ok  ",
            ReadyStatus::Todo => "todo",
            ReadyStatus::Warn => "warn",
            ReadyStatus::Error => "FAIL",
        };
        let _ = writeln!(out, "{mark} {}: {}", r.label, r.detail);
    }
    out
}

fn delta(d: Option<i64>) -> String {
    match d {
        Some(d) if d > 0 => format!(" (+{})", format_bytes(d.unsigned_abs())),
        Some(d) if d < 0 => format!(" (-{})", format_bytes(d.unsigned_abs())),
        _ => String::new(),
    }
}

fn format_record(r: &BuildRecord) -> String {
    let mut out = String::new();
    let status = match r.status {
        BuildStatus::Ok => "ok".to_owned(),
        BuildStatus::Running => "running".to_owned(),
        BuildStatus::Cancelled => "cancelled".to_owned(),
        BuildStatus::Failed => format!("FAILED at {}", r.step.as_deref().unwrap_or("?")),
    };
    let secs = r
        .duration_ms()
        .map_or(String::new(), |ms| format!(" in {:.1}s", ms / 1000.0));
    let _ = writeln!(
        out,
        "{} · {} {} ({}) · {status}{secs} · {}",
        r.target,
        r.profile.as_str(),
        r.version,
        r.build,
        r.id
    );
    if let (Some(dl), Some(inst)) = (r.download, r.install) {
        let report = r.report.as_ref();
        let _ = writeln!(
            out,
            "download {}{} · install {}{}{}",
            format_bytes(dl),
            delta(report.and_then(|p| p.delta_download)),
            format_bytes(inst),
            delta(report.and_then(|p| p.delta_install)),
            report.map_or(String::new(), |p| format!(" · {} files", p.files)),
        );
    }
    if let Some(a) = &r.artifact {
        let _ = writeln!(out, "artifact {a}");
    }
    if let Some(e) = &r.error {
        let _ = writeln!(out, "{e}");
    }
    if let Some(d) = &r.device {
        match &d.error {
            None => {
                let _ = writeln!(
                    out,
                    "running on {}: logs with `mosim device log {}`",
                    d.name, d.device
                );
            }
            Some(e) => {
                let _ = writeln!(out, "FAILED on {}: {e}", d.name);
            }
        }
    }
    if r.status == BuildStatus::Failed && r.step.as_deref() != Some("checks") {
        let _ = writeln!(out, "full log: mosim build log {} --tail 200", r.target);
    }
    out
}

fn format_report(report: &BuildReport) -> String {
    let mut out = String::from("\nsize by group (download · install · files)\n");
    for g in &report.groups {
        let _ = writeln!(
            out,
            "  {:<9} {:>9}{} · {} · {}",
            g.group.label(),
            format_bytes(g.download),
            delta(g.delta),
            format_bytes(g.bytes),
            g.files
        );
    }
    if !report.rigs.is_empty() {
        out.push_str("rigs (in the bundle; download · atlas · moves)\n");
        for r in &report.rigs {
            let _ = writeln!(
                out,
                "  {:>9}  {} · atlas {} · {} moves",
                format_bytes(r.download),
                r.id,
                format_bytes(r.atlas),
                r.moves
            );
        }
    }
    out.push_str("biggest files\n");
    for f in report.top.iter().take(10) {
        let _ = writeln!(out, "  {:>9}  {}", format_bytes(f.download), f.path);
    }
    if !report.checks.is_empty() {
        out.push_str("checks\n");
        for c in &report.checks {
            let _ = writeln!(out, "  {:?}: {}", c.level, c.message);
        }
    }
    for w in &report.warnings {
        let _ = writeln!(out, "  {w}");
    }
    out
}
