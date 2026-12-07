//! Running a pipeline (doc 16, How it runs): **plan** (the `ask` fields filled, every step as a
//! plain line, skipped ones said so), **preview** (every step's dry run; anything that would
//! fail fails here), **apply** (step by step, streamed, pausing at `confirm` steps), and
//! **retry** from the step that failed: nothing that succeeded runs again.
//!
//! Runs live in `.mosim/local/build/publish/<run>/` (`run.json`, `log.txt`); every apply is
//! appended to `.mosim/local/build/publish.jsonl` (who, when, inputs, step results, links).

use std::io::Write as _;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::steps::{self, Host, StepCtx};
use super::{Ask, AskType, Pipeline, expr};
use crate::checks::{BuildCheck, CheckLevel};
use crate::target::Target;
use crate::{Error, Result, format_bytes, now_ms};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum RunStatus {
    Running,
    /// Waiting for the user to confirm the next step.
    Confirm,
    Failed,
    Done,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum StepStatus {
    Pending,
    Skipped,
    Running,
    Ok,
    Failed,
}

/// One step of a run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StepRun {
    pub index: u32,
    #[serde(rename = "use")]
    pub uses: String,
    /// The plan's line for it.
    pub text: String,
    pub status: StepStatus,
    /// What it did, or why it failed or was skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<String>,
    /// The store's page for what it made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link: Option<String>,
    /// It asks again before it runs.
    pub confirm: bool,
    /// Values it gave later steps (kept so a retry can start after it).
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    #[ts(type = "Record<string, unknown>")]
    pub output: Map<String, Value>,
}

/// One preview or apply of a pipeline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishRun {
    /// `20261108-142233-android-play`.
    pub id: String,
    pub target: String,
    /// A dry run.
    pub preview: bool,
    pub status: RunStatus,
    /// `user`, `cli`, `ci`.
    pub by: String,
    #[ts(type = "Record<string, unknown>")]
    pub inputs: Map<String, Value>,
    pub steps: Vec<StepRun>,
    pub started: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub finished: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    /// The step waiting for a confirm, or the one that failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub at: Option<u32>,
}

/// One line of the plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PlanLine {
    pub index: u32,
    #[serde(rename = "use")]
    pub uses: String,
    pub text: String,
    pub skipped: bool,
    pub confirm: bool,
}

/// An item of the confirm screen (`show`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ShowItem {
    pub label: String,
    pub value: String,
}

/// What Publish would do with these inputs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Plan {
    pub target: String,
    /// The `ask` fields that apply now (their `when` holds), defaults filled.
    pub ask: Vec<Ask>,
    #[ts(type = "Record<string, unknown>")]
    pub inputs: Map<String, Value>,
    pub lines: Vec<PlanLine>,
    pub show: Vec<ShowItem>,
    /// The pipeline's free checks; errors block Publish.
    pub problems: Vec<BuildCheck>,
    /// Accounts it needs that aren't connected.
    pub accounts: Vec<String>,
    /// Nothing blocks a preview.
    pub ready: bool,
}

/// The run's values before any step: the target, the current release, the inputs.
#[must_use]
pub fn base_vars(project: &Project, target: &Target) -> Map<String, Value> {
    let mut v = Map::new();
    v.insert("target".into(), Value::String(target.id.clone()));
    v.insert(
        "platform".into(),
        Value::String(target.platform.as_str().into()),
    );
    v.insert(
        "store".into(),
        target.store.clone().map_or(Value::Null, Value::String),
    );
    v.insert(
        "version".into(),
        Value::String(target.identity.version.clone()),
    );
    v.insert("build".into(), Value::from(target.identity.build));
    let commit = std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .current_dir(project.root())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
    v.insert("commit".into(), commit.map_or(Value::Null, Value::String));
    v.insert(
        "date".into(),
        Value::String(crate::run::stamp()[..8].to_owned()),
    );
    let (name, notes) = match steps::mosim::release(project, "current") {
        Some(r) => (
            Value::String(r.name.clone()),
            Value::String(steps::mosim::notes(&r)),
        ),
        None => (Value::Null, Value::String(String::new())),
    };
    v.insert("release.name".into(), name);
    v.insert("release.notes".into(), notes);
    v
}

