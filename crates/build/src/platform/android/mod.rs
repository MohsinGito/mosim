//! The Android platform (doc 16, B2): a web game in a Capacitor wrapper, built with Gradle into
//! an `.aab` (Play) or `.apk` (devices, side-loading). Toolchains are found or installed
//! ([`sdk`]), devices come from `adb` and the emulator ([`adb`]), and the wrapper project lives
//! in `.mosim/local/build/wrapper/<target>/` ([`wrapper`]). A dev build loads the game from the
//! dev server through `adb reverse`, so edits hot-reload on the phone and the live link reaches
//! Mosim over the cable or Wi-Fi.

pub mod adb;
pub mod sdk;
pub mod store_phone;
pub mod wrapper;

pub use adb::{connect, pair, pair_qr, qr_text};
pub use sdk::locate;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mosim_project::Project;
use serde_json::{Map, Value, json};

use super::{LogFollow, Package, PackageCtx, Platform, PlatformInfo, Reach, StoreInfo};
use crate::builder::Step;
use crate::capabilities::CodeFacts;
use crate::checks::{BuildCheck, CheckLevel};
use crate::devices::{
    ActionCtx, ActionOutcome, Device, DeviceAction, DeviceKind, DeviceStats, LogLine, RunCtx,
};
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::report::{AssetGroup, BuildReport, FileSize};
use crate::target::{Budget, Identity, PlatformId, Profile, Target};
use crate::toolchain::{InstallPlan, Licence, ToolStatus};
use crate::{Error, Result, format_bytes};

pub struct AndroidPlatform;

/// Play's limit on a base module's compressed download.
const PLAY_MAX_MB: f64 = 200.0;
/// Play's minimum target API for new apps and updates.
const PLAY_MIN_TARGET_SDK: u32 = 35;

/// `com.mosim.wrenhollow` from the game's name (Java package parts: letters and digits).
fn default_app_id(name: &str) -> String {
    let part: String = name
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let part = part.trim_start_matches(|c: char| c.is_ascii_digit());
    format!("com.mosim.{}", if part.is_empty() { "game" } else { part })
}

