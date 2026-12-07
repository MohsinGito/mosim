//! Apple: `appstore.upload` (the `.ipa` to App Store Connect with `altool` and an API key; the
//! dry run is `altool --validate-app`), `testflight.groups`, `appstore.submit-review`, and
//! `macos.notarize`. The App Store Connect API calls sign in with the account's ES256 key.

use std::path::PathBuf;

use serde_json::{Map, Value, json};

use super::{PublishStep, StepCtx, StepGroup, StepOutput, arg, version_line};
use crate::publish::http::{Request, encode};
use crate::target::{PlatformId, Target};
use crate::{Error, Result};

pub const API: &str = "https://api.appstoreconnect.apple.com";

/// A signed-in App Store Connect session.
pub struct Session {
    pub token: String,
    key_id: String,
    issuer: String,
    key: String,
}

pub fn session(ctx: &StepCtx<'_>) -> Result<Session> {
    let a = ctx.account("app-store-connect")?;
    let need = |k| crate::publish::accounts::need(&a, "app-store-connect", k).map(str::to_owned);
    let (key_id, issuer, key) = (need("keyId")?, need("issuerId")?, need("key")?);
    Ok(Session {
        token: crate::publish::auth::appstore_token(&key_id, &issuer, &key)?,
        key_id,
        issuer,
        key,
    })
}

fn get(ctx: &StepCtx<'_>, s: &Session, path: &str, what: &str) -> Result<Value> {
    ctx.http()
        .send(&Request::get(format!("{API}{path}")).bearer(&s.token))?
        .expect_json(what)
}

fn send(
    ctx: &StepCtx<'_>,
    s: &Session,
    method: &str,
    path: &str,
    body: &Value,
    what: &str,
) -> Result<Value> {
    let res = ctx.http().send(
        &Request::new(method, format!("{API}{path}"))
            .bearer(&s.token)
            .json(body),
    )?;
    if res.status == 204 {
        return Ok(Value::Null);
    }
    res.expect_json(what)
}

/// The app's App Store Connect id, by the target's bundle id.
pub fn app_id(ctx: &StepCtx<'_>, s: &Session) -> Result<String> {
    let bundle = ctx
        .target
        .identity
        .app_id
        .clone()
        .ok_or_else(|| Error::Invalid("the target has no bundle id".into()))?;
    let found = get(
        ctx,
        s,
        &format!("/v1/apps?filter[bundleId]={}&limit=1", encode(&bundle)),
        "App Store Connect (find the app)",
    )?;
    found["data"][0]["id"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| {
            Error::Invalid(format!(
                "App Store Connect has no app with bundle id {bundle}: create it there first"
            ))
        })
}

fn platform(target: &Target) -> &'static str {
    if target.platform == PlatformId::Macos {
        "MAC_OS"
    } else {
        "IOS"
    }
}

/// The uploaded build for this run's version and build number, when App Store Connect has it.
fn find_build(ctx: &StepCtx<'_>, s: &Session, app: &str) -> Result<Option<Value>> {
    let found = get(
        ctx,
        s,
        &format!(
            "/v1/builds?filter[app]={app}&filter[version]={}&filter[preReleaseVersion.version]={}&limit=1",
            encode(&ctx.var_str("build")),
            encode(&ctx.var_str("version"))
        ),
        "App Store Connect (find the build)",
    )?;
    Ok(found["data"].get(0).cloned())
}

/// For `wait`: whether App Store Connect finished processing the build.
pub fn processing(ctx: &StepCtx<'_>) -> Result<(bool, String)> {
    let s = session(ctx)?;
    let app = app_id(ctx, &s)?;
    let Some(build) = find_build(ctx, &s, &app)? else {
        return Ok((false, "not in App Store Connect yet".into()));
    };
    let state = build["attributes"]["processingState"]
        .as_str()
        .unwrap_or("PROCESSING")
        .to_owned();
    match state.as_str() {
        "VALID" => Ok((true, "processed".into())),
        "FAILED" | "INVALID" => Err(Error::Invalid(format!(
            "App Store Connect says the build is {state}"
        ))),
        _ => Ok((false, state.to_lowercase())),
    }
}

fn version_of(ctx: &StepCtx<'_>, s: &Session, app: &str) -> Result<Option<Value>> {
    let found = get(
        ctx,
        s,
        &format!(
            "/v1/apps/{app}/appStoreVersions?filter[versionString]={}&filter[platform]={}&limit=1",
            encode(&ctx.var_str("version")),
            platform(&ctx.target)
        ),
        "App Store Connect (find the version)",
    )?;
    Ok(found["data"].get(0).cloned())
}

