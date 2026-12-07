//! Google Play (Play Developer API v3): `play.upload` opens an edit, uploads the `.aab` (or
//! `.apk`) and its R8 mapping, sets the track's release (notes, staged rollout) and commits.
//! The dry run opens an edit, reads the track and deletes the edit: nothing is committed.

use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

use super::{PublishStep, StepCtx, StepGroup, StepOutput, arg, num, version_line};
use crate::publish::http::{Request, encode};
use crate::{Error, Result};

pub const API: &str = "https://androidpublisher.googleapis.com/androidpublisher/v3";
const UPLOAD: &str = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3";
const SCOPE: &str = "https://www.googleapis.com/auth/androidpublisher";
/// Play's limit on release notes per language.
const NOTES_MAX: usize = 500;

/// A signed-in Play API session for the target's app.
pub struct Session {
    pub token: String,
    pub package: String,
}

pub fn session(ctx: &StepCtx<'_>) -> Result<Session> {
    let package =
        ctx.target.identity.app_id.clone().ok_or_else(|| {
            Error::Invalid("the target has no app id (Settings › Identity)".into())
        })?;
    let account = ctx.account("google-play")?;
    let sa = crate::publish::accounts::need(&account, "google-play", "serviceAccount")?;
    Ok(Session {
        token: crate::publish::auth::google_token(ctx.http(), sa, SCOPE)?,
        package,
    })
}

fn edits(s: &Session) -> String {
    format!("{API}/applications/{}/edits", encode(&s.package))
}

fn open_edit(ctx: &StepCtx<'_>, s: &Session) -> Result<String> {
    let edit = ctx
        .http()
        .send(&Request::post(edits(s)).bearer(&s.token).json(&json!({})))?
        .expect_json("Play (open an edit)")?;
    edit["id"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| Error::Invalid("Play opened no edit".into()))
}

fn delete_edit(ctx: &StepCtx<'_>, s: &Session, edit: &str) {
    let _ = ctx
        .http()
        .send(&Request::new("DELETE", format!("{}/{edit}", edits(s))).bearer(&s.token));
}

fn commit(ctx: &StepCtx<'_>, s: &Session, edit: &str) -> Result<()> {
    ctx.http()
        .send(&Request::post(format!("{}/{edit}:commit", edits(s))).bearer(&s.token))?
        .expect_json("Play (commit)")?;
    Ok(())
}

fn upload_mapping_in(
    ctx: &StepCtx<'_>,
    s: &Session,
    edit: &str,
    code: &str,
    mapping: &Path,
) -> Result<()> {
    ctx.http()
        .send(
            &Request::post(format!(
                "{UPLOAD}/applications/{}/edits/{edit}/apks/{code}/deobfuscationFiles/proguard?uploadType=media",
                encode(&s.package)
            ))
            .bearer(&s.token)
            .file(mapping.to_owned(), "application/octet-stream"),
        )?
        .expect_json("Play (R8 mapping)")?;
    Ok(())
}

/// `symbols.upload` to Play: the R8 mapping for the build's version code, in its own edit.
pub fn upload_mapping(ctx: &mut StepCtx<'_>, mapping: &Path) -> Result<StepOutput> {
    let s = session(ctx)?;
    let edit = open_edit(ctx, &s)?;
    if ctx.dry {
        delete_edit(ctx, &s, &edit);
        return Ok(StepOutput::said(
            "Play accepts the account: will upload the R8 mapping",
        ));
    }
    let code = ctx.var_str("build");
    let done =
        upload_mapping_in(ctx, &s, &edit, &code, mapping).and_then(|()| commit(ctx, &s, &edit));
    if done.is_err() {
        delete_edit(ctx, &s, &edit);
    }
    done?;
    Ok(StepOutput::said(format!(
        "R8 mapping uploaded for version code {code}"
    )))
}

/// `play.upload`.
pub struct PlayUpload;

