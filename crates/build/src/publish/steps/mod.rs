//! The step library (doc 16, Step library): every built-in publish step is a plugin, like
//! `Harness` and the engine builders: one file in `steps/` (a family that shares an API shares
//! a file) plus one line in [`all`]. Every step can dry-run: store calls validate without
//! committing, `game.fn` gets `dryRun: true`.

pub mod apple;
pub mod build;
pub mod flow;
pub mod itch;
pub mod mosim;
pub mod play;
pub mod services;
pub mod steam;
pub mod web;

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::AtomicBool;

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::http::Http;
use crate::run::BuildRecord;
use crate::secrets::Secrets;
use crate::target::{Profile, Target};
use crate::{Error, Result};

/// Where a step sits in the library.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum StepGroup {
    Build,
    Stores,
    WebHosts,
    GameServices,
    Mosim,
    Flow,
}

/// A step in the library, for the UI and the agent's brief.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StepInfo {
    pub id: String,
    pub group: StepGroup,
    pub summary: String,
    /// Its arguments, as the pipeline writes them.
    pub args: String,
}

/// What the run gives a step that only the caller has: secrets, HTTP, builds, confirmation.
pub trait Host: Send + Sync {
    fn secrets(&self) -> &dyn Secrets;
    fn http(&self) -> &dyn Http;
    /// Builds the target with a profile (blocking), streaming its log.
    fn build(
        &self,
        target: &str,
        profile: Profile,
        line: &mut dyn FnMut(&str),
    ) -> Result<BuildRecord>;
    /// What the index knows about the code (for the checks step).
    fn facts(&self) -> crate::CodeFacts {
        crate::CodeFacts::default()
    }
}

/// What a step runs with.
pub struct StepCtx<'a> {
    pub project: &'a Project,
    /// The target as it is now (a build or version bump reloads it).
    pub target: Target,
    /// The run's values: inputs, `version`, `build`, `artifact`…; a step's output adds to them.
    pub vars: &'a mut Map<String, Value>,
    pub host: &'a dyn Host,
    pub line: &'a mut dyn FnMut(&str),
    pub cancelled: &'a AtomicBool,
    /// A dry run: validate, change nothing.
    pub dry: bool,
}

impl StepCtx<'_> {
    pub fn say(&mut self, text: &str) {
        (self.line)(text);
    }

    #[must_use]
    pub fn http(&self) -> &dyn Http {
        self.host.http()
    }

    /// An account's fields.
    pub fn account(&self, kind: &str) -> Result<Map<String, Value>> {
        super::accounts::read(self.host.secrets(), kind)
    }

    /// The artifact this run ships: the one its build step made, else the last good release
    /// build's (a dry run before anything is built).
    pub fn artifact(&self) -> Result<PathBuf> {
        if let Some(a) = self.vars.get("artifact").and_then(Value::as_str) {
            return Ok(PathBuf::from(a));
        }
        last_release(self.project, &self.target.id)
            .and_then(|r| r.artifact.map(|a| self.project.root().join(a)))
            .ok_or_else(|| {
                Error::Invalid(format!(
                    "{} has no release build yet: add a build step or build it first",
                    self.target.id
                ))
            })
    }

    /// A dry run before the run's build step has made anything: steps check their account and
    /// say what they will do with the new build.
    #[must_use]
    pub fn pending(&self) -> bool {
        self.dry && self.vars.get("artifact.pending").and_then(Value::as_bool) == Some(true)
    }

    /// The symbols folder of the build this run ships.
    #[must_use]
    pub fn symbols(&self) -> Option<PathBuf> {
        let artifact = self.artifact().ok()?;
        let dir = artifact.parent()?.join("symbols");
        dir.is_dir().then_some(dir)
    }

    pub fn var_str(&self, key: &str) -> String {
        self.vars
            .get(key)
            .map(super::expr::display)
            .unwrap_or_default()
    }

    /// Runs a program, streaming its output; fails with its first error line.
    pub fn exec(
        &mut self,
        program: &Path,
        args: &[String],
        env: &[(String, String)],
        cwd: Option<&Path>,
    ) -> Result<Vec<String>> {
        let mut cmd = Command::new(program);
        cmd.args(args)
            .env_remove("MOSIM_TOKEN")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(dir) = cwd.or_else(|| Some(self.project.root())) {
            cmd.current_dir(dir);
        }
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| Error::Invalid(format!("couldn't start {}: {e}", program.display())))?;
        let mut lines = Vec::new();
        for l in crate::run::read_lines(&mut child) {
            (self.line)(&l);
            lines.push(l);
        }
        let status = child
            .wait()
            .map_err(|e| Error::io(program.display().to_string(), e))?;
        if !status.success() {
            let why = crate::report::first_error(&lines)
                .or_else(|| lines.iter().rev().find(|l| !l.trim().is_empty()).cloned())
                .unwrap_or_else(|| format!("{} failed", program.display()));
            return Err(Error::Invalid(why));
        }
        Ok(lines)
    }
}

