//! Running a build (doc 16, Builds): the builder's steps through the shell with their output
//! streamed, then packaging, the report and the checks. Every build is a folder in
//! `.mosim/local/build/<target>/<build>/` with `build.json`, `log.txt`, the artifact and
//! `symbols/`. The daemon and the CLI share this; the daemon passes hooks to stream and cancel.

use std::io::{BufRead as _, BufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::checks::{self, BuildCheck, CheckLevel};
use crate::report::{self, BuildReport};
use crate::target::{self, Profile};
use crate::{Error, Result, builder, now_ms, platform};

/// Builds kept per target; older ones are deleted.
pub const KEEP: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum BuildStatus {
    Running,
    /// Built and every check passed (warnings allowed).
    Ok,
    /// A step or a check failed: `step` says which.
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BuildRecord {
    /// `20261108-142233-release`: sortable, unique per target.
    pub id: String,
    pub target: String,
    pub platform: crate::PlatformId,
    pub profile: Profile,
    pub status: BuildStatus,
    /// Who started it: `user`, `agent`, `cli`.
    pub by: String,
    pub started: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub finished: Option<f64>,
    pub version: String,
    pub build: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub commit: Option<String>,
    /// The step running, or the one that failed (`checks` when only checks failed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub step: Option<String>,
    /// The first real error, or the checks that failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    /// The artifact, relative to the project root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub artifact: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub download: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub install: Option<u64>,
    /// Failed checks (errors only).
    #[serde(default)]
    pub failed_checks: u32,
    /// Where Run installed it, and how that went.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<DeviceRun>,
    /// Left out of lists; `build.get` returns it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub report: Option<BuildReport>,
}

/// A build installed and launched on a device by Run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceRun {
    pub device: String,
    pub name: String,
    pub ok: bool,
    /// The step that failed and why.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

impl BuildRecord {
    /// The record without its report, for lists.
    #[must_use]
    pub fn summary(&self) -> Self {
        Self {
            report: None,
            ..self.clone()
        }
    }

    #[must_use]
    pub fn duration_ms(&self) -> Option<f64> {
        self.finished.map(|f| f - self.started)
    }
}

/// How the caller follows a build: the record once it exists, every output line, the pid of
/// each step (to kill its tree), and a flag that cancels between steps (killing the pid stops
/// the running one).
pub struct Hooks<'a> {
    pub on_start: &'a mut dyn FnMut(&BuildRecord),
    pub on_line: &'a mut dyn FnMut(&str),
    pub on_step: &'a mut dyn FnMut(&str, Option<u32>),
    pub cancelled: &'a AtomicBool,
}

/// `.mosim/local/build/<target>/`.
#[must_use]
pub fn target_builds_dir(project: &Project, target: &str) -> PathBuf {
    project.local_dir().join("build").join(target)
}

fn record_dir(project: &Project, target: &str, id: &str) -> PathBuf {
    target_builds_dir(project, target).join(id)
}

fn save_record(project: &Project, record: &BuildRecord) -> Result<()> {
    let path = record_dir(project, &record.target, &record.id).join("build.json");
    fsutil::write_json(&path, record)?;
    Ok(())
}

/// The clock as `20261108-142233` (UTC): sortable, for ids and file names.
#[must_use]
pub fn stamp() -> String {
    let secs = i64::try_from(now_ms() / 1000).unwrap_or(0);
    let (y, mo, d) = civil(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    format!(
        "{y:04}{mo:02}{d:02}-{:02}{:02}{:02}",
        s / 3600,
        (s % 3600) / 60,
        s % 60
    )
}

/// A name unique within this process and moment, for temporary files.
#[must_use]
pub fn stamp_nanos() -> String {
    static COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let n = COUNT.fetch_add(1, Ordering::SeqCst);
    format!("{}-{nanos}-{n}", std::process::id())
}

/// A sortable id from the clock (UTC): `20261108-142233-release`.
fn new_id(project: &Project, target: &str, profile: Profile) -> String {
    let base = format!("{}-{}", stamp(), profile.as_str());
    let mut id = base.clone();
    let mut n = 2;
    while record_dir(project, target, &id).exists() {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
pub(crate) fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = u32::try_from(doy - (153 * mp + 2) / 5 + 1).unwrap_or(1);
    let m = u32::try_from(if mp < 10 { mp + 3 } else { mp - 9 }).unwrap_or(1);
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

#[allow(clippy::cast_precision_loss)]
fn now() -> f64 {
    now_ms() as f64
}

fn git_commit(root: &Path) -> Option<String> {
    if !root.join(".git").exists() {
        return None;
    }
    let out = Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .current_dir(root)
        .stderr(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .filter(|s| !s.is_empty())
}

fn shell(cmd: &str) -> Command {
    #[cfg(windows)]
    let c = {
        let mut c = Command::new("cmd");
        c.args(["/C", cmd]);
        c
    };
    #[cfg(not(windows))]
    let c = {
        let mut c = Command::new("sh");
        c.args(["-c", cmd]);
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut c, 0);
        c
    };
    c
}

/// Removes terminal colour codes from a log line.
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// Every line a child prints on stdout and stderr, as they come (the pipes are taken).
pub(crate) fn read_lines(child: &mut std::process::Child) -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel::<String>();
    if let Some(out) = child.stdout.take() {
        let tx = tx.clone();
        std::thread::spawn(move || {
            for l in BufReader::new(out)
                .lines()
                .map_while(std::result::Result::ok)
            {
                let _ = tx.send(l);
            }
        });
    }
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || {
            for l in BufReader::new(err)
                .lines()
                .map_while(std::result::Result::ok)
            {
                let _ = tx.send(l);
            }
        });
    }
    rx
}

/// Runs one step, sending each output line to `line`. Returns its exit success.
fn run_step(
    step: &builder::Step,
    env: &[(String, String)],
    line: &mut dyn FnMut(&str),
    on_pid: &mut dyn FnMut(Option<u32>),
) -> std::io::Result<bool> {
    if let Some(func) = &step.func {
        return Ok(match func(line) {
            Ok(()) => true,
            Err(err) => {
                line(&format!("error: {err}"));
                false
            }
        });
    }
    let mut cmd = shell(&step.cmd);
    cmd.current_dir(&step.cwd)
        .env_remove("MOSIM_TOKEN")
        .env("FORCE_COLOR", "0")
        .env("CI", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in env.iter().chain(&step.env) {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn()?;
    on_pid(Some(child.id()));
    for l in read_lines(&mut child) {
        line(&strip_ansi(&l));
    }
    let status = child.wait()?;
    on_pid(None);
    Ok(status.success())
}

/// What the caller knows that the build can't: how a dev build reaches the dev server and the
/// live link, and what a device needs.
#[derive(Debug, Clone, Default)]
pub struct RunOptions {
    /// The game URL a dev build loads, live link included
    /// (`http://localhost:5173/?mosim=game&mosimLink=…`). Only the running app knows it.
    pub dev_url: Option<String>,
    /// Package as this instead of the target's format (`apk`: devices can't install an `aab`).
    pub format: Option<String>,
    /// Build the game into the app even for a dev build that would load the dev server (the
    /// device can't reach this computer).
    pub bundle: bool,
    /// What the index knows about the code, for the capability and store checks.
    pub facts: crate::capabilities::CodeFacts,
    /// Build on another computer (a Mac for iOS): the host, its token, and the flag that
    /// cancels the remote build.
    pub remote: Option<(crate::remote::Remote, std::sync::Arc<AtomicBool>)>,
}

/// Builds `target` with `profile` (blocking). The record is written when the build starts (so
/// lists show it running) and when it ends. A failed step or check is a `Failed` record, not an
/// `Err`; `Err` means the build couldn't start.
pub fn run(
    project: &Project,
    target_id: &str,
    profile: Profile,
    by: &str,
    hooks: &mut Hooks<'_>,
) -> Result<BuildRecord> {
    run_with(
        project,
        target_id,
        profile,
        by,
        &RunOptions::default(),
        hooks,
    )
}

/// [`run`] with what the caller knows (the dev URL, a device's format).
#[allow(clippy::too_many_lines)]
pub fn run_with(
    project: &Project,
    target_id: &str,
    profile: Profile,
    by: &str,
    opts: &RunOptions,
    hooks: &mut Hooks<'_>,
) -> Result<BuildRecord> {
    let mut target = target::load(project, target_id)?;
    if let Some(format) = &opts.format {
        target
            .settings
            .insert("format".into(), serde_json::Value::String(format.clone()));
        if let Some(p) = target
            .profiles
            .get_mut(profile.as_str())
            .and_then(serde_json::Value::as_object_mut)
        {
            p.remove("format");
        }
    }
    let builder = builder::get(&target.builder)
        .ok_or_else(|| Error::Invalid(format!("unknown builder {:?}", target.builder)))?;
    let Some(plugin) = platform::get(target.platform) else {
        return Err(Error::Invalid(format!(
            "{} builds aren't available yet",
            platform::info(target.platform).label
        )));
    };
    let blocking: Vec<BuildCheck> = checks::identity(&target)
        .into_iter()
        .chain(checks::secrets(project))
        .collect();
    if let Some(first) = blocking.first() {
        return Err(Error::Invalid(first.message.clone()));
    }
    // A dev build that loads the game from the dev server doesn't build the game itself.
    let dev_server = plugin.uses_dev_server(&target, profile) && !opts.bundle;
    let mut steps = if dev_server || opts.remote.is_some() {
        Vec::new()
    } else {
        builder.steps(project, &target, profile)?
    };
    let build_number = if profile == Profile::Release {
        target.identity.build + 1
    } else {
        target.identity.build
    };

    let id = new_id(project, target_id, profile);
    let dir = record_dir(project, target_id, &id);
    std::fs::create_dir_all(&dir).map_err(|e| Error::io(dir.display().to_string(), e))?;
    let mut record = BuildRecord {
        id: id.clone(),
        target: target_id.to_owned(),
        platform: target.platform,
        profile,
        status: BuildStatus::Running,
        by: by.to_owned(),
        started: now(),
        finished: None,
        version: target.identity.version.clone(),
        build: build_number,
        commit: git_commit(project.root()),
        step: None,
        error: None,
        artifact: None,
        download: None,
        install: None,
        failed_checks: 0,
        device: None,
        report: None,
    };
    save_record(project, &record)?;
    (hooks.on_start)(&record);

    let built = (!dev_server).then(|| builder.output(project, &target, profile));
    let package_ctx = platform::PackageCtx {
        project,
        target: &target,
        profile,
        built: built.as_deref(),
        out: &dir,
        symbols: &dir.join("symbols"),
        build: build_number,
        dev_url: opts.dev_url.as_deref(),
    };
    let remote_record = std::sync::Arc::new(std::sync::Mutex::new(None));
    let more = if let Some((remote, cancel)) = &opts.remote {
        Ok(crate::remote::steps(
            project,
            &target,
            profile,
            remote,
            &dir,
            std::sync::Arc::clone(cancel),
            std::sync::Arc::clone(&remote_record),
        ))
    } else {
        plugin.package_steps(&package_ctx)
    };
    match more {
        Ok(more) => steps.extend(more),
        Err(err) => {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(err);
        }
    }

    let log_path = dir.join("log.txt");
    let mut log_file = std::fs::File::create(&log_path)
        .map_err(|e| Error::io(log_path.display().to_string(), e))?;
    let mut log: Vec<String> = Vec::new();
    let mut emit = |line: &str, log: &mut Vec<String>| {
        let _ = writeln!(log_file, "{line}");
        log.push(line.to_owned());
        (hooks.on_line)(line);
    };

    let env = step_env(&target, profile, build_number);
    for step in &steps {
        if hooks.cancelled.load(Ordering::SeqCst) {
            break;
        }
        record.step = Some(step.label.clone());
        let _ = save_record(project, &record);
        (hooks.on_step)(&step.label, None);
        emit(&format!("$ {}", step.cmd), &mut log);
        let label = step.label.clone();
        let ok = {
            let mut line = |l: &str| emit(l, &mut log);
            let mut on_pid = |pid| (hooks.on_step)(&label, pid);
            run_step(step, &env, &mut line, &mut on_pid)
        };
        if !matches!(ok, Ok(true)) {
            if let Err(err) = &ok {
                emit(&format!("could not start: {err}"), &mut log);
            }
            if hooks.cancelled.load(Ordering::SeqCst) {
                break;
            }
            record.status = BuildStatus::Failed;
            record.error = report::first_error(&log)
                .or_else(|| log.iter().rev().find(|l| !l.trim().is_empty()).cloned())
                .or_else(|| Some(format!("{} failed", step.label)));
            return finish(project, record);
        }
    }
    if hooks.cancelled.load(Ordering::SeqCst) {
        record.status = BuildStatus::Cancelled;
        emit("[cancelled]", &mut log);
        return finish(project, record);
    }

    // A remote build was packaged, measured and checked on the host: take its record.
    if opts.remote.is_some() {
        let taken = remote_record.lock().expect("remote lock poisoned").take();
        if let Some((remote, artifact)) = taken {
            adopt_remote(project, &mut target, &mut record, remote, &artifact)?;
        }
        return finish(project, record);
    }

    // Package, measure, check.
    record.step = Some("Package".into());
    (hooks.on_step)("Package", None);
    let lines = package_and_check(
        project,
        &mut target,
        profile,
        dev_server,
        &dir,
        &mut record,
        &log,
        &opts.facts,
    )?;
    for line in &lines {
        emit(line, &mut log);
    }
    finish(project, record)
}

/// Fills a build's record from the host's (a remote build): status, report, checks; the
/// artifact is the downloaded file. A release build takes its number like a local one.
fn adopt_remote(
    project: &Project,
    target: &mut target::Target,
    record: &mut BuildRecord,
    remote: BuildRecord,
    artifact: &Path,
) -> Result<()> {
    record.status = remote.status;
    record.step = remote.step;
    record.error = remote.error;
    record.report = remote.report;
    record.download = remote.download;
    record.install = remote.install;
    record.failed_checks = remote.failed_checks;
    record.artifact = project.relative(artifact).filter(|_| artifact.is_file());
    let built = record.status == BuildStatus::Ok || record.step.as_deref() == Some("checks");
    if record.profile == Profile::Release && built && record.build != target.identity.build {
        let mut saved = target::load(project, &target.id)?;
        saved.identity.build = record.build;
        target.identity.build = record.build;
        target::write(project, &saved)?;
    }
    Ok(())
}

/// What every step gets in its environment, so a game's build can read the target.
fn step_env(target: &target::Target, profile: Profile, build: u32) -> Vec<(String, String)> {
    vec![
        ("MOSIM_TARGET".to_owned(), target.id.clone()),
        (
            "MOSIM_PLATFORM".to_owned(),
            target.platform.as_str().to_owned(),
        ),
        ("MOSIM_PROFILE".to_owned(), profile.as_str().to_owned()),
        ("MOSIM_VERSION".to_owned(), target.identity.version.clone()),
        ("MOSIM_BUILD".to_owned(), build.to_string()),
    ]
}

/// Packages a finished build, measures it and runs the checks, filling in `record`. Returns the
/// lines to add to the log.
#[allow(clippy::too_many_arguments)]
fn package_and_check(
    project: &Project,
    target: &mut target::Target,
    profile: Profile,
    dev_server: bool,
    dir: &Path,
    record: &mut BuildRecord,
    log: &[String],
    facts: &crate::capabilities::CodeFacts,
) -> Result<Vec<String>> {
    let (Some(builder), Some(platform)) = (
        builder::get(&target.builder),
        platform::get(target.platform),
    ) else {
        return Err(Error::Invalid(
            "the target's builder or platform is gone".into(),
        ));
    };
    let built = builder.output(project, target, profile);
    let packaged = platform.package(
        target,
        profile,
        (!dev_server).then_some(built.as_path()),
        dir,
        &dir.join("symbols"),
    );
    let built = (!dev_server).then_some(built.as_path());
    let package = match packaged {
        Ok(p) => p,
        Err(err) => {
            record.status = BuildStatus::Failed;
            record.error = Some(err.to_string());
            return Ok(vec![err.to_string()]);
        }
    };
    let previous = previous_ok(project, &target.id, profile, &record.id);
    let mut report = report::build(
        &package.files,
        package.archive_bytes,
        previous
            .as_ref()
            .and_then(|p| Some((p.id.as_str(), p.report.as_ref()?))),
        log,
    );
    report.rigs = report::rig_sizes(project);
    report.rigs.sort_by_key(|r| std::cmp::Reverse(r.download));
    let mut found = checks::budget(target, &report);
    found.extend(checks::rig_budget(&report));
    found.extend(platform.checks(target, profile, &package.files, &report));
    found.extend(crate::capabilities::checks(target, profile, facts));
    if profile.optimized() {
        // A store's rules and the catalog matter for what ships, not for dev builds.
        found.extend(crate::rules::store_rules(project, target, facts));
        found.extend(crate::rules::catalog(project, target, profile));
    }
    if let Some(built) = built {
        found.extend(crate::rules::insecure_urls(built));
    }
    found.sort_by_key(|c| std::cmp::Reverse(c.level));
    report.checks = found;

    record.artifact = project.relative(&package.artifact);
    record.download = Some(report.download);
    record.install = Some(report.install);
    let errors: Vec<&str> = report
        .checks
        .iter()
        .filter(|c| c.level == CheckLevel::Error)
        .map(|c| c.message.as_str())
        .collect();
    record.failed_checks = u32::try_from(errors.len()).unwrap_or(u32::MAX);
    if errors.is_empty() {
        record.status = BuildStatus::Ok;
        record.step = None;
    } else {
        record.status = BuildStatus::Failed;
        record.step = Some("checks".into());
        record.error = Some(errors.join("\n"));
    }
    let lines = report
        .checks
        .iter()
        .map(|c| {
            let level = match c.level {
                CheckLevel::Error => "error",
                CheckLevel::Warning => "warning",
                CheckLevel::Info => "info",
            };
            format!("check {level}: {}", c.message)
        })
        .collect();
    record.report = Some(report);

    // A release build that built takes its number, even when a check failed: stores reject a
    // number twice, and the artifact carries it.
    // The file on disk, not `target`: a device run overrides the format in memory only.
    if profile == Profile::Release && record.build != target.identity.build {
        target.identity.build = record.build;
        let mut saved = target::load(project, &target.id)?;
        saved.identity.build = record.build;
        target::write(project, &saved)?;
    }
    Ok(lines)
}

fn finish(project: &Project, mut record: BuildRecord) -> Result<BuildRecord> {
    record.finished = Some(now());
    save_record(project, &record)?;
    prune(project, &record.target);
    Ok(record)
}

/// The last good build of the same target and profile before `except`, with its report.
fn previous_ok(
    project: &Project,
    target: &str,
    profile: Profile,
    except: &str,
) -> Option<BuildRecord> {
    list(project, target, usize::MAX)
        .into_iter()
        .filter(|r| r.id != except && r.profile == profile && r.report.is_some())
        .find(|r| r.status == BuildStatus::Ok || r.step.as_deref() == Some("checks"))
}

/// Installs and launches a finished build on a device (Run): the platform's steps, streamed
/// and appended to the build's log. The record says how it went.
pub fn run_on_device(
    project: &Project,
    record: &mut BuildRecord,
    device: &crate::devices::Device,
    steps: &[builder::Step],
    hooks: &mut Hooks<'_>,
) -> Result<()> {
    let dir = record_dir(project, &record.target, &record.id);
    let log_path = dir.join("log.txt");
    let mut log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| Error::io(log_path.display().to_string(), e))?;
    let mut emit = |line: &str| {
        let _ = writeln!(log_file, "{line}");
        (hooks.on_line)(line);
    };
    let mut run = DeviceRun {
        device: device.id.clone(),
        name: device.name.clone(),
        ok: true,
        error: None,
    };
    emit(&format!("▸ Run on {}", device.name));
    for step in steps {
        if hooks.cancelled.load(Ordering::SeqCst) {
            run.ok = false;
            run.error = Some("cancelled".into());
            break;
        }
        (hooks.on_step)(&step.label, None);
        emit(&format!("$ {}", step.cmd));
        let mut tail: Vec<String> = Vec::new();
        let label = step.label.clone();
        let ok = {
            let mut line = |l: &str| {
                tail.push(l.to_owned());
                emit(l);
            };
            let mut on_pid = |pid| (hooks.on_step)(&label, pid);
            run_step(step, &[], &mut line, &mut on_pid)
        };
        if !matches!(ok, Ok(true)) {
            let why = match ok {
                Err(e) => e.to_string(),
                _ => report::first_error(&tail)
                    .or_else(|| tail.last().cloned())
                    .unwrap_or_else(|| "failed".into()),
            };
            run.ok = false;
            run.error = Some(format!("{}: {why}", step.label));
            break;
        }
    }
    record.device = Some(run);
    save_record(project, record)
}

/// A target's builds, newest first, with reports.
#[must_use]
pub fn list(project: &Project, target: &str, limit: usize) -> Vec<BuildRecord> {
    let Ok(entries) = std::fs::read_dir(target_builds_dir(project, target)) else {
        return Vec::new();
    };
    let mut records: Vec<BuildRecord> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| fsutil::read_json(&e.path().join("build.json")).ok())
        .collect();
    records.sort_by(|a, b| {
        b.started
            .total_cmp(&a.started)
            .then_with(|| b.id.cmp(&a.id))
    });
    records.truncate(limit);
    records
}

/// One build with its report; `None` id means the latest.
pub fn get(project: &Project, target: &str, id: Option<&str>) -> Result<BuildRecord> {
    match id {
        Some(id) => fsutil::read_json(&record_dir(project, target, id).join("build.json"))
            .map_err(|_| Error::NotFound(format!("build {id} of {target}"))),
        None => list(project, target, 1)
            .into_iter()
            .next()
            .ok_or_else(|| Error::NotFound(format!("a build of {target}"))),
    }
}

/// A build's log lines; `None` id means the latest.
pub fn log(project: &Project, target: &str, id: Option<&str>) -> Result<Vec<String>> {
    let record = get(project, target, id)?;
    let path = record_dir(project, target, &record.id).join("log.txt");
    let text =
        std::fs::read_to_string(&path).map_err(|e| Error::io(path.display().to_string(), e))?;
    Ok(text.lines().map(str::to_owned).collect())
}

/// Deletes all but the newest [`KEEP`] builds of a target.
fn prune(project: &Project, target: &str) {
    for old in list(project, target, usize::MAX).into_iter().skip(KEEP) {
        let dir = record_dir(project, target, &old.id);
        if let Err(err) = std::fs::remove_dir_all(&dir) {
            tracing::warn!(%err, dir = %dir.display(), "could not delete an old build");
        }
    }
}

/// Builds left `running` by a process that died: shown as failed, and fixed on disk.
pub fn settle_interrupted(project: &Project, target: &str, live: &[String]) {
    for mut record in list(project, target, KEEP) {
        if record.status == BuildStatus::Running && !live.contains(&record.id) {
            record.status = BuildStatus::Failed;
            record.error = Some("Interrupted: Mosim stopped while it ran".into());
            if record.finished.is_none() {
                record.finished = Some(record.started);
            }
            let _ = save_record(project, &record);
        }
    }
}
