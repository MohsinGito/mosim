//! The iOS platform (doc 16, B4): a web game in the Capacitor wrapper, built with Xcode into a
//! simulator app, a development-signed app for an iPhone, or an `.ipa` (App Store, `TestFlight`,
//! testers). Signing is Xcode's automatic signing with the target's team. Simulators share this
//! Mac's network, so their dev builds load the dev server with the live link; nothing forwards a
//! real iPhone's ports to the Mac, so its dev builds carry the game inside.

pub mod devices;
pub mod project;
pub mod xcode;

use std::path::{Path, PathBuf};

use mosim_project::Project;
use serde_json::{Map, Value, json};

use super::capacitor;
use super::{LogFollow, Package, PackageCtx, Platform, PlatformInfo, Reach, StoreInfo};
use crate::builder::Step;
use crate::capabilities::CodeFacts;
use crate::checks::{BuildCheck, CheckLevel};
use crate::devices::{
    ActionCtx, ActionOutcome, Device, DeviceAction, DeviceStats, LogLine, RunCtx,
};
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::report::{AssetGroup, BuildReport, FileSize};
use crate::target::{Budget, Identity, PlatformId, Profile, Target};
use crate::toolchain::{InstallPlan, Licence, ToolStatus};
use crate::{Error, Result, format_bytes};

pub struct IosPlatform;

/// The App Store's limit for downloads over cellular without asking.
const CELLULAR_MB: f64 = 200.0;

/// What a build makes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// An `.app` for the Simulator, unsigned.
    Simulator,
    /// A development-signed `.app` for an iPhone or iPad (Run installs it).
    Device,
    /// An archive exported as an `.ipa`.
    Ipa,
}

impl Format {
    #[must_use]
    pub fn of(target: &Target, profile: Profile) -> Self {
        match target.setting_str(profile, "format") {
            Some("simulator") => Self::Simulator,
            Some("device") => Self::Device,
            _ => Self::Ipa,
        }
    }

    fn sdk(self) -> &'static str {
        match self {
            Self::Simulator => "iphonesimulator",
            Self::Device | Self::Ipa => "iphoneos",
        }
    }

    fn suffix(self) -> &'static str {
        match self {
            Self::Simulator => "simulator",
            Self::Device => "device",
            Self::Ipa => "ipa",
        }
    }
}

fn configuration(profile: Profile) -> &'static str {
    if profile == Profile::Dev {
        "Debug"
    } else {
        "Release"
    }
}

/// How the `.ipa` is exported: the App Store, testers' registered devices, or development.
fn export_method(target: &Target, profile: Profile) -> &'static str {
    match target.setting_str(profile, "export") {
        Some("app-store-connect") => "app-store-connect",
        Some("release-testing") => "release-testing",
        Some("debugging") => "debugging",
        _ if target.store.as_deref() == Some("app-store") && profile.optimized() => {
            "app-store-connect"
        }
        _ if profile == Profile::Dev => "debugging",
        _ => "release-testing",
    }
}

/// `com.mosim.wrenhollow` from the game's name.
fn default_app_id(name: &str) -> String {
    let part: String = name
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let part = part.trim_start_matches(|c: char| c.is_ascii_digit());
    format!("com.mosim.{}", if part.is_empty() { "game" } else { part })
}

/// Where `xcodebuild` puts its products, archives and exports.
fn build_dir(wrapper: &Path) -> PathBuf {
    wrapper.join("ios/build")
}

fn products(wrapper: &Path, format: Format, profile: Profile) -> PathBuf {
    build_dir(wrapper).join(format!(
        "Build/Products/{}-{}",
        configuration(profile),
        format.sdk()
    ))
}

/// The files of an `.app` folder (or the app inside an `.ipa`), grouped for the report.
fn group_of(path: &str) -> AssetGroup {
    if let Some(web) = path.strip_prefix("public/") {
        AssetGroup::of(web)
    } else if path.starts_with("Frameworks/")
        || path == "App"
        || Path::new(path).extension().is_some_and(|e| e == "dylib")
    {
        AssetGroup::Code
    } else {
        AssetGroup::Other
    }
}

fn app_files(app: &Path) -> Vec<FileSize> {
    let mut files = crate::report::measure(app);
    for f in &mut files {
        f.group = group_of(&f.path);
    }
    files
}