fn coerce(kind: AskType, v: &Value) -> Value {
    match kind {
        AskType::Percent | AskType::Number => match v {
            Value::String(s) => s
                .trim()
                .trim_end_matches('%')
                .parse::<f64>()
                .map_or_else(|_| v.clone(), |n| serde_json::json!(n)),
            other => other.clone(),
        },
        AskType::Bool => match v {
            Value::String(s) => Value::Bool(matches!(s.as_str(), "true" | "yes" | "1")),
            other => other.clone(),
        },
        _ => match v {
            Value::String(_) | Value::Null => v.clone(),
            other => Value::String(expr::display(other)),
        },
    }
}

/// The inputs: what the user gave, else each ask's default; asks whose `when` doesn't hold drop
/// out. Returns the asks that apply and the values.
#[must_use]
pub fn inputs(
    pipeline: &Pipeline,
    given: &Map<String, Value>,
    base: &Map<String, Value>,
) -> (Vec<Ask>, Map<String, Value>) {
    let mut values = Map::new();
    let mut asks = Vec::new();
    for a in &pipeline.ask {
        let mut scope = base.clone();
        scope.extend(values.clone());
        if !expr::holds(a.when.as_deref(), &scope) {
            continue;
        }
        let default = a.default.as_ref().map(|d| expr::fill(d, &scope));
        let value = given
            .get(&a.id)
            .cloned()
            .or_else(|| default.clone())
            .unwrap_or(Value::Null);
        values.insert(a.id.clone(), coerce(a.kind, &value));
        let mut shown = a.clone();
        shown.default = default;
        asks.push(shown);
    }
    // Inputs a step reads that aren't asks (`steamGuard` on a retry).
    for (k, v) in given {
        values.entry(k.clone()).or_insert_with(|| v.clone());
    }
    (asks, values)
}

/// What Publish would do.
pub fn plan(project: &Project, pipeline: &Pipeline, given: &Map<String, Value>) -> Result<Plan> {
    let target = crate::target::load(project, &pipeline.target)?;
    let base = base_vars(project, &target);
    let (ask, values) = inputs(pipeline, given, &base);
    let mut vars = base;
    vars.extend(values.clone());
    let mut lines = Vec::new();
    for (i, s) in pipeline.steps.iter().enumerate() {
        let skipped = !expr::holds(s.when.as_deref(), &vars);
        let args = match expr::fill(&Value::Object(s.args.clone()), &vars) {
            Value::Object(o) => o,
            _ => Map::new(),
        };
        let mut text = steps::get(&s.uses).map_or_else(
            || format!("{} (unknown step)", s.uses),
            |step| {
                s.label
                    .clone()
                    .unwrap_or_else(|| step.describe(&args, &vars))
            },
        );
        if let Some(label) = &s.label
            && let Some(step) = steps::get(&s.uses)
        {
            text = format!("{label}: {}", step.describe(&args, &vars));
        }
        if skipped {
            text = format!("{text}: skipped ({})", s.when.as_deref().unwrap_or(""));
        }
        // What the plan can know ahead: a version bump changes the version later lines say.
        if !skipped
            && s.uses == "version.bump"
            && let Some(next) = steps::arg(&args, "to")
                .and_then(|to| steps::build::bump(&expr::display(&vars["version"]), to))
        {
            vars.insert("version".into(), Value::String(next));
        }
        if !skipped && s.uses == "build" {
            let next = vars.get("build").and_then(Value::as_u64).unwrap_or(0) + 1;
            vars.insert("build".into(), Value::from(next));
        }
        lines.push(PlanLine {
            index: u32::try_from(i).unwrap_or(u32::MAX),
            uses: s.uses.clone(),
            text,
            skipped,
            confirm: s.confirm || s.uses == "confirm",
        });
    }
    let problems = super::check(project, pipeline);
    let accounts = super::accounts::missing(pipeline, &super::accounts::connected());
    let show = show(project, &target, pipeline, &vars);
    Ok(Plan {
        target: pipeline.target.clone(),
        ready: !problems.iter().any(|c| c.level == CheckLevel::Error),
        ask,
        inputs: values,
        lines,
        show,
        problems,
        accounts,
    })
}

