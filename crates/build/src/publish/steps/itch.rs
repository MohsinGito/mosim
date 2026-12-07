//! itch.io: `itch.push` sends the build to a channel with butler (`butler push`), versioned
//! with the target's version. The dry run is `butler status`, which checks the key and the game.

use std::path::PathBuf;

use serde_json::{Map, Value};

use super::{
    PublishStep, StepCtx, StepGroup, StepOutput, arg, find_tool, need, require, version_line,
};
use crate::target::{PlatformId, Target};
use crate::{Error, Result};

fn default_channel(target: &Target) -> &'static str {
    match target.platform {
        PlatformId::Web => "html5",
        PlatformId::Android => "android",
        PlatformId::Ios => "ios",
        PlatformId::Macos => "mac",
        PlatformId::Windows => "windows",
        PlatformId::Linux => "linux",
    }
}

fn butler() -> Result<PathBuf> {
    find_tool(
        "butler",
        &[
            crate::toolchain::managed_dir().join("butler/butler"),
            dirs::config_dir()
                .unwrap_or_default()
                .join("itch/apps/butler/butler"),
        ],
        "get it from https://itch.io/docs/butler/installing.html",
    )
}

/// `itch.push`.
pub struct ItchPush;

impl PublishStep for ItchPush {
    fn id(&self) -> &'static str {
        "itch.push"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Stores
    }
    fn summary(&self) -> &'static str {
        "Pushes the build to an itch.io channel with butler"
    }
    fn args(&self) -> &'static str {
        "game: user/game, channel? (html5, windows…), userversion?"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("itch")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        let mut out = require(args, &["game"]);
        if let Some(g) = arg(args, "game")
            && (g.split('/').count() != 2 || g.contains(':'))
        {
            out.push(format!("game {g:?} is like your-name/your-game"));
        }
        out
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Push {} to itch.io · {}:{}",
            version_line(vars),
            arg(args, "game").unwrap_or("?"),
            arg(args, "channel").unwrap_or("(platform)")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let game = need(args, "game")?.to_owned();
        let channel = arg(args, "channel")
            .map_or_else(|| default_channel(&ctx.target).to_owned(), str::to_owned);
        let key =
            crate::publish::accounts::need(&ctx.account("itch")?, "itch", "apiKey")?.to_owned();
        let env = [("BUTLER_API_KEY".to_owned(), key)];
        let butler = butler()?;
        let artifact = if ctx.pending() {
            PathBuf::new()
        } else {
            ctx.artifact()?
        };
        if !ctx.pending() && !artifact.exists() {
            return Err(Error::Invalid(format!(
                "{} is gone: build again",
                artifact.display()
            )));
        }
        if ctx.dry {
            ctx.exec(
                &butler,
                &["status".into(), format!("{game}:{channel}")],
                &env,
                None,
            )?;
            return Ok(StepOutput::said(format!(
                "itch.io accepts the key: will push to {game}:{channel}"
            )));
        }
        let version =
            arg(args, "userversion").map_or_else(|| ctx.var_str("version"), str::to_owned);
        ctx.exec(
            &butler,
            &[
                "push".into(),
                artifact.display().to_string(),
                format!("{game}:{channel}"),
                "--userversion".into(),
                version.clone(),
                "--if-changed".into(),
            ],
            &env,
            None,
        )?;
        let (user, slug) = game.split_once('/').unwrap_or((&game, ""));
        Ok(
            StepOutput::said(format!("{version} pushed to {game}:{channel}"))
                .link(format!("https://{user}.itch.io/{slug}")),
        )
    }
}