/// The last good release build of a target.
#[must_use]
pub fn last_release(project: &Project, target: &str) -> Option<BuildRecord> {
    crate::run::list(project, target, 20).into_iter().find(|r| {
        r.profile == Profile::Release && r.status == crate::BuildStatus::Ok && r.artifact.is_some()
    })
}

/// What a step did: one line, maybe a link (the store's page), and values for later steps.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct StepOutput {
    pub detail: String,
    pub link: Option<String>,
    pub set: Map<String, Value>,
}

impl StepOutput {
    #[must_use]
    pub fn said(detail: impl Into<String>) -> Self {
        Self {
            detail: detail.into(),
            ..Self::default()
        }
    }

    #[must_use]
    pub fn link(mut self, link: impl Into<String>) -> Self {
        self.link = Some(link.into());
        self
    }

    #[must_use]
    pub fn set(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.set.insert(key.to_owned(), value.into());
        self
    }
}

pub trait PublishStep: Send + Sync {
    fn id(&self) -> &'static str;
    fn group(&self) -> StepGroup;
    /// What it does, in the library.
    fn summary(&self) -> &'static str;
    /// Its arguments, as a pipeline writes them (`track, rollout?, notes?`).
    fn args(&self) -> &'static str {
        ""
    }
    /// The account it needs.
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        None
    }
    /// Names it adds for later steps (`artifact` after `build`).
    fn sets(&self) -> &'static [&'static str] {
        &[]
    }
    /// What's wrong with its arguments, before anything runs (the free check).
    fn check(
        &self,
        _project: &Project,
        _target: &Target,
        _args: &Map<String, Value>,
    ) -> Vec<String> {
        Vec::new()
    }
    /// The plan's line for it, with templates filled ("Upload 1.4.0 (52) to Play · internal").
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String;
    /// Runs it, or with `ctx.dry` checks it would work without changing anything.
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput>;
}

/// Every built-in step.
#[must_use]
pub fn all() -> Vec<&'static dyn PublishStep> {
    vec![
        &build::Checks,
        &build::Build,
        &build::Gate,
        &build::VersionBump,
        &build::GitTag,
        &build::GitRequireClean,
        &play::PlayUpload,
        &apple::AppStoreUpload,
        &apple::TestFlightGroups,
        &apple::SubmitReview,
        &apple::Notarize,
        &steam::SteamUpload,
        &itch::ItchPush,
        &web::WebUpload,
        &web::CloudflarePages,
        &web::Netlify,
        &web::Vercel,
        &web::Ftp,
        &web::CdnPurge,
        &web::PortalZip,
        &services::CatalogSync,
        &services::SymbolsUpload,
        &services::RemoteConfigSet,
        &services::GameFn,
        &mosim::ReleaseShip,
        &mosim::NotesFromRelease,
        &mosim::StudioAttach,
        &mosim::Notify,
        &flow::Wait,
        &flow::Confirm,
    ]
}

#[must_use]
pub fn get(id: &str) -> Option<&'static dyn PublishStep> {
    all().into_iter().find(|s| s.id() == id)
}

/// The library, for the UI and briefs.
#[must_use]
pub fn infos() -> Vec<StepInfo> {
    all()
        .into_iter()
        .map(|s| StepInfo {
            id: s.id().to_owned(),
            group: s.group(),
            summary: s.summary().to_owned(),
            args: s.args().to_owned(),
        })
        .collect()
}

/// A string argument.
#[must_use]
pub fn arg<'a>(args: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// A required string argument.
pub fn need<'a>(args: &'a Map<String, Value>, key: &str) -> Result<&'a str> {
    arg(args, key).ok_or_else(|| Error::Invalid(format!("the step needs `{key}`")))
}

/// "needs `key`" when a required argument is missing (for [`PublishStep::check`]).
#[must_use]
pub fn require(args: &Map<String, Value>, keys: &[&str]) -> Vec<String> {
    keys.iter()
        .filter(|k| {
            args.get(**k)
                .is_none_or(|v| v.as_str().is_some_and(|s| s.trim().is_empty()))
        })
        .map(|k| format!("needs `{k}`"))
        .collect()
}

/// A number argument (a string that holds one counts).
#[must_use]
pub fn num(args: &Map<String, Value>, key: &str) -> Option<f64> {
    match args.get(key)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().trim_end_matches('%').parse().ok(),
        _ => None,
    }
}

/// `version (build)` from the run's values.
#[must_use]
pub fn version_line(vars: &Map<String, Value>) -> String {
    format!(
        "{} ({})",
        vars.get("version")
            .map(super::expr::display)
            .unwrap_or_default(),
        vars.get("build")
            .map(super::expr::display)
            .unwrap_or_default()
    )
}

/// A program on PATH or in the usual places; a clear error naming where to get it.
pub fn find_tool(name: &str, places: &[PathBuf], get: &str) -> Result<PathBuf> {
    which::which(name)
        .ok()
        .or_else(|| places.iter().find(|p| p.is_file()).cloned())
        .ok_or_else(|| Error::Invalid(format!("{name} isn't installed: {get}")))
}