fn show(
    project: &Project,
    target: &Target,
    pipeline: &Pipeline,
    vars: &Map<String, Value>,
) -> Vec<ShowItem> {
    let item = |label: &str, value: String| ShowItem {
        label: label.to_owned(),
        value,
    };
    pipeline
        .show
        .iter()
        .filter_map(|key| match key.as_str() {
            "version" => Some(item("Version", steps::version_line(vars))),
            "size" => steps::last_release(project, &target.id)
                .and_then(|r| r.download)
                .map(|d| item("Size", format!("{} (last release build)", format_bytes(d)))),
            "checks" => {
                let n = crate::doctor::doctor(project, target, &crate::CodeFacts::default())
                    .iter()
                    .filter(|r| r.status == crate::doctor::ReadyStatus::Error)
                    .count();
                Some(item(
                    "Checks",
                    if n == 0 {
                        "Ready".into()
                    } else {
                        format!("{n} problem(s) in Ready")
                    },
                ))
            }
            "what's new" | "notes" => Some(item(
                "What's new",
                vars.get("notes")
                    .or_else(|| vars.get("release.notes"))
                    .map(expr::display)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "(none)".into()),
            )),
            other => vars.get(other).map(|v| {
                let mut label = other.to_owned();
                if let Some(first) = label.get_mut(..1) {
                    first.make_ascii_uppercase();
                }
                item(&label, expr::display(v))
            }),
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Records

/// `.mosim/local/build/publish/`.
#[must_use]
pub fn runs_dir(project: &Project) -> PathBuf {
    project.local_dir().join("build/publish")
}

fn run_dir(project: &Project, id: &str) -> PathBuf {
    runs_dir(project).join(id)
}

fn save(project: &Project, run: &PublishRun) -> Result<()> {
    fsutil::write_json(&run_dir(project, &run.id).join("run.json"), run)?;
    Ok(())
}

/// A target's runs (previews and applies), newest first.
#[must_use]
pub fn runs(project: &Project, target: Option<&str>, limit: usize) -> Vec<PublishRun> {
    let mut out: Vec<PublishRun> = std::fs::read_dir(runs_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| fsutil::read_json::<PublishRun>(&e.path().join("run.json")).ok())
        .filter(|r| target.is_none_or(|t| r.target == t))
        .collect();
    out.sort_by(|a, b| {
        b.started
            .total_cmp(&a.started)
            .then_with(|| b.id.cmp(&a.id))
    });
    out.truncate(limit);
    out
}

pub fn get(project: &Project, id: &str) -> Result<PublishRun> {
    fsutil::read_json(&run_dir(project, id).join("run.json"))
        .map_err(|_| Error::NotFound(format!("publish run {id}")))
}

/// A run's log lines.
#[must_use]
pub fn log(project: &Project, id: &str) -> Vec<String> {
    std::fs::read_to_string(run_dir(project, id).join("log.txt"))
        .map(|t| t.lines().map(str::to_owned).collect())
        .unwrap_or_default()
}

/// Runs that were going when the process died: stopped, on disk too.
pub fn settle_interrupted(project: &Project, live: &[String]) {
    for mut r in runs(project, None, 50) {
        if matches!(r.status, RunStatus::Running | RunStatus::Confirm) && !live.contains(&r.id) {
            r.status = RunStatus::Stopped;
            r.error = Some(
                "Interrupted: Mosim stopped while it ran (retry from the step it was on)".into(),
            );
            for s in &mut r.steps {
                if s.status == StepStatus::Running {
                    s.status = StepStatus::Failed;
                    s.detail = Some("interrupted".into());
                }
            }
            let _ = save(project, &r);
        }
    }
}

#[allow(clippy::cast_precision_loss)]
fn now() -> f64 {
    now_ms() as f64
}

/// How the caller follows a run.
pub struct Hooks<'a> {
    /// The record after every change.
    pub on_update: &'a mut dyn FnMut(&PublishRun),
    pub on_line: &'a mut dyn FnMut(&str),
    /// Asked before a `confirm` step runs (blocking); `false` stops the run.
    pub confirm: &'a mut dyn FnMut(&PublishRun) -> bool,
    pub cancelled: &'a AtomicBool,
}

/// A new run of `pipeline` with `given` inputs: the preview (`dry`) or the real thing.
pub fn start(
    project: &Project,
    pipeline: &Pipeline,
    given: &Map<String, Value>,
    dry: bool,
    by: &str,
    host: &dyn Host,
    hooks: &mut Hooks<'_>,
) -> Result<PublishRun> {
    let p = plan(project, pipeline, given)?;
    if let Some(first) = p.problems.iter().find(|c| c.level == CheckLevel::Error) {
        return Err(Error::Invalid(format!(
            "the pipeline has problems: {}",
            first.message
        )));
    }
    let id = {
        let base = format!(
            "{}-{}{}",
            crate::run::stamp(),
            pipeline.target,
            if dry { "-preview" } else { "" }
        );
        let mut id = base.clone();
        let mut n = 2;
        while run_dir(project, &id).exists() {
            id = format!("{base}-{n}");
            n += 1;
        }
        id
    };
    let run = PublishRun {
        id,
        target: pipeline.target.clone(),
        preview: dry,
        status: RunStatus::Running,
        by: by.to_owned(),
        inputs: p.inputs.clone(),
        steps: p
            .lines
            .iter()
            .map(|l| StepRun {
                index: l.index,
                uses: l.uses.clone(),
                text: l.text.clone(),
                status: if l.skipped {
                    StepStatus::Skipped
                } else {
                    StepStatus::Pending
                },
                detail: None,
                link: None,
                confirm: l.confirm,
                output: Map::new(),
            })
            .collect(),
        started: now(),
        finished: None,
        error: None,
        at: None,
    };
    execute(project, pipeline, run, host, hooks)
}

/// Runs a failed or stopped apply again from the step it stopped at; the steps before it keep
/// their results and values. `extra` adds inputs (a Steam Guard code).
pub fn retry(
    project: &Project,
    id: &str,
    extra: &Map<String, Value>,
    host: &dyn Host,
    hooks: &mut Hooks<'_>,
) -> Result<PublishRun> {
    let mut run = get(project, id)?;
    if run.preview {
        return Err(Error::Invalid(
            "a preview isn't retried: preview again".into(),
        ));
    }
    if !matches!(run.status, RunStatus::Failed | RunStatus::Stopped) {
        return Err(Error::Invalid(format!(
            "run {id} is {:?}: nothing to retry",
            run.status
        )));
    }
    let pipeline = super::load(project, &run.target)?
        .ok_or_else(|| Error::Invalid(format!("{} has no pipeline any more", run.target)))?;
    if pipeline.steps.len() != run.steps.len()
        || pipeline
            .steps
            .iter()
            .zip(&run.steps)
            .any(|(s, r)| s.uses != r.uses)
    {
        return Err(Error::Invalid(
            "the pipeline changed since this run: start a new one (steps that already shipped are on the store)".into(),
        ));
    }
    run.inputs.extend(extra.clone());
    for s in &mut run.steps {
        if matches!(s.status, StepStatus::Failed | StepStatus::Running) {
            s.status = StepStatus::Pending;
            s.detail = None;
        }
    }
    run.status = RunStatus::Running;
    run.error = None;
    run.finished = None;
    run.at = None;
    execute(project, &pipeline, run, host, hooks)
}

#[allow(clippy::too_many_lines)]
fn execute(
    project: &Project,
    pipeline: &Pipeline,
    mut run: PublishRun,
    host: &dyn Host,
    hooks: &mut Hooks<'_>,
) -> Result<PublishRun> {
    let mut target = crate::target::load(project, &pipeline.target)?;
    let mut vars = base_vars(project, &target);
    vars.extend(run.inputs.clone());
    // A retry starts with what the steps that ran gave.
    for s in &run.steps {
        if s.status == StepStatus::Ok {
            vars.extend(s.output.clone());
        }
    }
    let dir = run_dir(project, &run.id);
    std::fs::create_dir_all(&dir).map_err(|e| Error::io(dir.display().to_string(), e))?;
    let log_path = dir.join("log.txt");
    let mut log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| Error::io(log_path.display().to_string(), e))?;
    save(project, &run)?;
    (hooks.on_update)(&run);

    for i in 0..run.steps.len() {
        if run.steps[i].status != StepStatus::Pending {
            continue;
        }
        let spec = &pipeline.steps[i];
        // `when` again: earlier steps may have changed what it reads.
        if !expr::holds(spec.when.as_deref(), &vars) {
            run.steps[i].status = StepStatus::Skipped;
            continue;
        }
        if hooks.cancelled.load(Ordering::SeqCst) {
            run.status = RunStatus::Stopped;
            run.error = Some("stopped".into());
            run.at = Some(run.steps[i].index);
            break;
        }
        let Some(step) = steps::get(&spec.uses) else {
            continue;
        };
        if !run.preview && run.steps[i].confirm {
            run.status = RunStatus::Confirm;
            run.at = Some(run.steps[i].index);
            save(project, &run)?;
            (hooks.on_update)(&run);
            if !(hooks.confirm)(&run) {
                run.status = RunStatus::Stopped;
                run.error = Some(format!("not confirmed: {}", run.steps[i].text));
                break;
            }
            run.status = RunStatus::Running;
            run.at = None;
        }
        let args = match expr::fill(&Value::Object(spec.args.clone()), &vars) {
            Value::Object(o) => o,
            _ => Map::new(),
        };
        run.steps[i].text = match &spec.label {
            Some(label) => format!("{label}: {}", step.describe(&args, &vars)),
            None => step.describe(&args, &vars),
        };
        run.steps[i].status = StepStatus::Running;
        save(project, &run)?;
        (hooks.on_update)(&run);
        let header = format!(
            "▸ {}{}",
            if run.preview { "[dry run] " } else { "" },
            run.steps[i].text
        );
        let _ = writeln!(log_file, "{header}");
        (hooks.on_line)(&header);
        let result = {
            let mut line = |l: &str| {
                let _ = writeln!(log_file, "  {l}");
                (hooks.on_line)(l);
            };
            let mut ctx = StepCtx {
                project,
                target: target.clone(),
                vars: &mut vars,
                host,
                line: &mut line,
                cancelled: hooks.cancelled,
                dry: run.preview,
            };
            let r = step.run(&mut ctx, &args);
            target = ctx.target;
            r
        };
        match result {
            Ok(out) => {
                vars.extend(out.set.clone());
                let s = &mut run.steps[i];
                s.status = StepStatus::Ok;
                let _ = writeln!(log_file, "  ✓ {}", out.detail);
                s.detail = Some(out.detail);
                s.link = out.link;
                s.output = out.set;
            }
            Err(err) => {
                let msg = err.to_string();
                let _ = writeln!(log_file, "  ✗ {msg}");
                (hooks.on_line)(&format!("✗ {msg}"));
                let s = &mut run.steps[i];
                s.status = StepStatus::Failed;
                s.detail = Some(msg.clone());
                run.status = RunStatus::Failed;
                run.error = Some(format!("{}: {msg}", run.steps[i].text));
                run.at = Some(run.steps[i].index);
                break;
            }
        }
        save(project, &run)?;
        (hooks.on_update)(&run);
    }
    if run.status == RunStatus::Running {
        run.status = RunStatus::Done;
    }
    run.finished = Some(now());
    save(project, &run)?;
    if !run.preview {
        append_history(project, &run);
    }
    (hooks.on_update)(&run);
    Ok(run)
}

