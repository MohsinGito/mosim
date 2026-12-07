//! Flow steps: `wait` (for a store's status, polled and shown live) and `confirm` (a second
//! confirm before a risky step). `when` and `ask` are part of every pipeline, not steps.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use mosim_project::Project;
use serde_json::{Map, Value};

use super::{PublishStep, StepCtx, StepGroup, StepOutput, arg, num};
use crate::target::Target;
use crate::{Error, Result};

/// What `wait` can wait for.
const WAITS: &[&str] = &["seconds", "appstore.processing", "appstore.review"];

/// `wait`: polls until a store says it's ready (a build processed, a review passed).
pub struct Wait;

impl PublishStep for Wait {
    fn id(&self) -> &'static str {
        "wait"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Flow
    }
    fn summary(&self) -> &'static str {
        "Waits for a store status (a build processed, a review passed), polled and shown live"
    }
    fn args(&self) -> &'static str {
        "for: seconds | appstore.processing | appstore.review, seconds?, timeout? (minutes)"
    }
    fn account(&self, args: &Map<String, Value>) -> Option<&'static str> {
        arg(args, "for")
            .filter(|f| f.starts_with("appstore."))
            .map(|_| "app-store-connect")
    }
    fn check(&self, _p: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        match arg(args, "for") {
            Some(f) if WAITS.contains(&f) => Vec::new(),
            Some(f) => vec![format!("can't wait for {f:?} (only {})", WAITS.join(", "))],
            None => vec!["needs `for`".into()],
        }
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        match arg(args, "for") {
            Some("seconds") => format!("Wait {} s", num(args, "seconds").unwrap_or(60.0)),
            Some("appstore.processing") => "Wait for App Store Connect to process the build".into(),
            Some("appstore.review") => "Wait for App Review".into(),
            other => format!("Wait for {}", other.unwrap_or("?")),
        }
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let what = arg(args, "for").unwrap_or("seconds").to_owned();
        if ctx.dry {
            if what.starts_with("appstore.") {
                super::apple::session(ctx)?;
            }
            return Ok(StepOutput::said(format!(
                "will {}",
                self.describe(args, ctx.vars).to_lowercase()
            )));
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let timeout = Duration::from_secs((num(args, "timeout").unwrap_or(60.0) * 60.0) as u64);
        let started = Instant::now();
        if what == "seconds" {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let secs = num(args, "seconds").unwrap_or(60.0) as u64;
            for _ in 0..secs {
                if ctx.cancelled.load(Ordering::SeqCst) {
                    return Err(Error::Invalid("stopped".into()));
                }
                std::thread::sleep(Duration::from_secs(1));
            }
            return Ok(StepOutput::said(format!("waited {secs} s")));
        }
        let mut last = String::new();
        loop {
            if ctx.cancelled.load(Ordering::SeqCst) {
                return Err(Error::Invalid("stopped".into()));
            }
            let (done, state) = match what.as_str() {
                "appstore.processing" => super::apple::processing(ctx)?,
                _ => super::apple::review(ctx)?,
            };
            if state != last {
                ctx.say(&format!("status: {state}"));
                last.clone_from(&state);
            }
            if done {
                return Ok(StepOutput::said(state));
            }
            if started.elapsed() > timeout {
                return Err(Error::Invalid(format!(
                    "still {state} after {} minutes: retry this step later",
                    timeout.as_secs() / 60
                )));
            }
            for _ in 0..30 {
                if ctx.cancelled.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }
}

/// `confirm`: asks the user again before the steps after it (the run pauses here).
pub struct Confirm;

impl PublishStep for Confirm {
    fn id(&self) -> &'static str {
        "confirm"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Flow
    }
    fn summary(&self) -> &'static str {
        "Pauses for a second confirm before what comes next (any step can also say `confirm: true`)"
    }
    fn args(&self) -> &'static str {
        "text?"
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!("Ask again: {}", arg(args, "text").unwrap_or("continue?"))
    }
    fn run(&self, _ctx: &mut StepCtx<'_>, _args: &Map<String, Value>) -> Result<StepOutput> {
        Ok(StepOutput::said("confirmed"))
    }
}
