//! Mosim steps: `release.ship` (marks the release shipped, doc 23), `notes.from-release`
//! (what's new from the release's features), `studio.attach` (store shots from Studio into the
//! listing) and `notify` (Slack or Discord through a webhook).

use mosim_engine::releases::{self, FeatureStatus, ReleaseStatus, TaskStatus};
use mosim_project::Project;
use serde_json::{Map, Value, json};

use super::{PublishStep, StepCtx, StepGroup, StepOutput, arg, need, require, version_line};
use crate::publish::http::Request;
use crate::target::Target;
use crate::{Error, Result};

/// The release being shipped: `id`, or `current` (the one being worked on).
#[must_use]
pub fn release(project: &Project, which: &str) -> Option<releases::Release> {
    if which != "current" {
        return releases::load_release(project, which).ok();
    }
    let roadmap = releases::load_roadmap(project).ok()?;
    let all = releases::load_releases(project, &roadmap);
    releases::current(&all).cloned()
}

/// What's new: the release's notes when the user wrote them (Ship tab), else its done features
/// (else its accepted tasks), one line each.
#[must_use]
pub fn notes(release: &releases::Release) -> String {
    if !release.notes.trim().is_empty() {
        return release.notes.trim().to_owned();
    }
    let features: Vec<String> = release
        .features
        .iter()
        .filter(|f| f.status == FeatureStatus::Done)
        .map(|f| format!("• {}", f.title))
        .collect();
    if !features.is_empty() {
        return features.join("\n");
    }
    release
        .tasks
        .iter()
        .filter(|t| t.status == TaskStatus::Done)
        .map(|t| format!("• {}", t.title))
        .collect::<Vec<_>>()
        .join("\n")
}

fn which(args: &Map<String, Value>) -> &str {
    arg(args, "release").unwrap_or("current")
}

/// `release.ship`.
pub struct ReleaseShip;

impl PublishStep for ReleaseShip {
    fn id(&self) -> &'static str {
        "release.ship"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Mosim
    }
    fn summary(&self) -> &'static str {
        "Marks the release shipped"
    }
    fn args(&self) -> &'static str {
        "release?: current | <id>"
    }
    fn check(&self, project: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        let which = which(args);
        if release(project, which).is_none() {
            return vec![if which == "current" {
                "there is no release to ship".to_owned()
            } else {
                format!("there is no release {which:?}")
            }];
        }
        Vec::new()
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!("Mark release {} shipped", which(args))
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let r = release(ctx.project, which(args))
            .ok_or_else(|| Error::Invalid("there is no release to ship".into()))?;
        if ctx.dry {
            return Ok(StepOutput::said(format!(
                "will mark v{} {} shipped",
                r.version, r.name
            )));
        }
        releases::edit::update_release(
            ctx.project,
            &r.id,
            &releases::edit::ReleasePatch {
                status: Some(ReleaseStatus::Shipped),
                ..Default::default()
            },
        )
        .map_err(|e| Error::Invalid(e.to_string()))?;
        Ok(StepOutput::said(format!(
            "v{} {} shipped with {}",
            r.version,
            r.name,
            version_line(ctx.vars)
        ))
        .set("release.shipped", r.id))
    }
}

/// `notes.from-release`.
pub struct NotesFromRelease;

impl PublishStep for NotesFromRelease {
    fn id(&self) -> &'static str {
        "notes.from-release"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Mosim
    }
    fn summary(&self) -> &'static str {
        "Writes what's new from the release's features into `notes`"
    }
    fn args(&self) -> &'static str {
        "release?: current | <id>"
    }
    fn sets(&self) -> &'static [&'static str] {
        &["notes"]
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!("What's new from release {}", which(args))
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let r = release(ctx.project, which(args))
            .ok_or_else(|| Error::Invalid("there is no release".into()))?;
        let text = notes(&r);
        Ok(StepOutput::said(format!(
            "{} line(s) from v{} {}",
            text.lines().count(),
            r.version,
            r.name
        ))
        .set("notes", text))
    }
}

/// `studio.attach`.
pub struct StudioAttach;

impl PublishStep for StudioAttach {
    fn id(&self) -> &'static str {
        "studio.attach"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Mosim
    }
    fn summary(&self) -> &'static str {
        "Puts store shots from Studio (device captures) into the store listing's screenshots"
    }
    fn args(&self) -> &'static str {
        "max? (default 8), replace?: bool"
    }
    fn describe(&self, _args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        "Attach store shots from Studio".into()
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let dir = ctx.project.meta_dir().join("studio/device-captures");
        let mut shots: Vec<String> = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e == "png" || e == "jpg"))
            .filter_map(|p| ctx.project.relative(&p))
            .collect();
        shots.sort();
        shots.reverse();
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let max = super::num(args, "max").unwrap_or(8.0) as usize;
        shots.truncate(max);
        if shots.is_empty() {
            return Err(Error::Invalid(
                "Studio has no device captures: take some from Build › Device (Screenshot)".into(),
            ));
        }
        let replace = args
            .get("replace")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let mut touched = 0;
        for (locale, rel, listing) in crate::listing::list(ctx.project, &ctx.target.id) {
            let Ok(mut listing) = listing else {
                continue;
            };
            let path = ctx.project.root().join(&rel);
            let has = listing
                .get("screenshots")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty());
            if has && !replace {
                continue;
            }
            touched += 1;
            ctx.say(&format!("{locale}: {} shots", shots.len()));
            if !ctx.dry {
                listing["screenshots"] = json!(shots);
                mosim_project::fsutil::write_json(&path, &listing)?;
            }
        }
        Ok(StepOutput::said(format!(
            "{} {} shot(s) into {touched} listing(s)",
            if ctx.dry { "will put" } else { "put" },
            shots.len()
        )))
    }
}

/// `notify`.
pub struct Notify;

impl PublishStep for Notify {
    fn id(&self) -> &'static str {
        "notify"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Mosim
    }
    fn summary(&self) -> &'static str {
        "Posts a message to Slack or Discord through a webhook"
    }
    fn args(&self) -> &'static str {
        "to: discord | slack, text"
    }
    fn account(&self, args: &Map<String, Value>) -> Option<&'static str> {
        match arg(args, "to") {
            Some("slack") => Some("slack"),
            _ => Some("discord"),
        }
    }
    fn check(&self, _p: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        let mut out = require(args, &["to", "text"]);
        if let Some(t) = arg(args, "to")
            && t != "slack"
            && t != "discord"
        {
            out.push(format!("to {t:?}: slack or discord"));
        }
        out
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!(
            "Tell {}: {}",
            arg(args, "to").unwrap_or("?"),
            arg(args, "text").unwrap_or("")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let to = need(args, "to")?.to_owned();
        let text = need(args, "text")?.to_owned();
        let hook = crate::publish::accounts::need(&ctx.account(&to)?, &to, "webhook")?.to_owned();
        if ctx.dry {
            return Ok(StepOutput::said(format!("will post to {to}: {text}")));
        }
        let body = if to == "slack" {
            json!({ "text": text })
        } else {
            json!({ "content": text })
        };
        let res = ctx.http().send(&Request::post(hook).json(&body))?;
        if !res.ok() {
            return Err(Error::Invalid(format!("{to} said HTTP {}", res.status)));
        }
        Ok(StepOutput::said(format!("posted to {to}")))
    }
}
