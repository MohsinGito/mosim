//! Build steps: `checks`, `build`, `gate`, `version.bump`, `git.tag`, `git.require-clean`.

use std::path::Path;
use std::time::Duration;

use mosim_project::Project;
use serde_json::{Map, Value};

use super::{PublishStep, StepCtx, StepGroup, StepOutput, arg, need, require, version_line};
use crate::checks::CheckLevel;
use crate::doctor::ReadyStatus;
use crate::target::{Profile, Target};
use crate::{Error, Result, format_bytes};

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(root)
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// `checks`: the target's Ready card, store rules and catalog, and the pipeline's own checks.
/// Errors stop the run.
pub struct Checks;

impl PublishStep for Checks {
    fn id(&self) -> &'static str {
        "checks"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Build
    }
    fn summary(&self) -> &'static str {
        "The free checks a release must pass: Ready card, store rules, catalog, the pipeline itself"
    }
    fn args(&self) -> &'static str {
        "level?: release | dev"
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!("Run the {} checks", arg(args, "level").unwrap_or("release"))
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let release = arg(args, "level") != Some("dev");
        let facts = ctx.host.facts();
        let mut errors: Vec<String> = crate::doctor::doctor(ctx.project, &ctx.target, &facts)
            .into_iter()
            .filter(|r| r.status == ReadyStatus::Error && r.id != "publish")
            .map(|r| format!("{}: {}", r.label, r.detail))
            .collect();
        let mut warnings = 0usize;
        if release {
            let mut found = crate::rules::store_rules(ctx.project, &ctx.target, &facts);
            found.extend(crate::rules::catalog(
                ctx.project,
                &ctx.target,
                Profile::Release,
            ));
            if let Ok(Some(p)) = super::super::load(ctx.project, &ctx.target.id) {
                found.extend(super::super::check(ctx.project, &p));
            }
            for c in found {
                match c.level {
                    CheckLevel::Error => errors.push(c.message),
                    CheckLevel::Warning => warnings += 1,
                    CheckLevel::Info => {}
                }
            }
        }
        for e in &errors {
            ctx.say(&format!("error: {e}"));
        }
        if errors.is_empty() {
            Ok(StepOutput::said(if warnings == 0 {
                "every check passes".to_owned()
            } else {
                format!("checks pass, {warnings} warning(s)")
            })
            .set("checks", Value::String("pass".into())))
        } else {
            Err(Error::Invalid(format!(
                "{} check(s) fail: {}",
                errors.len(),
                errors.join("; ")
            )))
        }
    }
}

/// `build`: a build of the target (release by default) that the next steps ship.
pub struct Build;