/// For `wait`: whether App Review passed.
pub fn review(ctx: &StepCtx<'_>) -> Result<(bool, String)> {
    let s = session(ctx)?;
    let app = app_id(ctx, &s)?;
    let Some(v) = version_of(ctx, &s, &app)? else {
        return Ok((false, "no version yet".into()));
    };
    let state = v["attributes"]["appStoreState"]
        .as_str()
        .or_else(|| v["attributes"]["appVersionState"].as_str())
        .unwrap_or("WAITING_FOR_REVIEW")
        .to_owned();
    match state.as_str() {
        "READY_FOR_SALE" | "PENDING_DEVELOPER_RELEASE" | "READY_FOR_DISTRIBUTION" | "ACCEPTED" => {
            Ok((true, state.to_lowercase().replace('_', " ")))
        }
        "REJECTED" | "METADATA_REJECTED" | "INVALID_BINARY" => Err(Error::Invalid(format!(
            "App Review: {}",
            state.to_lowercase().replace('_', " ")
        ))),
        _ => Ok((false, state.to_lowercase().replace('_', " "))),
    }
}

/// `appstore.upload`.
pub struct AppStoreUpload;

impl PublishStep for AppStoreUpload {
    fn id(&self) -> &'static str {
        "appstore.upload"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Stores
    }
    fn summary(&self) -> &'static str {
        "Uploads the .ipa (or macOS .pkg) to App Store Connect; the preview validates it with Apple"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("app-store-connect")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        t: &Target,
        _args: &Map<String, Value>,
    ) -> Vec<String> {
        if matches!(t.platform, PlatformId::Ios | PlatformId::Macos) {
            Vec::new()
        } else {
            vec![format!("{} isn't an iOS or macOS target", t.id)]
        }
    }
    fn describe(&self, _args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!("Upload {} to App Store Connect", version_line(vars))
    }
    fn run(&self, ctx: &mut StepCtx<'_>, _args: &Map<String, Value>) -> Result<StepOutput> {
        if !cfg!(target_os = "macos") {
            return Err(Error::Invalid(
                "App Store uploads run on a Mac (Apple's altool): publish from the Mac that builds iOS".into(),
            ));
        }
        if ctx.pending() {
            let s = session(ctx)?;
            app_id(ctx, &s)?;
            return Ok(StepOutput::said(
                "App Store Connect has the app: Apple validates the new build when it's built",
            ));
        }
        let artifact = ctx.artifact()?;
        let ext = artifact
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_owned();
        let kind = match ext.as_str() {
            "ipa" => "ios",
            "pkg" => "macos",
            _ => {
                return Err(Error::Invalid(format!(
                    "App Store Connect takes an .ipa: this build made a .{ext} (set the format to ipa)"
                )));
            }
        };
        let s = session(ctx)?;
        // altool reads the key from a folder; it lives there only while altool runs.
        let keys = std::env::temp_dir().join(format!("mosim-asc-{}", crate::run::stamp_nanos()));
        std::fs::create_dir_all(&keys).map_err(|e| Error::io(keys.display().to_string(), e))?;
        let key_file = keys.join(format!("AuthKey_{}.p8", s.key_id));
        let written = std::fs::write(&key_file, &s.key);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let _ = std::fs::set_permissions(&key_file, std::fs::Permissions::from_mode(0o600));
        }
        let result = written
            .map_err(|e| Error::io(key_file.display().to_string(), e))
            .and_then(|()| {
                let action = if ctx.dry {
                    "--validate-app"
                } else {
                    "--upload-app"
                };
                ctx.exec(
                    &PathBuf::from("xcrun"),
                    &[
                        "altool".into(),
                        action.into(),
                        "-f".into(),
                        artifact.display().to_string(),
                        "-t".into(),
                        kind.into(),
                        "--apiKey".into(),
                        s.key_id.clone(),
                        "--apiIssuer".into(),
                        s.issuer.clone(),
                    ],
                    &[("API_PRIVATE_KEYS_DIR".into(), keys.display().to_string())],
                    None,
                )
            });
        let _ = std::fs::remove_dir_all(&keys);
        result?;
        Ok(if ctx.dry {
            StepOutput::said("Apple validated the build")
        } else {
            StepOutput::said(format!(
                "{} uploaded: App Store Connect processes it next",
                version_line(ctx.vars)
            ))
            .link("https://appstoreconnect.apple.com/apps")
        })
    }
}

/// `testflight.groups`: adds the processed build to `TestFlight` groups, with what to test.
pub struct TestFlightGroups;

