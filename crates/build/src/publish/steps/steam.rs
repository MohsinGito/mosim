//! Steam: `steam.upload` uploads the build folder as a depot with steamcmd (`run_app_build`) and
//! sets a branch live. The dry run is the same build in Preview mode: steamcmd logs in and scans
//! the files without uploading. Steam Guard: the first login asks for a code, which the run's
//! `steamGuard` input carries on the retry.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use super::{
    PublishStep, StepCtx, StepGroup, StepOutput, arg, find_tool, need, require, version_line,
};
use crate::target::Target;
use crate::{Error, Result};

fn steamcmd() -> Result<PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();
    which::which("steamcmd.sh").or_else(|_| {
        find_tool(
            "steamcmd",
            &[
                home.join("Steam/steamcmd.sh"),
                home.join("steamcmd/steamcmd.sh"),
                crate::toolchain::managed_dir().join("steamcmd/steamcmd.sh"),
            ],
            "get it from https://developer.valvesoftware.com/wiki/SteamCMD",
        )
    })
}

/// A `"key" "value"` VDF string.
fn q(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The app build script steamcmd runs.
#[must_use]
pub fn app_build(
    app: &str,
    depots: &[String],
    desc: &str,
    root: &Path,
    out: &Path,
    branch: Option<&str>,
    preview: bool,
) -> String {
    let mut v = String::from("\"AppBuild\"\n{\n");
    let _ = writeln!(v, "  \"AppID\" {}", q(app));
    let _ = writeln!(v, "  \"Desc\" {}", q(desc));
    let _ = writeln!(v, "  \"ContentRoot\" {}", q(&root.display().to_string()));
    let _ = writeln!(v, "  \"BuildOutput\" {}", q(&out.display().to_string()));
    if preview {
        v.push_str("  \"Preview\" \"1\"\n");
    }
    if let Some(b) = branch {
        let _ = writeln!(v, "  \"SetLive\" {}", q(b));
    }
    v.push_str("  \"Depots\"\n  {\n");
    for d in depots {
        let _ = writeln!(
            v,
            "    {}\n    {{\n      \"FileMapping\"\n      {{\n        \"LocalPath\" \"*\"\n        \"DepotPath\" \".\"\n        \"recursive\" \"1\"\n      }}\n    }}",
            q(d)
        );
    }
    v.push_str("  }\n}\n");
    v
}

fn ids(args: &Map<String, Value>) -> Vec<String> {
    match args.get("depot") {
        Some(Value::Array(a)) => a.iter().map(crate::publish::expr::display).collect(),
        Some(v) => vec![crate::publish::expr::display(v)],
        None => Vec::new(),
    }
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect()
}

/// `steam.upload`.
pub struct SteamUpload;

impl PublishStep for SteamUpload {
    fn id(&self) -> &'static str {
        "steam.upload"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Stores
    }
    fn summary(&self) -> &'static str {
        "Uploads the build folder as a Steam depot and sets a branch live (steamcmd)"
    }
    fn args(&self) -> &'static str {
        "app: AppID, depot: DepotID, branch? (not default), desc?"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("steam")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        let mut out = require(args, &["app"]);
        if ids(args).is_empty() {
            out.push("needs `depot`".into());
        }
        if arg(args, "branch") == Some("default") {
            out.push(
                "Steam doesn't let builds set the default branch live: set it in Steamworks".into(),
            );
        }
        out
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Upload {} to Steam app {}{}",
            version_line(vars),
            arg(args, "app").unwrap_or("?"),
            arg(args, "branch")
                .map(|b| format!(" · {b} branch"))
                .unwrap_or_default()
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let app = need(args, "app")?.to_owned();
        let depots = ids(args);
        let a = ctx.account("steam")?;
        let user = crate::publish::accounts::need(&a, "steam", "username")?.to_owned();
        let password = crate::publish::accounts::need(&a, "steam", "password")?.to_owned();
        let steamcmd = steamcmd()?;
        if ctx.pending() {
            return Ok(StepOutput::said(format!(
                "will upload the new build to app {app} (steamcmd at {})",
                steamcmd.display()
            )));
        }
        let artifact = ctx.artifact()?;
        let work = ctx
            .project
            .local_dir()
            .join("build/steam")
            .join(&ctx.target.id);
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(work.join("output"))
            .map_err(|e| Error::io(work.display().to_string(), e))?;
        let root = if artifact.is_dir() {
            artifact.clone()
        } else if artifact.extension().is_some_and(|e| e == "zip") {
            let into = work.join("content");
            crate::toolchain::extract(&artifact, &into, false, None)?;
            into
        } else {
            artifact
                .parent()
                .map_or_else(|| artifact.clone(), Path::to_path_buf)
        };
        let desc = arg(args, "desc").map_or_else(
            || format!("{} {}", ctx.target.id, version_line(ctx.vars)),
            str::to_owned,
        );
        let script = work.join("app_build.vdf");
        std::fs::write(
            &script,
            app_build(
                &app,
                &depots,
                &desc,
                &root,
                &work.join("output"),
                arg(args, "branch"),
                ctx.dry,
            ),
        )
        .map_err(|e| Error::io(script.display().to_string(), e))?;
        let mut cmd_args = Vec::new();
        if let Some(code) = ctx
            .vars
            .get("steamGuard")
            .and_then(Value::as_str)
            .filter(|c| !c.is_empty())
        {
            cmd_args.extend(["+set_steam_guard_code".to_owned(), code.to_owned()]);
        }
        cmd_args.extend([
            "+login".to_owned(),
            user,
            password,
            "+run_app_build".to_owned(),
            script.display().to_string(),
            "+quit".to_owned(),
        ]);
        match ctx.exec(&steamcmd, &cmd_args, &[], None) {
            Ok(lines)
                if lines
                    .iter()
                    .any(|l| l.contains("Steam Guard") || l.contains("Two-factor")) =>
            {
                Err(Error::Invalid(
                    "Steam Guard wants a code: add it as the steamGuard input and retry this step"
                        .into(),
                ))
            }
            Ok(_) => Ok(StepOutput::said(if ctx.dry {
                format!("Steam previewed the depot from {}", root.display())
            } else {
                format!(
                    "uploaded to app {app}{}",
                    arg(args, "branch")
                        .map(|b| format!(", live on {b}"))
                        .unwrap_or_default()
                )
            })
            .link(format!("https://partner.steamgames.com/apps/builds/{app}"))),
            Err(e) => Err(e),
        }
    }
}
