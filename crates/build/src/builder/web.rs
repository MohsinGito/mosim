//! The web builder: Phaser, Three.js and any web game with a `build` script. Runs the game's own
//! build (usually Vite) with the package manager its lockfile names; installs dependencies first
//! when `node_modules` is missing.

use std::path::{Path, PathBuf};

use mosim_project::Project;
use serde_json::Value;

use super::{Builder, Step};
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::target::{PlatformId, Profile, Target};
use crate::{Error, Result, toolchain};

pub struct WebBuilder;

/// The package manager a lockfile names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PackageManager {
    Bun,
    Pnpm,
    Yarn,
    Npm,
}

impl PackageManager {
    #[must_use]
    pub fn detect(root: &Path) -> Self {
        if root.join("bun.lock").is_file() || root.join("bun.lockb").is_file() {
            Self::Bun
        } else if root.join("pnpm-lock.yaml").is_file() {
            Self::Pnpm
        } else if root.join("yarn.lock").is_file() {
            Self::Yarn
        } else {
            Self::Npm
        }
    }

    #[must_use]
    pub fn bin(self) -> &'static str {
        match self {
            Self::Bun => "bun",
            Self::Pnpm => "pnpm",
            Self::Yarn => "yarn",
            Self::Npm => "npm",
        }
    }

    /// Where to get it when it's missing.
    fn url(self) -> &'static str {
        match self {
            Self::Bun => "https://bun.sh",
            Self::Pnpm => "https://pnpm.io/installation",
            Self::Yarn => "https://yarnpkg.com/getting-started/install",
            Self::Npm => "https://nodejs.org",
        }
    }
}

fn package_json(root: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(root.join("package.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn has_build_script(root: &Path) -> bool {
    package_json(root).is_some_and(|p| p["scripts"]["build"].is_string())
}

/// The build command: the target's `buildCmd`, else the package manager's `run build`.
fn build_cmd(root: &Path, target: &Target, profile: Profile) -> Option<(String, bool)> {
    if let Some(cmd) = target.setting_str(profile, "buildCmd") {
        return Some((cmd.to_owned(), true));
    }
    has_build_script(root).then(|| {
        (
            format!("{} run build", PackageManager::detect(root).bin()),
            false,
        )
    })
}

/// `outDir` from a Vite config, when it sets a literal one.
fn vite_out_dir(root: &Path) -> Option<String> {
    let re = regex::Regex::new(r#"outDir\s*:\s*["'`]([^"'`]+)["'`]"#).expect("valid regex");
    [
        "vite.config.ts",
        "vite.config.js",
        "vite.config.mjs",
        "vite.config.mts",
    ]
    .iter()
    .filter_map(|f| std::fs::read_to_string(root.join(f)).ok())
    .find_map(|text| re.captures(&text).map(|c| c[1].to_owned()))
}

impl Builder for WebBuilder {
    fn id(&self) -> &'static str {
        "web"
    }

    fn label(&self) -> &'static str {
        "Web (Phaser, Three.js, Vite)"
    }

    /// The web build runs everywhere: platforms wrap it (Capacitor, Electron, Tauri).
    fn platforms(&self) -> &'static [PlatformId] {
        &PlatformId::ALL
    }

    fn detect(&self, project: &Project) -> bool {
        project.root().join("package.json").is_file()
    }

    fn doctor(&self, project: &Project, target: &Target) -> Vec<ReadyRow> {
        let root = project.root();
        let pm = PackageManager::detect(root);
        let mut rows = Vec::new();

        let mut tools = vec![pm.bin()];
        if pm != PackageManager::Bun {
            tools.insert(0, "node");
        }
        let found: Vec<_> = tools.iter().map(|t| toolchain::detect(t)).collect();
        rows.push(match found.iter().find(|t| !t.found) {
            None => ReadyRow::new(
                "toolchain",
                "Toolchain",
                ReadyStatus::Ok,
                found
                    .iter()
                    .map(|t| {
                        format!(
                            "{} {} · {}",
                            t.id,
                            t.version.as_deref().unwrap_or("?"),
                            t.path.as_deref().unwrap_or("")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("  "),
            ),
            Some(missing) => {
                let url = if missing.id == "node" {
                    "https://nodejs.org"
                } else {
                    pm.url()
                };
                ReadyRow::new(
                    "toolchain",
                    "Toolchain",
                    ReadyStatus::Error,
                    format!("{} isn't installed (or isn't on PATH)", missing.id),
                )
                .fix(&format!("Get {}", missing.id), FixAction::Open, url)
            }
        });

        rows.push(match build_cmd(root, target, Profile::Release) {
            Some((cmd, custom)) => ReadyRow::new(
                "build-command",
                "Build command",
                ReadyStatus::Ok,
                if custom {
                    cmd
                } else {
                    format!("{cmd} (package.json)")
                },
            ),
            None => ReadyRow::new(
                "build-command",
                "Build command",
                ReadyStatus::Error,
                "No build script in package.json and no build command set",
            )
            .fix("Set command", FixAction::Settings, "settings.buildCmd"),
        });

        if !root.join("node_modules").is_dir() && root.join("package.json").is_file() {
            rows.push(ReadyRow::new(
                "dependencies",
                "Dependencies",
                ReadyStatus::Ok,
                format!(
                    "Not installed yet: the first build runs `{} install`",
                    pm.bin()
                ),
            ));
        }
        rows
    }

    fn steps(&self, project: &Project, target: &Target, profile: Profile) -> Result<Vec<Step>> {
        let root = project.root();
        let (cmd, _) = build_cmd(root, target, profile).ok_or_else(|| {
            Error::Invalid(
                "no build script in package.json; set a build command in Settings".into(),
            )
        })?;
        let mut steps = Vec::new();
        if !root.join("node_modules").is_dir() && root.join("package.json").is_file() {
            steps.push(Step::shell(
                "Install dependencies",
                format!("{} install", PackageManager::detect(root).bin()),
                root,
            ));
        }
        // Sheets out of date with their PNGs are packed first, so the build draws the art as it is.
        if !mosim_engine::sheets::stale(project).is_empty() {
            let root = root.to_path_buf();
            steps.push(Step::func(
                "Pack sprite sheets",
                "mosim art pack",
                move |line| {
                    let project = Project::open(&root)?;
                    let (_, sheets) = mosim_engine::sheets::pack(&project, None, false)
                        .map_err(|e| Error::Invalid(e.to_string()))?;
                    for s in sheets.iter().filter(|s| s.packed) {
                        line(&format!("{}: {} frames", s.name, s.frames));
                    }
                    Ok(())
                },
            ));
        }
        let node_env = if profile.optimized() {
            "production"
        } else {
            "development"
        };
        let mut build = Step::shell("Build", cmd, root).env("NODE_ENV", node_env);
        // A playtest build (doc 22): retention records real players and keeps quit strips; with
        // `collect` the runtime posts them there (the game's own backend or collector).
        if target
            .setting(profile, "playtest")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
        {
            build = build.env("MOSIM_PLAYTEST", "1");
            if let Some(url) = target.setting_str(profile, "collect") {
                build = build.env("MOSIM_COLLECT", url);
            }
        }
        steps.push(build);
        Ok(steps)
    }

    fn output(&self, project: &Project, target: &Target, profile: Profile) -> PathBuf {
        let dir = target
            .setting_str(profile, "outDir")
            .map(str::to_owned)
            .or_else(|| vite_out_dir(project.root()))
            .unwrap_or_else(|| "dist".to_owned());
        project.root().join(dir)
    }
}