impl PublishStep for TestFlightGroups {
    fn id(&self) -> &'static str {
        "testflight.groups"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Stores
    }
    fn summary(&self) -> &'static str {
        "Gives the uploaded build to TestFlight groups, with what to test"
    }
    fn args(&self) -> &'static str {
        "groups: [names], notes?"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("app-store-connect")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        match args.get("groups").and_then(Value::as_array) {
            Some(g) if !g.is_empty() => Vec::new(),
            _ => vec!["needs `groups` (TestFlight group names)".into()],
        }
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        let groups: Vec<&str> = args
            .get("groups")
            .and_then(Value::as_array)
            .map(|g| g.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        format!("TestFlight: {}", groups.join(", "))
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let names: Vec<String> = args
            .get("groups")
            .and_then(Value::as_array)
            .map(|g| {
                g.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let s = session(ctx)?;
        let app = app_id(ctx, &s)?;
        let groups = get(
            ctx,
            &s,
            &format!("/v1/apps/{app}/betaGroups?limit=200"),
            "TestFlight groups",
        )?;
        let all = groups["data"].as_array().cloned().unwrap_or_default();
        let mut ids = Vec::new();
        for n in &names {
            let id = all
                .iter()
                .find(|g| g["attributes"]["name"].as_str() == Some(n.as_str()))
                .and_then(|g| g["id"].as_str())
                .ok_or_else(|| {
                    Error::Invalid(format!("App Store Connect has no TestFlight group {n:?}"))
                })?;
            ids.push(id.to_owned());
        }
        if ctx.dry {
            return Ok(StepOutput::said(format!(
                "will add the build to {}",
                names.join(", ")
            )));
        }
        let build = find_build(ctx, &s, &app)?.ok_or_else(|| {
            Error::Invalid("App Store Connect doesn't have this build yet: add `wait` for appstore.processing before".into())
        })?;
        let build_id = build["id"].as_str().unwrap_or_default().to_owned();
        if let Some(notes) = arg(args, "notes") {
            let _ = send(
                ctx,
                &s,
                "POST",
                "/v1/betaBuildLocalizations",
                &json!({ "data": {
                    "type": "betaBuildLocalizations",
                    "attributes": { "locale": "en-US", "whatsNew": notes },
                    "relationships": { "build": { "data": { "type": "builds", "id": build_id } } }
                }}),
                "TestFlight notes",
            );
        }
        let data: Vec<Value> = ids
            .iter()
            .map(|id| json!({ "type": "betaGroups", "id": id }))
            .collect();
        send(
            ctx,
            &s,
            "POST",
            &format!("/v1/builds/{build_id}/relationships/betaGroups"),
            &json!({ "data": data }),
            "TestFlight groups",
        )?;
        Ok(StepOutput::said(format!(
            "in TestFlight for {}",
            names.join(", ")
        )))
    }
}

/// `appstore.submit-review`: the version with this build, submitted to App Review.
pub struct SubmitReview;

impl PublishStep for SubmitReview {
    fn id(&self) -> &'static str {
        "appstore.submit-review"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Stores
    }
    fn summary(&self) -> &'static str {
        "Makes the App Store version with this build and its what's-new, and submits it to App Review"
    }
    fn args(&self) -> &'static str {
        "notes?"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("app-store-connect")
    }
    fn describe(&self, _args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!("Submit {} to App Review", version_line(vars))
    }
    #[allow(clippy::too_many_lines)]
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let s = session(ctx)?;
        let app = app_id(ctx, &s)?;
        let existing = version_of(ctx, &s, &app)?;
        if ctx.dry {
            return Ok(StepOutput::said(match existing {
                Some(_) => format!(
                    "version {} exists: will attach the build and submit",
                    ctx.var_str("version")
                ),
                None => format!("will make version {} and submit it", ctx.var_str("version")),
            }));
        }
        let version_id = match existing {
            Some(v) => v["id"].as_str().unwrap_or_default().to_owned(),
            None => send(
                ctx,
                &s,
                "POST",
                "/v1/appStoreVersions",
                &json!({ "data": {
                    "type": "appStoreVersions",
                    "attributes": { "platform": platform(&ctx.target), "versionString": ctx.var_str("version") },
                    "relationships": { "app": { "data": { "type": "apps", "id": app } } }
                }}),
                "App Store version",
            )?["data"]["id"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
        };
        let build = find_build(ctx, &s, &app)?.ok_or_else(|| {
            Error::Invalid(
                "App Store Connect doesn't have this build yet: wait for processing first".into(),
            )
        })?;
        send(
            ctx,
            &s,
            "PATCH",
            &format!("/v1/appStoreVersions/{version_id}/relationships/build"),
            &json!({ "data": { "type": "builds", "id": build["id"] } }),
            "attach the build",
        )?;
        if let Some(notes) = arg(args, "notes") {
            let locs = get(
                ctx,
                &s,
                &format!("/v1/appStoreVersions/{version_id}/appStoreVersionLocalizations"),
                "localizations",
            )?;
            if let Some(id) = locs["data"][0]["id"].as_str() {
                send(
                    ctx,
                    &s,
                    "PATCH",
                    &format!("/v1/appStoreVersionLocalizations/{id}"),
                    &json!({ "data": { "type": "appStoreVersionLocalizations", "id": id, "attributes": { "whatsNew": notes } } }),
                    "what's new",
                )?;
            }
        }
        let submission = send(
            ctx,
            &s,
            "POST",
            "/v1/reviewSubmissions",
            &json!({ "data": {
                "type": "reviewSubmissions",
                "attributes": { "platform": platform(&ctx.target) },
                "relationships": { "app": { "data": { "type": "apps", "id": app } } }
            }}),
            "review submission",
        )?;
        let sub_id = submission["data"]["id"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        send(
            ctx,
            &s,
            "POST",
            "/v1/reviewSubmissionItems",
            &json!({ "data": {
                "type": "reviewSubmissionItems",
                "relationships": {
                    "reviewSubmission": { "data": { "type": "reviewSubmissions", "id": sub_id } },
                    "appStoreVersion": { "data": { "type": "appStoreVersions", "id": version_id } }
                }
            }}),
            "review submission item",
        )?;
        send(
            ctx,
            &s,
            "PATCH",
            &format!("/v1/reviewSubmissions/{sub_id}"),
            &json!({ "data": { "type": "reviewSubmissions", "id": sub_id, "attributes": { "submitted": true } } }),
            "submit for review",
        )?;
        Ok(
            StepOutput::said(format!("{} is waiting for review", version_line(ctx.vars))).link(
                format!("https://appstoreconnect.apple.com/apps/{app}/distribution"),
            ),
        )
    }
}