/// The entries of an APK or AAB, as files for the report (`bytes` unpacked, `download` packed).
fn zip_files(path: &Path) -> Result<Vec<FileSize>> {
    let file = std::fs::File::open(path).map_err(|e| Error::io(path.display().to_string(), e))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| Error::Invalid(format!("{e}")))?;
    let mut out = Vec::new();
    for i in 0..zip.len() {
        let Ok(entry) = zip.by_index_raw(i) else {
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        let Ok(name) = entry.name().map(std::borrow::Cow::into_owned) else {
            continue;
        };
        // Strip the wrapper's own prefixes so the web build's files read as they do on web.
        let shown = name
            .strip_prefix("base/")
            .unwrap_or(&name)
            .strip_prefix("assets/public/")
            .map_or_else(|| name.clone(), str::to_owned);
        let ext = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        let group = if ext == "dex" || ext == "so" {
            AssetGroup::Code
        } else if ext == "arsc" || (name.contains("res/") && !shown.contains('.')) {
            AssetGroup::Data
        } else {
            AssetGroup::of(&shown)
        };
        out.push(FileSize {
            path: shown,
            group,
            bytes: entry.size(),
            download: entry.compressed_size(),
        });
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

impl Platform for AndroidPlatform {
    fn id(&self) -> PlatformId {
        PlatformId::Android
    }

    fn info(&self) -> PlatformInfo {
        let ready = sdk::tools()
            .iter()
            .filter(|t| !t.optional)
            .all(ToolStatus::ok);
        PlatformInfo {
            id: PlatformId::Android,
            label: "Android".into(),
            available: true,
            needs: if ready {
                "Everything is installed: JDK, Android SDK and Node".into()
            } else {
                "JDK and the Android SDK (~600 MB; Mosim installs them), plus Node".into()
            },
            stores: vec![
                StoreInfo {
                    id: "google-play".into(),
                    label: "Google Play".into(),
                },
                StoreInfo {
                    id: String::new(),
                    label: "APK (side-load)".into(),
                },
            ],
        }
    }

    fn template(&self, project: &Project) -> Target {
        let mut settings = Map::new();
        settings.insert("format".into(), json!("apk"));
        settings.insert("minSdk".into(), json!(24));
        settings.insert("targetSdk".into(), json!(sdk::COMPILE_SDK));
        settings.insert("permissions".into(), json!(["INTERNET"]));
        let mut profiles = Map::new();
        profiles.insert("dev".into(), json!({ "liveLink": true }));
        Target {
            id: "android".into(),
            platform: PlatformId::Android,
            builder: crate::builder::for_project(project)
                .map_or("web", |b| b.id())
                .to_owned(),
            wrapper: Some("capacitor".into()),
            store: None,
            identity: Identity {
                name: project.config.name.clone(),
                app_id: Some(default_app_id(&project.config.name)),
                version: super::web::package_version(project).unwrap_or_else(|| "0.1.0".into()),
                orientation: Some("any".into()),
                ..Identity::default()
            },
            settings,
            signing: Map::new(),
            profiles,
            budget: Budget::default(),
            agent_filled: Vec::new(),
            extra: Map::new(),
        }
    }

    fn apply_store(&self, target: &mut Target) {
        if target.store.as_deref() == Some("google-play") {
            target.settings.insert("format".into(), json!("aab"));
            if target.budget.download_mb.is_none() {
                target.budget.download_mb = Some(150.0);
            }
        }
    }

    #[allow(clippy::too_many_lines)]
    fn doctor(&self, project: &Project, target: &Target) -> Vec<ReadyRow> {
        let mut rows = Vec::new();
        let tools = sdk::tools();
        let required: Vec<&ToolStatus> = tools.iter().filter(|t| !t.optional).collect();
        rows.push(match required.iter().find(|t| !t.ok()) {
            None => ReadyRow::new(
                "android-toolchain",
                "Android tools",
                ReadyStatus::Ok,
                required
                    .iter()
                    .map(|t| format!("{} {}", t.label, t.version.as_deref().unwrap_or("✓")))
                    .collect::<Vec<_>>()
                    .join(" · "),
            ),
            Some(missing) => {
                let row = ReadyRow::new(
                    "android-toolchain",
                    "Android tools",
                    ReadyStatus::Error,
                    format!("{}: {}", missing.label, missing.detail),
                );
                match missing.install {
                    crate::toolchain::InstallKind::Managed => {
                        row.fix("Install", FixAction::Install, missing.id.clone())
                    }
                    crate::toolchain::InstallKind::Manual => row.fix(
                        &format!("Get {}", missing.label),
                        FixAction::Open,
                        missing.url.clone().unwrap_or_default(),
                    ),
                }
            }
        });
        if target.identity.app_id.is_none() {
            rows.push(
                ReadyRow::new(
                    "app-id",
                    "App id",
                    ReadyStatus::Error,
                    "Android needs an app id like com.studio.game",
                )
                .fix("Set app id", FixAction::Settings, "identity.appId"),
            );
        }
        let wrapper = wrapper::dir(project, &target.id);
        rows.push(ReadyRow::new(
            "wrapper",
            "Wrapper",
            ReadyStatus::Ok,
            if wrapper.join("android/app").is_dir() {
                format!(
                    "Capacitor 8 · {}",
                    project.relative(&wrapper).unwrap_or_default()
                )
            } else {
                "Capacitor 8: the first build makes the Android project (needs the internet once)"
                    .into()
            },
        ));
        let dev_port = project
            .config
            .run
            .get("client")
            .or_else(|| project.config.run.values().next())
            .and_then(|r| r.port);
        rows.push(match dev_port {
            Some(port) => ReadyRow::new(
                "dev-link",
                "Dev builds",
                ReadyStatus::Ok,
                format!("load the game from the dev server (:{port}) with the live link: edits show on the phone"),
            ),
            None => ReadyRow::new(
                "dev-link",
                "Dev builds",
                ReadyStatus::Todo,
                "No dev server port in project.json (run.client.port): dev builds need it to load the game live",
            ),
        });
        rows.push(if target.signing.get("release").is_some() {
            ReadyRow::new(
                "signing",
                "Signing",
                ReadyStatus::Ok,
                "release builds use your upload key",
            )
        } else {
            ReadyRow::new(
                "signing",
                "Signing",
                ReadyStatus::Todo,
                if target.store.as_deref() == Some("google-play") {
                    "No upload key yet: release builds are signed with the debug key (fine for devices, not for Play)"
                } else {
                    "Signed with the debug key: fine for devices and testers"
                },
            )
        });
        rows
    }

    fn uses_dev_server(&self, target: &Target, profile: Profile) -> bool {
        profile == Profile::Dev && target.setting(profile, "liveLink") != Some(&Value::Bool(false))
    }

    fn package_steps(&self, ctx: &PackageCtx<'_>) -> Result<Vec<Step>> {
        wrapper::steps(ctx)
    }

    fn package(
        &self,
        target: &Target,
        profile: Profile,
        _built: Option<&Path>,
        out: &Path,
        symbols: &Path,
    ) -> Result<Package> {
        let wrapper_dir = super::capacitor::dir_from_out(out, &target.id)?;
        let made = wrapper::gradle_output(&wrapper_dir, target, profile)
            .into_iter()
            .find(|p| p.is_file())
            .ok_or_else(|| {
                Error::Invalid("Gradle finished but left no APK or AAB: see the log".into())
            })?;
        let ext = made.extension().and_then(|e| e.to_str()).unwrap_or("apk");
        let dest = out.join(format!(
            "{}-{}-{}.{ext}",
            super::web::slug(&target.identity.name),
            target.identity.version,
            profile.as_str()
        ));
        std::fs::copy(&made, &dest).map_err(|e| Error::io(dest.display().to_string(), e))?;
        let mapping = wrapper_dir.join("android/app/build/outputs/mapping/release/mapping.txt");
        if profile.optimized() && mapping.is_file() {
            let _ = std::fs::create_dir_all(symbols);
            let _ = std::fs::copy(&mapping, symbols.join("mapping.txt"));
        }
        let bytes = std::fs::metadata(&dest)
            .map_err(|e| Error::io(dest.display().to_string(), e))?
            .len();
        Ok(Package {
            files: zip_files(&dest)?,
            artifact: dest,
            archive_bytes: Some(bytes),
        })
    }

    fn checks(
        &self,
        target: &Target,
        profile: Profile,
        _files: &[FileSize],
        report: &BuildReport,
    ) -> Vec<BuildCheck> {
        let mut out = Vec::new();
        let play = target.store.as_deref() == Some("google-play");
        if play && profile == Profile::Release {
            if wrapper::format(target, profile) == "apk" {
                out.push(BuildCheck::new(
                    CheckLevel::Warning,
                    "android.format",
                    "An APK: Google Play takes an AAB (format: aab). APKs are for devices and side-loading",
                ));
            }
            #[allow(clippy::cast_precision_loss)]
            let mb = report.download as f64 / crate::MB;
            if mb > PLAY_MAX_MB {
                out.push(BuildCheck::new(
                    CheckLevel::Error,
                    "android.play-size",
                    format!(
                        "{}: Play's base module limit is {PLAY_MAX_MB} MB. Move big assets to Play Asset Delivery",
                        format_bytes(report.download)
                    ),
                ));
            }
        }
        if profile.optimized() && target.signing.get("release").is_none() {
            out.push(BuildCheck::new(
                if play {
                    CheckLevel::Warning
                } else {
                    CheckLevel::Info
                },
                "android.debug-signed",
                "Signed with the debug key: devices install it, Google Play won't take it",
            ));
        }
        out
    }

    fn store_rules(
        &self,
        project: &Project,
        target: &Target,
        facts: &CodeFacts,
    ) -> Vec<BuildCheck> {
        if target.store.as_deref() != Some("google-play") {
            return Vec::new();
        }
        let mut out = Vec::new();
        let target_sdk = wrapper::target_sdk(target);
        if target_sdk < PLAY_MIN_TARGET_SDK {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "android.target-api",
                    format!(
                        "Target API {target_sdk}: Google Play needs {PLAY_MIN_TARGET_SDK} or higher"
                    ),
                )
                .at("settings.targetSdk"),
            );
        }
        // Native code must ship 64-bit (a web game has none unless the target lists ABIs).
        if let Some(abis) = target.settings.get("abis").and_then(Value::as_array) {
            let has = |abi: &str| abis.iter().any(|a| a.as_str() == Some(abi));
            if !abis.is_empty() && !has("arm64-v8a") {
                out.push(
                    BuildCheck::new(
                        CheckLevel::Error,
                        "android.64-bit",
                        "Google Play needs 64-bit: add arm64-v8a to the ABIs",
                    )
                    .at("settings.abis"),
                );
            }
        }
        if target
            .settings
            .get("dataSafety")
            .and_then(Value::as_object)
            .is_none_or(serde_json::Map::is_empty)
        {
            out.push(
                BuildCheck::new(
                    CheckLevel::Warning,
                    "android.data-safety",
                    "No Data safety answers yet: Play won't publish without them (settings.dataSafety)",
                )
                .at("settings.dataSafety"),
            );
        }
        let sensitive = facts
            .capabilities
            .iter()
            .any(|u| matches!(u.cap.as_str(), "camera" | "microphone" | "location"));
        let sells = project
            .content_dir()
            .join("catalog/monetization.json")
            .is_file();
        let policy = target
            .setting_str(Profile::Release, "privacyPolicy")
            .is_some();
        if (sensitive || sells) && !policy {
            out.push(
                BuildCheck::new(
                    CheckLevel::Warning,
                    "android.privacy-policy",
                    if sensitive {
                        "The game uses the camera, microphone or location: Play needs a privacy policy URL (settings.privacyPolicy)"
                    } else {
                        "The game sells in-app products: Play needs a privacy policy URL (settings.privacyPolicy)"
                    },
                )
                .at("settings.privacyPolicy"),
            );
        }
        out
    }

    fn tools(&self, _target: Option<&Target>) -> Vec<ToolStatus> {
        sdk::tools()
    }

    fn install_plan(&self, tool: &str) -> Result<InstallPlan> {
        sdk::install_plan(tool)
    }

    fn licences(&self) -> Result<Vec<Licence>> {
        sdk::licences()
    }

    fn accept_licences(&self, ids: &[String]) -> Result<Vec<Licence>> {
        sdk::accept(ids)
    }

    fn repair(&self, project: &Project, target: &Target) -> Result<Vec<String>> {
        let android = wrapper::dir(project, &target.id).join("android");
        let mut done = Vec::new();
        for sub in [
            "app/build",
            "build",
            ".gradle",
            "capacitor-cordova-android-plugins/build",
        ] {
            let p = android.join(sub);
            if p.is_dir() && std::fs::remove_dir_all(&p).is_ok() {
                done.push(format!("cleared {sub}"));
            }
        }
        if let Ok(mut cmd) = adb::adb() {
            let _ = cmd.arg("kill-server").output();
            done.push("restarted adb".into());
        }
        Ok(done)
    }

    fn locate(&self, tool: &str, path: &Path) -> Result<bool> {
        if !matches!(tool, "jdk" | "android-sdk" | "scrcpy") {
            return Ok(false);
        }
        sdk::locate(tool, path)?;
        Ok(true)
    }

    fn devices(&self) -> Vec<Device> {
        adb::devices()
    }

    fn reach(&self, _device: &Device) -> Reach {
        Reach::Reverse
    }

    fn device_format(&self, _device: &Device) -> Option<&'static str> {
        Some("apk")
    }

    fn installs(&self, artifact: &Path, _device: &Device) -> bool {
        artifact.extension().is_some_and(|e| e == "apk") && artifact.is_file()
    }

    fn watch_devices(&self) -> Option<std::process::Command> {
        let mut cmd = adb::adb().ok()?;
        cmd.arg("track-devices");
        Some(cmd)
    }

    fn run_steps(&self, ctx: &RunCtx<'_>) -> Result<Vec<Step>> {
        let app_id = ctx
            .target
            .identity
            .app_id
            .clone()
            .ok_or_else(|| Error::Invalid("the target has no app id".into()))?;
        let apk = ctx
            .artifact
            .ok_or_else(|| Error::Invalid("the build made no APK to install".into()))?;
        if apk.extension().is_none_or(|e| e != "apk") {
            return Err(Error::Invalid(
                "devices install APKs: this build is an AAB".into(),
            ));
        }
        let serial = Arc::new(Mutex::new(
            (ctx.device.kind != DeviceKind::Virtual).then(|| ctx.device.handle().to_owned()),
        ));
        let mut steps = Vec::new();
        if ctx.device.kind == DeviceKind::Virtual {
            let avd = ctx.device.handle().to_owned();
            let serial = Arc::clone(&serial);
            steps.push(Step::func(
                "Boot emulator",
                format!("boot {avd} and wait for it"),
                move |line| {
                    let found = adb::wait_booted(&avd, line, Duration::from_secs(240))?;
                    *serial.lock().expect("serial lock") = Some(found);
                    Ok(())
                },
            ));
        }
        let get = |serial: &Arc<Mutex<Option<String>>>| {
            serial
                .lock()
                .expect("serial lock")
                .clone()
                .ok_or_else(|| Error::Invalid("the device isn't up".into()))
        };
        {
            let serial = Arc::clone(&serial);
            let apk = apk.to_owned();
            let app_id = app_id.clone();
            steps.push(Step::func(
                "Install",
                format!("adb install {}", apk.display()),
                move |line| adb::install(&get(&serial)?, &apk, &app_id, line),
            ));
        }
        if !ctx.reverse.is_empty() {
            let serial = Arc::clone(&serial);
            let ports = ctx.reverse.to_vec();
            steps.push(Step::func(
                "Connect",
                "adb reverse: the device reaches the dev server and Mosim",
                move |line| {
                    let s = get(&serial)?;
                    for (device, host) in &ports {
                        adb::reverse(&s, *device, *host)?;
                        line(&format!("device :{device} → this computer :{host}"));
                    }
                    Ok(())
                },
            ));
        }
        {
            let serial = Arc::clone(&serial);
            steps.push(Step::func(
                "Launch",
                format!("start {app_id}"),
                move |line| {
                    adb::launch(&get(&serial)?, &app_id)?;
                    line(&format!("started {app_id}"));
                    Ok(())
                },
            ));
        }
        Ok(steps)
    }

    fn action(&self, ctx: &ActionCtx<'_>, action: DeviceAction) -> Result<ActionOutcome> {
        adb::action(ctx, action)
    }

    fn follow_logs(&self, device: &Device, target: &Target) -> Option<LogFollow> {
        adb::follow(device, target)
    }

    fn parse_log(&self, line: &str) -> Option<LogLine> {
        adb::parse_log(line)
    }

    fn stats(&self, device: &Device, target: &Target) -> DeviceStats {
        adb::stats(device, target)
    }
}
