//! The `project/<id>/build` topic: every target with its Ready rows and recent builds, the
//! platform tiles, and the build running now (filled in by the daemon).

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::capabilities::CodeFacts;
use crate::doctor::{self, ReadyRow};
use crate::platform::{self, PlatformInfo};
use crate::run::{self, BuildRecord};
use crate::target::{self, Profile, Target, targets_dir};

/// Builds listed per target.
const LISTED: usize = 10;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TargetState {
    pub target: Target,
    pub ready: Vec<ReadyRow>,
    /// Nothing blocks a build.
    pub ready_ok: bool,
    /// Newest first, without reports.
    pub builds: Vec<BuildRecord>,
}

/// A target file that doesn't parse (the schema check says why).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BrokenTarget {
    pub file: String,
    pub error: String,
}

/// The build running now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunningBuild {
    pub build: String,
    pub target: String,
    pub profile: Profile,
    pub step: String,
    pub started: f64,
    pub cancelling: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BuildState {
    pub targets: Vec<TargetState>,
    pub broken: Vec<BrokenTarget>,
    pub platforms: Vec<PlatformInfo>,
    /// The engine builder new targets use (`web`), when Mosim recognises the project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub builder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub running: Option<RunningBuild>,
    /// The platform switched to, and the target and profile last used on each.
    pub active: crate::active::ActiveBuild,
    /// Computers that build what this one can't (a Mac for iOS).
    pub hosts: Vec<crate::remote::BuildHost>,
}

/// The topic's state (blocking: the Ready rows probe tools). `live` are build ids running now;
/// any other build still marked running was interrupted. `facts` come from the index.
#[must_use]
pub fn state(project: &Project, live: &[String], facts: &CodeFacts) -> BuildState {
    let targets: Vec<TargetState> = target::list(project)
        .into_iter()
        .map(|target| {
            run::settle_interrupted(project, &target.id, live);
            let ready = doctor::doctor(project, &target, facts);
            TargetState {
                ready_ok: doctor::ready(&ready),
                builds: run::list(project, &target.id, LISTED)
                    .iter()
                    .map(BuildRecord::summary)
                    .collect(),
                ready,
                target,
            }
        })
        .collect();
    let all: Vec<Target> = targets.iter().map(|t| t.target.clone()).collect();
    BuildState {
        active: crate::active::load(project, &all),
        broken: broken(project, &targets),
        targets,
        platforms: platform::infos(),
        builder: crate::builder::for_project(project).map(|b| b.id().to_owned()),
        running: None,
        hosts: crate::remote::hosts(),
    }
}

fn broken(project: &Project, ok: &[TargetState]) -> Vec<BrokenTarget> {
    let Ok(entries) = std::fs::read_dir(targets_dir(project)) else {
        return Vec::new();
    };
    let mut out: Vec<BrokenTarget> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let id = name.strip_suffix(".target.json")?;
            if ok.iter().any(|t| t.target.id == id) {
                return None;
            }
            let error = match mosim_project::fsutil::read_json::<Target>(&e.path()) {
                Ok(_) => format!("its id doesn't match the file name ({id})"),
                Err(err) => err.to_string(),
            };
            Some(BrokenTarget {
                file: project.relative(&e.path()).unwrap_or(name),
                error,
            })
        })
        .collect();
    out.sort_by(|a, b| a.file.cmp(&b.file));
    out
}