/// `.mosim/local/build/publish.jsonl`: one line per apply.
fn append_history(project: &Project, run: &PublishRun) {
    let path = project.local_dir().join("build/publish.jsonl");
    let line = serde_json::json!({
        "id": run.id,
        "target": run.target,
        "by": run.by,
        "at": run.finished,
        "status": run.status,
        "inputs": run.inputs,
        "steps": run.steps.iter().map(|s| serde_json::json!({
            "use": s.uses, "status": s.status, "detail": s.detail, "link": s.link,
        })).collect::<Vec<_>>(),
    });
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(f, "{line}");
    }
}

/// A passed preview of the same target and inputs, recent enough to apply (30 minutes).
pub fn previewed(
    project: &Project,
    id: &str,
    target: &str,
    inputs: &Map<String, Value>,
) -> Result<PublishRun> {
    let run = get(project, id)?;
    let fresh = run.finished.is_some_and(|f| now() - f < 30.0 * 60_000.0);
    if !run.preview || run.target != target {
        return Err(Error::Invalid(format!("{id} isn't a preview of {target}")));
    }
    if run.status != RunStatus::Done {
        return Err(Error::Invalid(
            "the preview didn't pass: fix what it says and preview again".into(),
        ));
    }
    if !fresh {
        return Err(Error::Invalid(
            "the preview is over 30 minutes old: preview again".into(),
        ));
    }
    let differs = inputs
        .iter()
        .any(|(k, v)| run.inputs.get(k).is_some_and(|p| p != v));
    if differs {
        return Err(Error::Invalid(
            "the inputs changed since the preview: preview again".into(),
        ));
    }
    Ok(run)
}

/// A failing check for a run that can't continue (for the CLI's output).
#[must_use]
pub fn summary(run: &PublishRun) -> Vec<String> {
    run.steps
        .iter()
        .map(|s| {
            let mark = match s.status {
                StepStatus::Ok => "✓",
                StepStatus::Failed => "✗",
                StepStatus::Skipped => "–",
                StepStatus::Running => "…",
                StepStatus::Pending => "·",
            };
            format!(
                "{mark} {}{}{}",
                s.text,
                s.detail
                    .as_deref()
                    .map(|d| format!(": {d}"))
                    .unwrap_or_default(),
                s.link
                    .as_deref()
                    .map(|l| format!(" ({l})"))
                    .unwrap_or_default()
            )
        })
        .collect()
}