fn ipa_files(path: &Path) -> Result<Vec<FileSize>> {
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
        // `Payload/App.app/public/index.html` → `public/index.html`.
        let shown = name
            .strip_prefix("Payload/")
            .and_then(|n| n.split_once(".app/").map(|(_, rest)| rest.to_owned()))
            .unwrap_or(name);
        out.push(FileSize {
            group: group_of(&shown),
            bytes: entry.size(),
            download: entry.compressed_size(),
            path: shown
                .strip_prefix("public/")
                .map_or_else(|| shown.clone(), str::to_owned),
        });
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

/// Copies a folder (an `.app`, a `.dSYM`) keeping symlinks (frameworks use them).
fn copy_bundle(from: &Path, to: &Path) -> Result<()> {
    if to.exists() {
        std::fs::remove_dir_all(to).map_err(|e| Error::io(to.display().to_string(), e))?;
    }
    let status = std::process::Command::new("cp")
        .arg("-R")
        .arg(from)
        .arg(to)
        .status()
        .map_err(|e| Error::io(to.display().to_string(), e))?;
    if !status.success() {
        return Err(Error::Invalid(format!("could not copy {}", from.display())));
    }
    Ok(())
}

impl Platform for IosPlatform {
    fn id(&self) -> PlatformId {
        PlatformId::Ios
    }

    fn info(&self) -> PlatformInfo {
        let needs = if !cfg!(target_os = "macos") {
            "A Mac with Xcode: iOS apps are only built on macOS".to_owned()
        } else if xcode::xcode().is_some() {
            "Xcode is installed: Mosim adds the iOS project and signs with your team".to_owned()
        } else {
            "Xcode from the App Store (~12 GB, free), plus Node".to_owned()
        };
        PlatformInfo {
            id: PlatformId::Ios,
            label: "iOS".into(),
            available: true,
            needs,
            stores: vec![
                StoreInfo {
                    id: "app-store".into(),
                    label: "App Store".into(),
                },
                StoreInfo {
                    id: String::new(),
                    label: "Testers (ad hoc)".into(),
                },
            ],
        }
    }

    fn template(&self, project: &Project) -> Target {
        let mut settings = Map::new();
        settings.insert("format".into(), json!("simulator"));
        settings.insert("minIos".into(), json!(project::MIN_IOS));
        settings.insert("devices".into(), json!("both"));
        let mut profiles = Map::new();
        profiles.insert("dev".into(), json!({ "liveLink": true }));
        let mut signing = Map::new();
        // The first paid team Xcode knows, so iPhones work without a trip to Settings.
        if let Some(team) = xcode::teams().into_iter().next() {
            signing.insert("team".into(), json!(team.id));
        }
        Target {
            id: "ios".into(),
            platform: PlatformId::Ios,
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
            signing,
            profiles,
            budget: Budget::default(),
            agent_filled: Vec::new(),
            extra: Map::new(),
        }
    }

    fn apply_store(&self, target: &mut Target) {
        if target.store.as_deref() == Some("app-store") {
            target.settings.insert("format".into(), json!("ipa"));
            target
                .settings
                .insert("export".into(), json!("app-store-connect"));
            if target.budget.download_mb.is_none() {
                target.budget.download_mb = Some(CELLULAR_MB);
            }
        }
    }

    #[allow(clippy::too_many_lines)]
    fn doctor(&self, project: &Project, target: &Target) -> Vec<ReadyRow> {
        let mut rows = Vec::new();
        let tools = xcode::tools();
        let required: Vec<&ToolStatus> = tools.iter().filter(|t| !t.optional).collect();
        rows.push(match required.iter().find(|t| !t.ok()) {
            None => ReadyRow::new(
                "ios-toolchain",
                "iOS tools",
                ReadyStatus::Ok,
                required
                    .iter()
                    .map(|t| format!("{} {}", t.label, t.version.as_deref().unwrap_or("✓")))
                    .collect::<Vec<_>>()
                    .join(" · "),
            ),
            Some(missing) => {
                let row = ReadyRow::new(
                    "ios-toolchain",
                    "iOS tools",
                    ReadyStatus::Error,
                    format!("{}: {}", missing.label, missing.detail),
                );
                if missing.state == crate::toolchain::ToolState::Licence {
                    row.fix("Accept licence", FixAction::Install, missing.id.clone())
                } else if let Some(url) = &missing.url {
                    row.fix(
                        &format!("Get {}", missing.label),
                        FixAction::Open,
                        url.clone(),
                    )
                } else {
                    row
                }
            }
        });
        if target.identity.app_id.is_none() {
            rows.push(
                ReadyRow::new(
                    "app-id",
                    "Bundle id",
                    ReadyStatus::Error,
                    "iOS needs a bundle id like com.studio.game",
                )
                .fix("Set bundle id", FixAction::Settings, "identity.appId"),
            );
        }
        let wrapper = capacitor::dir(project, &target.id);
        rows.push(ReadyRow::new(
            "wrapper",
            "Wrapper",
            ReadyStatus::Ok,
            if wrapper.join("ios/App").is_dir() {
                format!(
                    "Capacitor 8 · {}",
                    project.relative(&wrapper).unwrap_or_default()
                )
            } else {
                "Capacitor 8: the first build makes the Xcode project (needs the internet once)"
                    .into()
            },
        ));
        rows.push(ReadyRow::new(
            "dev-link",
            "Dev builds",
            ReadyStatus::Ok,
            "Simulators load the dev server with the live link; an iPhone gets the game built in",
        ));

        let format = Format::of(target, Profile::Release);
        let teams = xcode::teams();
        let team = project::team(target);
        rows.push(match &team {
            Some(id) if !xcode::is_team_id(id) => ReadyRow::new(
                "signing",
                "Signing",
                ReadyStatus::Error,
                format!("{id} isn't a team id (10 letters and digits, like N3MLJQ2JYA)"),
            )
            .fix("Set team", FixAction::Settings, "signing.team"),
            Some(id) => {
                let name = teams.iter().find(|t| &t.id == id);
                let detail = match name {
                    Some(t) if t.free => format!(
                        "Automatic signing · {} ({id}): a free team runs on your own devices for 7 days, no App Store",
                        t.name
                    ),
                    Some(t) => format!("Automatic signing · {} ({id})", t.name),
                    None if teams.is_empty() => format!(
                        "Automatic signing · team {id}: sign in to Xcode › Settings › Accounts so Xcode can make profiles"
                    ),
                    None => format!(
                        "Automatic signing · team {id} isn't in Xcode's accounts ({})",
                        teams.iter().map(|t| t.id.as_str()).collect::<Vec<_>>().join(", ")
                    ),
                };
                let status = if name.is_some() {
                    ReadyStatus::Ok
                } else {
                    ReadyStatus::Warn
                };
                ReadyRow::new("signing", "Signing", status, detail)
            }
            None => {
                let pick = if teams.is_empty() {
                    "sign in to Xcode › Settings › Accounts, then set the team".to_owned()
                } else {
                    format!(
                        "pick one of Xcode's teams: {}",
                        teams
                            .iter()
                            .map(|t| format!("{} ({})", t.name, t.id))
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                };
                let (status, what) = if format == Format::Simulator {
                    (
                        ReadyStatus::Todo,
                        "No team: simulator builds only. iPhones and the App Store need one",
                    )
                } else {
                    (ReadyStatus::Error, "No team: iPhone and App Store builds are signed with one")
                };
                ReadyRow::new("signing", "Signing", status, format!("{what}; {pick}"))
                    .fix("Set team", FixAction::Settings, "signing.team")
            }
        });
        rows
    }

    fn uses_dev_server(&self, target: &Target, profile: Profile) -> bool {
        profile == Profile::Dev && target.setting(profile, "liveLink") != Some(&Value::Bool(false))
    }

    #[allow(clippy::too_many_lines)]
    fn package_steps(&self, ctx: &PackageCtx<'_>) -> Result<Vec<Step>> {
        if !cfg!(target_os = "macos") {
            return Err(Error::Invalid(
                "iOS apps are built on a Mac with Xcode".into(),
            ));
        }
        xcode::xcode().ok_or_else(|| {
            Error::Invalid("iOS builds need Xcode: install it from the App Store".into())
        })?;
        if !xcode::licence_ok() {
            return Err(Error::Invalid(
                "Accept Xcode's licence first (Build › Setup › Toolchains)".into(),
            ));
        }
        let target = ctx.target.clone();
        let profile = ctx.profile;
        let format = Format::of(&target, profile);
        let app_id = target.identity.app_id.clone().ok_or_else(|| {
            Error::Invalid(
                "iOS needs a bundle id like com.studio.game (Settings › Identity)".into(),
            )
        })?;
        let team = project::team(&target);
        if format != Format::Simulator && team.is_none() {
            return Err(Error::Invalid(
                "iPhone and App Store builds are signed with your Apple team: set signing.team (Settings › Signing)".into(),
            ));
        }
        let wrapper = capacitor::dir(ctx.project, &target.id);
        let dev_url = capacitor::dev_url(ctx)?;
        let env = xcode::env();
        let with_env = |mut s: Step| {
            s.env.extend(env.iter().cloned());
            s
        };
        let mut steps = Vec::new();

        {
            let wrapper = wrapper.clone();
            let built = ctx.built.map(Path::to_path_buf);
            let symbols = ctx.symbols.to_owned();
            let target = target.clone();
            let dev_url = dev_url.clone();
            steps.push(Step::func(
                "Prepare wrapper",
                format!("write the Capacitor wrapper in {}", wrapper.display()),
                move |line| {
                    capacitor::prepare(
                        &wrapper,
                        "ios",
                        &target,
                        profile,
                        built.as_deref(),
                        &symbols,
                        dev_url.as_deref(),
                    )?;
                    line(&match &dev_url {
                        Some(url) => format!("loads {}", url.split('?').next().unwrap_or(url)),
                        None => "web build copied into www/".to_owned(),
                    });
                    Ok(())
                },
            ));
        }
        steps.extend(
            capacitor::npm_steps(&wrapper, "ios", wrapper.join("ios/App").is_dir())
                .into_iter()
                .map(with_env),
        );
        {
            let app = wrapper.join("ios/App");
            let target = target.clone();
            let build = ctx.build;
            let icon = target
                .identity
                .icon
                .as_deref()
                .map(|i| crate::target::build_dir(ctx.project).join(i));
            let dev_server = dev_url.is_some();
            steps.push(Step::func(
                "Patch Xcode project",
                format!(
                    "set {app_id} {} ({build}) in the Xcode project",
                    target.identity.version
                ),
                move |line| {
                    let ctx = project::PatchCtx {
                        target: &target,
                        build,
                        dev_server,
                        icon: icon.as_deref().filter(|p| p.is_file()),
                    };
                    for change in project::patch(&app, &ctx)? {
                        line(&change);
                    }
                    Ok(())
                },
            ));
        }

        let app_dir = wrapper.join("ios/App");
        let derived = build_dir(&wrapper);
        let common = format!(
            "xcodebuild -quiet -project App.xcodeproj -scheme App -configuration {} -derivedDataPath '{}'",
            configuration(profile),
            derived.display()
        );
        let provisioning = "-allowProvisioningUpdates -allowProvisioningDeviceRegistration";
        match format {
            Format::Simulator => steps.push(with_env(Step::shell(
                "Xcode",
                format!(
                    "{common} -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build"
                ),
                &app_dir,
            ))),
            Format::Device => steps.push(with_env(Step::shell(
                "Xcode",
                format!(
                    "{common} -sdk iphoneos -destination 'generic/platform=iOS' {provisioning} build"
                ),
                &app_dir,
            ))),
            Format::Ipa => {
                let archive = derived.join("App.xcarchive");
                let export = derived.join("export");
                let options = derived.join("ExportOptions.plist");
                steps.push(with_env(Step::shell(
                    "Archive",
                    format!(
                        "{common} -destination 'generic/platform=iOS' -archivePath '{}' {provisioning} archive",
                        archive.display()
                    ),
                    &app_dir,
                )));
                {
                    let options = options.clone();
                    let export = export.clone();
                    let method = export_method(&target, profile);
                    let team = team.clone().unwrap_or_default();
                    let store = target.store.as_deref() == Some("app-store");
                    steps.push(Step::func(
                        "Export options",
                        format!("export as {method} for team {team}"),
                        move |line| {
                            let _ = std::fs::remove_dir_all(&export);
                            std::fs::write(
                                &options,
                                project::export_options(method, &team, store),
                            )
                            .map_err(|e| Error::io(options.display().to_string(), e))?;
                            line(&format!("method {method}"));
                            Ok(())
                        },
                    ));
                }
                steps.push(with_env(Step::shell(
                    "Export",
                    format!(
                        "xcodebuild -quiet -exportArchive -archivePath '{}' -exportOptionsPlist '{}' -exportPath '{}' -allowProvisioningUpdates",
                        archive.display(),
                        options.display(),
                        export.display()
                    ),
                    &app_dir,
                )));
            }
        }
        Ok(steps)
    }

    fn package(
        &self,
        target: &Target,
        profile: Profile,
        _built: Option<&Path>,
        out: &Path,
        symbols: &Path,
    ) -> Result<Package> {
        let wrapper = capacitor::dir_from_out(out, &target.id)?;
        let format = Format::of(target, profile);
        let name = format!(
            "{}-{}-{}",
            super::web::slug(&target.identity.name),
            target.identity.version,
            profile.as_str()
        );
        if format == Format::Ipa {
            let derived = build_dir(&wrapper);
            let made = std::fs::read_dir(derived.join("export"))
                .into_iter()
                .flatten()
                .flatten()
                .map(|e| e.path())
                .find(|p| p.extension().is_some_and(|e| e == "ipa"))
                .ok_or_else(|| {
                    Error::Invalid("Xcode finished but exported no .ipa: see the log".into())
                })?;
            let dest = out.join(format!("{name}.ipa"));
            std::fs::copy(&made, &dest).map_err(|e| Error::io(dest.display().to_string(), e))?;
            let dsyms = derived.join("App.xcarchive/dSYMs");
            if profile.optimized() && dsyms.is_dir() {
                let _ = std::fs::create_dir_all(symbols);
                let _ = copy_bundle(&dsyms, &symbols.join("dSYMs"));
            }
            let bytes = std::fs::metadata(&dest)
                .map_err(|e| Error::io(dest.display().to_string(), e))?
                .len();
            return Ok(Package {
                files: ipa_files(&dest)?,
                artifact: dest,
                archive_bytes: Some(bytes),
            });
        }
        let products = products(&wrapper, format, profile);
        let made = products.join("App.app");
        if !made.is_dir() {
            return Err(Error::Invalid(
                "Xcode finished but left no App.app: see the log".into(),
            ));
        }
        let dest = out.join(format!("{name}-{}.app", format.suffix()));
        copy_bundle(&made, &dest)?;
        let dsym = products.join("App.app.dSYM");
        if profile.optimized() && dsym.is_dir() {
            let _ = std::fs::create_dir_all(symbols.join("dSYMs"));
            let _ = copy_bundle(&dsym, &symbols.join("dSYMs/App.app.dSYM"));
        }
        Ok(Package {
            files: app_files(&dest),
            artifact: dest,
            archive_bytes: None,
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
        let store = target.store.as_deref() == Some("app-store");
        let format = Format::of(target, profile);
        if store && profile == Profile::Release {
            if format != Format::Ipa {
                out.push(BuildCheck::new(
                    CheckLevel::Warning,
                    "ios.format",
                    "Not an .ipa: the App Store takes an exported archive (format: ipa)",
                ));
            } else if export_method(target, profile) != "app-store-connect" {
                out.push(BuildCheck::new(
                    CheckLevel::Warning,
                    "ios.export",
                    "Exported for testers, not the App Store (export: app-store-connect)",
                ));
            }
            if let Some(x) = xcode::xcode().filter(|x| x.major() < xcode::XCODE_STORE_MIN) {
                out.push(BuildCheck::new(
                    CheckLevel::Error,
                    "ios.xcode",
                    format!(
                        "Built with Xcode {}: App Store Connect takes builds from Xcode {} or newer",
                        x.version,
                        xcode::XCODE_STORE_MIN
                    ),
                ));
            }
            #[allow(clippy::cast_precision_loss)]
            let mb = report.download as f64 / crate::MB;
            if mb > CELLULAR_MB {
                out.push(BuildCheck::new(
                    CheckLevel::Warning,
                    "ios.cellular",
                    format!(
                        "{}: over {CELLULAR_MB} MB, iPhones ask before downloading it on cellular",
                        format_bytes(report.download)
                    ),
                ));
            }
        }
        if format == Format::Simulator && profile.optimized() {
            out.push(BuildCheck::new(
                CheckLevel::Info,
                "ios.simulator",
                "A simulator build: it runs only in the Simulator (format: ipa for iPhones and stores)",
            ));
        }
        out
    }

    fn store_rules(
        &self,
        project: &Project,
        target: &Target,
        _facts: &CodeFacts,
    ) -> Vec<BuildCheck> {
        if target.store.as_deref() != Some("app-store") {
            return Vec::new();
        }
        let mut out = Vec::new();
        if target.setting(Profile::Release, "usesEncryption").is_none() {
            out.push(
                BuildCheck::new(
                    CheckLevel::Warning,
                    "ios.export-compliance",
                    "Export compliance isn't answered: say whether the game encrypts data itself (settings.usesEncryption)",
                )
                .at("settings.usesEncryption"),
            );
        }
        // The privacy manifest: Capacitor's project carries the app's own; one that lost it
        // (an old wrapper, an ejected project) is refused by App Store Connect.
        let app = capacitor::dir(project, &target.id).join("ios/App/App");
        if app.is_dir() && !app.join("PrivacyInfo.xcprivacy").is_file() {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "ios.privacy-manifest",
                    "The Xcode project has no privacy manifest (App/PrivacyInfo.xcprivacy): App Store Connect refuses it",
                )
                .at(project.relative(&app.join("PrivacyInfo.xcprivacy")).unwrap_or_default()),
            );
        }
        out
    }

    fn tools(&self, _target: Option<&Target>) -> Vec<ToolStatus> {
        xcode::tools()
    }

    fn install_plan(&self, tool: &str) -> Result<InstallPlan> {
        xcode::install_plan(tool)
    }

    fn licences(&self) -> Result<Vec<Licence>> {
        xcode::licences()
    }

    fn accept_licences(&self, ids: &[String]) -> Result<Vec<Licence>> {
        xcode::accept(ids)
    }

    fn repair(&self, project: &Project, target: &Target) -> Result<Vec<String>> {
        let wrapper = capacitor::dir(project, &target.id);
        let mut done = Vec::new();
        let build = build_dir(&wrapper);
        if build.is_dir() && std::fs::remove_dir_all(&build).is_ok() {
            done.push("cleared the Xcode build folder (DerivedData)".into());
        }
        let _ = xcode::xcrun(&["simctl", "shutdown", "all"]);
        done.push("shut down simulators".into());
        Ok(done)
    }

    fn locate(&self, tool: &str, path: &Path) -> Result<bool> {
        if tool != "xcode" {
            return Ok(false);
        }
        xcode::locate(path)?;
        Ok(true)
    }

    fn devices(&self) -> Vec<Device> {
        devices::devices()
    }

    fn watch_devices(&self) -> Option<std::process::Command> {
        devices::watch()
    }

    fn reach(&self, device: &Device) -> Reach {
        if devices::is_simulator(device) {
            Reach::Local
        } else {
            Reach::Unreachable
        }
    }

    fn device_format(&self, device: &Device) -> Option<&'static str> {
        Some(if devices::is_simulator(device) {
            "simulator"
        } else {
            "device"
        })
    }

    fn installs(&self, artifact: &Path, device: &Device) -> bool {
        let suffix = if devices::is_simulator(device) {
            "-simulator.app"
        } else {
            "-device.app"
        };
        artifact.is_dir() && artifact.to_string_lossy().ends_with(suffix)
    }

    fn run_steps(&self, ctx: &RunCtx<'_>) -> Result<Vec<Step>> {
        let app_id = ctx
            .target
            .identity
            .app_id
            .clone()
            .ok_or_else(|| Error::Invalid("the target has no bundle id".into()))?;
        let app = ctx
            .artifact
            .ok_or_else(|| Error::Invalid("the build made no app to install".into()))?;
        if !self.installs(app, ctx.device) {
            return Err(Error::Invalid(format!(
                "{} doesn't install on {}",
                app.display(),
                ctx.device.name
            )));
        }
        Ok(devices::run_steps(ctx.device, app, &app_id))
    }

    fn action(&self, ctx: &ActionCtx<'_>, action: DeviceAction) -> Result<ActionOutcome> {
        devices::action(ctx, action)
    }

    fn follow_logs(&self, device: &Device, target: &Target) -> Option<LogFollow> {
        devices::follow(device, target)
    }

    fn parse_log(&self, line: &str) -> Option<LogLine> {
        devices::parse_log(line)
    }

    fn stats(&self, device: &Device, target: &Target) -> DeviceStats {
        devices::stats(device, target)
    }
}