impl PublishStep for Build {
    fn id(&self) -> &'static str {
        "build"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Build
    }
    fn summary(&self) -> &'static str {
        "Builds the target; later steps ship this build"
    }
    fn args(&self) -> &'static str {
        "profile?: release | profile"
    }
    fn sets(&self) -> &'static [&'static str] {
        &["artifact", "size", "buildId"]
    }
    fn check(&self, _p: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        match arg(args, "profile") {
            None | Some("release" | "profile") => Vec::new(),
            Some(p) => vec![format!("profile {p:?}: publish builds release or profile")],
        }
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        let next = vars
            .get("build")
            .and_then(Value::as_u64)
            .map_or_else(String::new, |b| format!(" ({})", b + 1));
        format!(
            "Build {} {}{next}",
            arg(args, "profile").unwrap_or("release"),
            vars.get("version")
                .map(super::super::expr::display)
                .unwrap_or_default()
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let profile =
            Profile::parse(arg(args, "profile").unwrap_or("release")).unwrap_or(Profile::Release);
        if ctx.dry {
            return Ok(match super::last_release(ctx.project, &ctx.target.id) {
                Some(last) => {
                    // Later dry runs check against the last release build.
                    let mut out = StepOutput::said(format!(
                        "will build {} {} ({}); dry runs use the last one, {}",
                        profile.as_str(),
                        ctx.target.identity.version,
                        ctx.target.identity.build + 1,
                        last.id
                    ));
                    if let Some(a) = &last.artifact {
                        out = out.set("artifact", ctx.project.root().join(a).display().to_string());
                    }
                    if let Some(d) = last.download {
                        out = out.set("size", d);
                    }
                    out
                }
                None => StepOutput::said(format!(
                    "will build {}: there is no release build yet",
                    profile.as_str()
                ))
                .set("artifact.pending", true),
            }
            .set("build", ctx.target.identity.build + 1));
        }
        let target_id = ctx.target.id.clone();
        let record = {
            let line = &mut *ctx.line;
            ctx.host.build(&target_id, profile, line)?
        };
        if record.status != crate::BuildStatus::Ok {
            return Err(Error::Invalid(format!(
                "build {} failed in step \"{}\": {}",
                record.id,
                record.step.as_deref().unwrap_or("?"),
                record.error.as_deref().unwrap_or("see its log")
            )));
        }
        ctx.target = crate::target::load(ctx.project, &target_id)?;
        let artifact = record
            .artifact
            .as_deref()
            .map(|a| ctx.project.root().join(a).display().to_string())
            .ok_or_else(|| Error::Invalid("the build made no artifact".into()))?;
        let mut out = StepOutput::said(format!(
            "built {} ({}){}",
            record.version,
            record.build,
            record
                .download
                .map(|d| format!(" · {}", format_bytes(d)))
                .unwrap_or_default()
        ))
        .set("artifact", artifact)
        .set("build", record.build)
        .set("version", record.version.clone())
        .set("buildId", record.id.clone());
        if let Some(d) = record.download {
            out = out.set("size", d);
        }
        Ok(out)
    }
}

/// `gate`: the game's own gate (tests, typecheck) on this commit.
pub struct Gate;

impl PublishStep for Gate {
    fn id(&self) -> &'static str {
        "gate"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Build
    }
    fn summary(&self) -> &'static str {
        "The game's gate commands (project.json) pass on this commit"
    }
    fn describe(&self, _: &Map<String, Value>, _: &Map<String, Value>) -> String {
        "Run the gate".into()
    }
    fn run(&self, ctx: &mut StepCtx<'_>, _args: &Map<String, Value>) -> Result<StepOutput> {
        use mosim_engine::checks::CheckStatus;
        let report = mosim_engine::checks::gate::run(ctx.project, Duration::from_secs(600));
        for s in &report.steps {
            ctx.say(&format!("{} {}", if s.ok { "✓" } else { "✗" }, s.cmd));
        }
        match report.status {
            CheckStatus::Fail => Err(Error::Invalid(format!(
                "the gate fails: {}",
                report.summary
            ))),
            _ => Ok(StepOutput::said(report.summary)),
        }
    }
}

/// The next version: `patch`, `minor`, `major` or a literal `1.5.0`.
#[must_use]
pub fn bump(version: &str, to: &str) -> Option<String> {
    if crate::checks::is_version(to) {
        return Some(to.to_owned());
    }
    let core = version.split(['-', '+']).next()?;
    let mut p: Vec<u64> = core
        .split('.')
        .map(|n| n.parse().ok())
        .collect::<Option<_>>()?;
    if p.len() != 3 {
        return None;
    }
    match to {
        "major" => p = vec![p[0] + 1, 0, 0],
        "minor" => p = vec![p[0], p[1] + 1, 0],
        "patch" => p[2] += 1,
        _ => return None,
    }
    Some(format!("{}.{}.{}", p[0], p[1], p[2]))
}

/// `version.bump`: the target's version (`patch`, `minor`, `major` or `1.5.0`).
pub struct VersionBump;

