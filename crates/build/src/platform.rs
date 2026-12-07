//! Platforms (doc 16, Engines and platforms): how a build is packaged, signed, checked, run on
//! devices (and later published) for one place the game runs. Shared by every engine. A new
//! platform is one file in `platform/` plus one line in [`all`]; the ones still to come are
//! listed in [`planned`] so the Build tab can say what they will need.

pub mod android;
pub mod capacitor;
pub mod desktop;
pub mod ios;
pub(crate) mod web;

use std::path::{Path, PathBuf};
use std::process::Command;

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::builder::Step;
use crate::checks::BuildCheck;
use crate::devices::{
    ActionCtx, ActionOutcome, Device, DeviceAction, DeviceStats, LogLine, RunCtx,
};
use crate::doctor::ReadyRow;
use crate::report::{BuildReport, FileSize};
use crate::target::{PlatformId, Profile, Target};
use crate::toolchain::{InstallPlan, Licence, ToolStatus};
use crate::{Error, Result};

/// A store or host a platform can ship to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StoreInfo {
    pub id: String,
    pub label: String,
}

/// A platform tile in the Build tab.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PlatformInfo {
    pub id: PlatformId,
    pub label: String,
    /// Mosim can build it now.
    pub available: bool,
    /// What it needs on this machine, in one line, said before the user commits.
    pub needs: String,
    pub stores: Vec<StoreInfo>,
}

/// What packaging made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Package {
    /// The file or folder players get.
    pub artifact: PathBuf,
    /// Its size when it is one file (an archive): that is the download.
    pub archive_bytes: Option<u64>,
    /// The files inside, measured for the report.
    pub files: Vec<FileSize>,
}

/// What packaging a build knows.
pub struct PackageCtx<'a> {
    pub project: &'a Project,
    pub target: &'a Target,
    pub profile: Profile,
    /// The builder's output; `None` when a dev build loads the game from the dev server.
    pub built: Option<&'a Path>,
    /// The build's folder.
    pub out: &'a Path,
    pub symbols: &'a Path,
    /// The build number this build carries.
    pub build: u32,
    /// The game URL a dev build loads (live link included), from the running app.
    pub dev_url: Option<&'a str>,
}

/// How a device reaches this computer: the dev server and Mosim's live link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// Ports are forwarded over the cable (`adb reverse`): the device's `localhost` is ours.
    Reverse,
    /// It runs on this computer (a simulator, a desktop app, a browser): `localhost` is here.
    Local,
    /// It can't reach this computer, so a dev build bundles the game instead of loading the dev
    /// server (a real iPhone: nothing forwards its ports to the Mac).
    Unreachable,
}

/// How a device's log is followed: a command whose output lines the platform parses.
pub struct LogFollow {
    pub cmd: Command,
    /// Changes when the stream must restart (the app's process id).
    pub key: String,
}

pub trait Platform: Send + Sync {
    fn id(&self) -> PlatformId;
    fn info(&self) -> PlatformInfo;
    /// A new target for this project with sensible defaults.
    fn template(&self, project: &Project) -> Target;
    /// Applies a store's defaults (format, budget) to a target that just picked it.
    fn apply_store(&self, target: &mut Target);
    /// The platform's Ready rows.
    fn doctor(&self, project: &Project, target: &Target) -> Vec<ReadyRow>;
    /// Whether this build loads the game from the dev server instead of building it (dev
    /// builds of a native wrapper, so edits hot-reload on the device).
    fn uses_dev_server(&self, _target: &Target, _profile: Profile) -> bool {
        false
    }
    /// Commands that package the build after the builder's (a wrapper project, Gradle), run
    /// and streamed like the builder's.
    fn package_steps(&self, _ctx: &PackageCtx<'_>) -> Result<Vec<Step>> {
        Ok(Vec::new())
    }
    /// Collects what the steps made into `out` (the build's folder); symbols go to `symbols`.
    fn package(
        &self,
        target: &Target,
        profile: Profile,
        built: Option<&Path>,
        out: &Path,
        symbols: &Path,
    ) -> Result<Package>;
    /// The platform's checks on a finished build; `files` is every file in it.
    fn checks(
        &self,
        target: &Target,
        profile: Profile,
        files: &[FileSize],
        report: &BuildReport,
    ) -> Vec<BuildCheck>;

    /// The target's store's rules that can be checked before a build (target API level,
    /// export compliance, data safety). Only called for targets with a store; they show in
    /// Setup and fail release builds.
    fn store_rules(
        &self,
        _project: &Project,
        _target: &Target,
        _facts: &crate::capabilities::CodeFacts,
    ) -> Vec<BuildCheck> {
        Vec::new()
    }