impl PublishStep for PlayUpload {
    fn id(&self) -> &'static str {
        "play.upload"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Stores
    }
    fn summary(&self) -> &'static str {
        "Uploads the .aab to a Google Play track with release notes and a staged rollout"
    }
    fn args(&self) -> &'static str {
        "track: internal | alpha | beta | production | <custom>, rollout? (percent), notes?, draft?: bool"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("google-play")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        t: &crate::Target,
        _args: &Map<String, Value>,
    ) -> Vec<String> {
        let mut out = Vec::new();
        if t.platform != crate::PlatformId::Android {
            out.push(format!("{} isn't an Android target", t.id));
        }
        if t.identity.app_id.is_none() {
            out.push("the target has no app id".into());
        }
        out
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        let track = arg(args, "track").unwrap_or("internal");
        let rollout = num(args, "rollout").filter(|r| *r > 0.0 && *r < 100.0);
        format!(
            "Upload {} to Play · {track}{}",
            version_line(vars),
            rollout.map(|r| format!(" at {r}%")).unwrap_or_default()
        )
    }
    #[allow(clippy::too_many_lines)]
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let track = arg(args, "track").unwrap_or("internal").to_owned();
        // `closed` is what Play Console calls its default closed track.
        let track = if track == "closed" {
            "alpha".to_owned()
        } else {
            track
        };
        let artifact = if ctx.pending() {
            PathBuf::new()
        } else {
            ctx.artifact()?
        };
        let ext = artifact
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or(if ctx.pending() { "aab" } else { "" })
            .to_owned();
        if ext != "aab" && ext != "apk" {
            return Err(Error::Invalid(format!(
                "Play takes an .aab: this build made a .{ext} (set the target's format to aab)"
            )));
        }
        let s = session(ctx)?;
        let edit = open_edit(ctx, &s)?;
        if ctx.dry {
            let res = ctx.http().send(
                &Request::get(format!("{}/{edit}/tracks/{}", edits(&s), encode(&track)))
                    .bearer(&s.token),
            );
            delete_edit(ctx, &s, &edit);
            let res = res?;
            if res.status == 404 {
                return Err(Error::Invalid(format!(
                    "Play has no track {track:?} for {}",
                    s.package
                )));
            }
            res.expect_json("Play (read the track)")?;
            return Ok(StepOutput::said(format!(
                "Play accepts the account for {}; will upload {} to {track}",
                s.package,
                artifact
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("the new build")
            )));
        }
        let result = (|| -> Result<StepOutput> {
            ctx.say(&format!("uploading {}", artifact.display()));
            let kind = if ext == "aab" { "bundles" } else { "apks" };
            let uploaded = ctx
                .http()
                .send(
                    &Request::post(format!(
                        "{UPLOAD}/applications/{}/edits/{edit}/{kind}?uploadType=media",
                        encode(&s.package)
                    ))
                    .bearer(&s.token)
                    .file(artifact.clone(), "application/octet-stream"),
                )?
                .expect_json("Play (upload)")?;
            let code = uploaded["versionCode"]
                .as_i64()
                .map(|c| c.to_string())
                .ok_or_else(|| Error::Invalid("Play returned no version code".into()))?;
            ctx.say(&format!("uploaded as version code {code}"));
            if let Some(mapping) = ctx
                .symbols()
                .map(|d| d.join("mapping.txt"))
                .filter(|m| m.is_file())
            {
                upload_mapping_in(ctx, &s, &edit, &code, &mapping)?;
                ctx.say("R8 mapping uploaded");
            }
            let rollout = num(args, "rollout").filter(|r| *r > 0.0 && *r < 100.0);
            let status = if args.get("draft").and_then(Value::as_bool).unwrap_or(false) {
                "draft"
            } else if rollout.is_some() {
                "inProgress"
            } else {
                "completed"
            };
            let mut release = json!({
                "name": version_line(ctx.vars),
                "versionCodes": [code],
                "status": status,
            });
            if let Some(r) = rollout.filter(|_| status == "inProgress") {
                release["userFraction"] = json!(r / 100.0);
            }
            if let Some(notes) = arg(args, "notes") {
                let text: String = notes.chars().take(NOTES_MAX).collect();
                release["releaseNotes"] =
                    json!([{ "language": arg(args, "language").unwrap_or("en-US"), "text": text }]);
            }
            ctx.http()
                .send(
                    &Request::new(
                        "PUT",
                        format!("{}/{edit}/tracks/{}", edits(&s), encode(&track)),
                    )
                    .bearer(&s.token)
                    .json(&json!({ "track": track, "releases": [release] })),
                )?
                .expect_json("Play (set the track)")?;
            commit(ctx, &s, &edit)?;
            Ok(StepOutput::said(format!(
                "{} is on {track}{}",
                version_line(ctx.vars),
                rollout.map(|r| format!(" at {r}%")).unwrap_or_default()
            ))
            .link(format!(
                "https://play.google.com/console/developers/app-list?search={}",
                encode(&s.package)
            ))
            .set("play.versionCode", code))
        })();
        if result.is_err() {
            delete_edit(ctx, &s, &edit);
        }
        result
    }
}