impl PublishStep for VersionBump {
    fn id(&self) -> &'static str {
        "version.bump"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Build
    }
    fn summary(&self) -> &'static str {
        "Raises the target's version before it builds"
    }
    fn args(&self) -> &'static str {
        "to: patch | minor | major | 1.5.0"
    }
    fn check(&self, _p: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        require(args, &["to"])
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        let from = vars
            .get("version")
            .map(super::super::expr::display)
            .unwrap_or_default();
        let to = arg(args, "to").unwrap_or("patch");
        match bump(&from, to) {
            Some(next) => format!("Version {from} → {next}"),
            None => format!("Version {from} → {to}"),
        }
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let to = need(args, "to")?;
        let from = ctx.target.identity.version.clone();
        let next = bump(&from, to)
            .ok_or_else(|| Error::Invalid(format!("can't bump {from} to {to:?}")))?;
        if ctx.dry {
            return Ok(StepOutput::said(format!("will set {next}")).set("version", next));
        }
        let mut t = crate::target::load(ctx.project, &ctx.target.id)?;
        t.identity.version.clone_from(&next);
        crate::target::write(ctx.project, &t)?;
        ctx.target = t;
        Ok(StepOutput::said(format!("{from} → {next}")).set("version", next))
    }
}

/// `git.tag`: tags this commit (and pushes the tag with `push: true`).
pub struct GitTag;

impl PublishStep for GitTag {
    fn id(&self) -> &'static str {
        "git.tag"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Build
    }
    fn summary(&self) -> &'static str {
        "Tags the commit that shipped"
    }
    fn args(&self) -> &'static str {
        "name, message?, push?: bool"
    }
    fn check(&self, _p: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        require(args, &["name"])
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        let push = args.get("push").and_then(Value::as_bool).unwrap_or(false);
        format!(
            "Tag {}{}",
            arg(args, "name").unwrap_or("?"),
            if push { " and push it" } else { "" }
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let name = need(args, "name")?.to_owned();
        let root = ctx.project.root().to_owned();
        if git(&root, &["rev-parse", "--git-dir"]).is_none() {
            return Err(Error::Invalid("the project isn't a git repository".into()));
        }
        if git(&root, &["check-ref-format", &format!("refs/tags/{name}")]).is_none() {
            return Err(Error::Invalid(format!("{name:?} isn't a valid tag name")));
        }
        if git(
            &root,
            &["rev-parse", "-q", "--verify", &format!("refs/tags/{name}")],
        )
        .is_some()
        {
            return Err(Error::Invalid(format!("tag {name} already exists")));
        }
        if ctx.dry {
            return Ok(StepOutput::said(format!("will tag {name}")));
        }
        let message = arg(args, "message").map_or_else(
            || format!("{} {}", ctx.target.id, version_line(ctx.vars)),
            str::to_owned,
        );
        let git_bin = std::path::PathBuf::from("git");
        ctx.exec(
            &git_bin,
            &[
                "tag".into(),
                "-a".into(),
                name.clone(),
                "-m".into(),
                message,
            ],
            &[],
            None,
        )?;
        if args.get("push").and_then(Value::as_bool).unwrap_or(false) {
            ctx.exec(
                &git_bin,
                &["push".into(), "origin".into(), name.clone()],
                &[],
                None,
            )?;
        }
        Ok(StepOutput::said(format!("tagged {name}")).set("tag", name))
    }
}

/// `git.require-clean`: no uncommitted changes (Mosim's local files aside).
pub struct GitRequireClean;

impl PublishStep for GitRequireClean {
    fn id(&self) -> &'static str {
        "git.require-clean"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Build
    }
    fn summary(&self) -> &'static str {
        "Stops when there are uncommitted changes, so what ships is a commit"
    }
    fn describe(&self, _: &Map<String, Value>, _: &Map<String, Value>) -> String {
        "Require a clean working tree".into()
    }
    fn run(&self, ctx: &mut StepCtx<'_>, _args: &Map<String, Value>) -> Result<StepOutput> {
        let status = git(ctx.project.root(), &["status", "--porcelain"])
            .ok_or_else(|| Error::Invalid("the project isn't a git repository".into()))?;
        let dirty: Vec<&str> = status
            .lines()
            .filter(|l| !l.get(3..).unwrap_or("").starts_with(".mosim/local"))
            .collect();
        if dirty.is_empty() {
            Ok(StepOutput::said("working tree clean"))
        } else {
            Err(Error::Invalid(format!(
                "{} uncommitted change(s): {}",
                dirty.len(),
                dirty
                    .iter()
                    .take(5)
                    .map(|l| l.get(3..).unwrap_or(l))
                    .collect::<Vec<_>>()
                    .join(", ")
            )))
        }
    }
}
