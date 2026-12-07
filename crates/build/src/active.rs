//! The active platform (doc 16, like Unity's "Switch Platform"): what the Build tab shows and
//! what `mosim build run` builds when no target is named. Per machine, in
//! `.mosim/local/build/active.json`. Switching only changes this file: each platform's targets
//! keep their own settings in `.mosim/build/targets/`, untouched.

use std::collections::BTreeMap;
use std::path::PathBuf;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Result;
use crate::target::{self, PlatformId, Profile, Target};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ActiveBuild {
    /// The platform switched to; `None` until the first target or switch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub platform: Option<PlatformId>,
    /// The target last used on each platform.
    #[serde(default)]
    pub targets: BTreeMap<PlatformId, String>,
    /// The profile last used on each platform.
    #[serde(default)]
    pub profiles: BTreeMap<PlatformId, Profile>,
}

fn path(project: &Project) -> PathBuf {
    project.local_dir().join("build").join("active.json")
}

/// The saved choice, with the platform and targets fixed up against the targets that exist:
/// no platform yet → the first target's; a remembered target that's gone → the platform's first.
#[must_use]
pub fn load(project: &Project, targets: &[Target]) -> ActiveBuild {
    let mut active: ActiveBuild = fsutil::read_json(&path(project)).unwrap_or_default();
    if active.platform.is_none() {
        active.platform = targets.first().map(|t| t.platform);
    }
    active.targets.retain(|platform, id| {
        targets
            .iter()
            .any(|t| &t.id == id && t.platform == *platform)
    });
    for t in targets {
        active
            .targets
            .entry(t.platform)
            .or_insert_with(|| t.id.clone());
    }
    active
}

/// Switches platform (and remembers the target and profile used there).
pub fn switch(
    project: &Project,
    platform: PlatformId,
    target: Option<&str>,
    profile: Option<Profile>,
) -> Result<ActiveBuild> {
    let all = target::list(project);
    let mut active = load(project, &all);
    active.platform = Some(platform);
    if let Some(id) = target {
        let t = all
            .iter()
            .find(|t| t.id == id)
            .ok_or_else(|| crate::Error::NotFound(format!("build target {id}")))?;
        if t.platform != platform {
            return Err(crate::Error::Invalid(format!(
                "{id} is a {} target, not {}",
                t.platform.as_str(),
                platform.as_str()
            )));
        }
        active.targets.insert(platform, id.to_owned());
    }
    if let Some(p) = profile {
        active.profiles.insert(platform, p);
    }
    fsutil::write_json(&path(project), &active)?;
    Ok(active)
}

/// The target of the active platform (what `mosim build run` builds when none is named).
#[must_use]
pub fn current(project: &Project) -> Option<String> {
    let all = target::list(project);
    let active = load(project, &all);
    active.targets.get(&active.platform?).cloned()
}