/// `macos.notarize`: the build notarized and stapled (Mosim's macOS builds already do this when
/// a notary profile is set; this checks it, and does it for a build that wasn't).
pub struct Notarize;

impl PublishStep for Notarize {
    fn id(&self) -> &'static str {
        "macos.notarize"
    }
    fn group(&self) -> StepGroup {
        StepGroup::Stores
    }
    fn summary(&self) -> &'static str {
        "Makes sure the macOS build is notarized and stapled (with the target's notary profile)"
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        t: &Target,
        _args: &Map<String, Value>,
    ) -> Vec<String> {
        if t.platform == PlatformId::Macos {
            Vec::new()
        } else {
            vec![format!("{} isn't a macOS target", t.id)]
        }
    }
    fn describe(&self, _args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        "Notarize and staple".into()
    }
    fn run(&self, ctx: &mut StepCtx<'_>, _args: &Map<String, Value>) -> Result<StepOutput> {
        if !cfg!(target_os = "macos") {
            return Err(Error::Invalid("notarizing runs on a Mac".into()));
        }
        if ctx.pending() {
            return Ok(StepOutput::said("will notarize the new build"));
        }
        let artifact = ctx.artifact()?;
        let xcrun = PathBuf::from("xcrun");
        let stapled = ctx
            .exec(
                &xcrun,
                &[
                    "stapler".into(),
                    "validate".into(),
                    artifact.display().to_string(),
                ],
                &[],
                None,
            )
            .is_ok();
        if stapled {
            return Ok(StepOutput::said("already notarized and stapled"));
        }
        let profile = ctx
            .target
            .signing
            .get("notaryProfile")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| {
                Error::Invalid(
                    "no notary profile: set signing.notaryProfile (Build › Setup)".into(),
                )
            })?;
        if ctx.dry {
            return Ok(StepOutput::said(format!(
                "will notarize with profile {profile}"
            )));
        }
        ctx.exec(
            &xcrun,
            &[
                "notarytool".into(),
                "submit".into(),
                artifact.display().to_string(),
                "--keychain-profile".into(),
                profile,
                "--wait".into(),
            ],
            &[],
            None,
        )?;
        ctx.exec(
            &xcrun,
            &[
                "stapler".into(),
                "staple".into(),
                artifact.display().to_string(),
            ],
            &[],
            None,
        )?;
        Ok(StepOutput::said("notarized and stapled"))
    }
}