    /// The tools this platform needs on the machine (all of them when `target` is `None`).
    fn tools(&self, _target: Option<&Target>) -> Vec<ToolStatus> {
        Vec::new()
    }
    /// How Mosim installs one of [`Platform::tools`].
    fn install_plan(&self, tool: &str) -> Result<InstallPlan> {
        Err(Error::Invalid(format!("Mosim can't install {tool}")))
    }
    /// Licences not accepted yet, in full (the user reads and accepts them).
    fn licences(&self) -> Result<Vec<Licence>> {
        Ok(Vec::new())
    }
    /// Accepts the licences the user clicked; returns the ones still open.
    fn accept_licences(&self, _ids: &[String]) -> Result<Vec<Licence>> {
        Ok(Vec::new())
    }
    /// Cleans a target's caches (Gradle, the wrapper's build folders) for Repair.
    fn repair(&self, _project: &Project, _target: &Target) -> Result<Vec<String>> {
        Ok(Vec::new())
    }

    /// Points Mosim at a tool the user has (a folder or binary they picked). `Ok(false)` when
    /// the tool isn't this platform's.
    fn locate(&self, _tool: &str, _path: &Path) -> Result<bool> {
        Ok(false)
    }

    /// Devices that can run this platform's builds now (blocking).
    fn devices(&self) -> Vec<Device> {
        Vec::new()
    }
    /// How `device` reaches this computer, which decides whether its dev builds load the dev
    /// server (with the live link) or bundle the game.
    fn reach(&self, _device: &Device) -> Reach {
        Reach::Local
    }
    /// The format a run on `device` builds when the target's own won't install there (phones
    /// take an `apk`, not an `aab`; a simulator takes a simulator `.app`).
    fn device_format(&self, _device: &Device) -> Option<&'static str> {
        None
    }
    /// Whether a build's artifact installs on `device` (Install picks the newest that does).
    fn installs(&self, _artifact: &Path, _device: &Device) -> bool {
        false
    }
    /// A long-running command whose output means "the device list changed".
    fn watch_devices(&self) -> Option<Command> {
        None
    }
    /// Install and launch a build on a device, as steps of a run.
    fn run_steps(&self, _ctx: &RunCtx<'_>) -> Result<Vec<Step>> {
        Err(Error::Invalid(format!(
            "{} can't run builds on devices yet",
            self.info().label
        )))
    }
    /// What a Device page button does.
    fn action(&self, _ctx: &ActionCtx<'_>, action: DeviceAction) -> Result<ActionOutcome> {
        Err(Error::Invalid(format!(
            "{} devices can't do {action:?} yet",
            self.info().label
        )))
    }
    /// How to follow the app's log on a device; `None` until there is something to follow
    /// (the app isn't running).
    fn follow_logs(&self, _device: &Device, _target: &Target) -> Option<LogFollow> {
        None
    }
    /// One line of [`Platform::follow_logs`]'s output.
    fn parse_log(&self, _line: &str) -> Option<LogLine> {
        None
    }
    /// The OS's numbers for the app (memory, battery, thermal), when it gives them.
    fn stats(&self, _device: &Device, _target: &Target) -> DeviceStats {
        DeviceStats::default()
    }
}

/// Every platform Mosim can build now.
#[must_use]
pub fn all() -> Vec<&'static dyn Platform> {
    vec![
        &web::WebPlatform,
        &android::AndroidPlatform,
        &ios::IosPlatform,
        &desktop::MACOS,
        &desktop::WINDOWS,
        &desktop::LINUX,
    ]
}

#[must_use]
pub fn get(id: PlatformId) -> Option<&'static dyn Platform> {
    all().into_iter().find(|p| p.id() == id)
}

/// Platforms still to come, with what they will need (doc 16, Milestones). Every platform in
/// [`PlatformId`] is available now; portals and consoles join this list when they get ids.
#[must_use]
pub fn planned() -> Vec<PlatformInfo> {
    Vec::new()
}

/// Every platform tile: available first, then planned.
#[must_use]
pub fn infos() -> Vec<PlatformInfo> {
    let mut out: Vec<PlatformInfo> = all().iter().map(|p| p.info()).collect();
    out.extend(planned().into_iter().filter(|p| get(p.id).is_none()));
    out
}

#[must_use]
pub fn info(id: PlatformId) -> PlatformInfo {
    infos()
        .into_iter()
        .find(|p| p.id == id)
        .expect("every platform has a tile")
}
