//! Targets: `.mosim/build/targets/<id>.target.json` (doc 16, Files).

use std::path::PathBuf;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use crate::{Error, Result};

/// Where the game runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum PlatformId {
    Web,
    Android,
    Ios,
    Macos,
    Windows,
    Linux,
}

impl PlatformId {
    pub const ALL: [Self; 6] = [
        Self::Web,
        Self::Android,
        Self::Ios,
        Self::Macos,
        Self::Windows,
        Self::Linux,
    ];

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Web => "web",
            Self::Android => "android",
            Self::Ios => "ios",
            Self::Macos => "macos",
            Self::Windows => "windows",
            Self::Linux => "linux",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.as_str() == s)
    }
}

/// How to build: three, fixed (doc 16, Words).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Profile {
    /// Fast and debuggable.
    Dev,
    /// Optimized and signed: what ships.
    #[default]
    Release,
    /// Release plus stats.
    Profile,
}

impl Profile {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dev => "dev",
            Self::Release => "release",
            Self::Profile => "profile",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "dev" => Some(Self::Dev),
            "release" => Some(Self::Release),
            "profile" => Some(Self::Profile),
            _ => None,
        }
    }

    /// Release and profile builds are optimized like what ships.
    #[must_use]
    pub fn optimized(self) -> bool {
        self != Self::Dev
    }
}

/// What players see: name, id, version.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Identity {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub app_id: Option<String>,
    pub version: String,
    /// Written by Mosim only: +1 on every release build.
    #[serde(default)]
    pub build: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub orientation: Option<String>,
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: Map<String, Value>,
}

/// Size limits a build is checked against.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Budget {
    #[serde(
        rename = "downloadMB",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub download_mb: Option<f64>,
    #[serde(rename = "installMB", default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub install_mb: Option<f64>,
}

/// One thing Mosim can build. Unknown keys are kept, so saving never drops an agent's fields.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Target {
    pub id: String,
    pub platform: PlatformId,
    /// The engine builder plugin (`web`).
    pub builder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub wrapper: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub store: Option<String>,
    pub identity: Identity,
    /// Platform settings (the platform's schema describes them).
    #[serde(default)]
    #[ts(type = "Record<string, unknown>")]
    pub settings: Map<String, Value>,
    /// Keys per profile as `secret:<name>` keychain refs.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    #[ts(type = "Record<string, string>")]
    pub signing: Map<String, Value>,
    /// Per-profile overrides of `settings`.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    #[ts(type = "Record<string, Record<string, unknown>>")]
    pub profiles: Map<String, Value>,
    #[serde(default)]
    pub budget: Budget,
    /// Fields an agent filled that the user hasn't touched (dotted paths).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agent_filled: Vec<String>,
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: Map<String, Value>,
}

impl Target {
    /// A setting for a profile: the profile's override, else the target's setting.
    #[must_use]
    pub fn setting(&self, profile: Profile, key: &str) -> Option<&Value> {
        self.profiles
            .get(profile.as_str())
            .and_then(|p| p.get(key))
            .or_else(|| self.settings.get(key))
    }

    /// A string setting for a profile, empty strings counting as unset.
    #[must_use]
    pub fn setting_str(&self, profile: Profile, key: &str) -> Option<&str> {
        self.setting(profile, key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
}

/// `.mosim/build/`.
#[must_use]
pub fn build_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("build")
}

/// `.mosim/build/targets/`.
#[must_use]
pub fn targets_dir(project: &Project) -> PathBuf {
    build_dir(project).join("targets")
}

/// `.mosim/build/targets/<id>.target.json`.
#[must_use]
pub fn target_path(project: &Project, id: &str) -> PathBuf {
    targets_dir(project).join(format!("{id}.target.json"))
}

/// Target ids are content ids: lowercase, digits, `.` and `-`.
#[must_use]
pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.split(['.', '-']).all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

/// Every target, by id. Unreadable files are skipped with a warning (the schema check names them).
#[must_use]
pub fn list(project: &Project) -> Vec<Target> {
    let Ok(entries) = std::fs::read_dir(targets_dir(project)) else {
        return Vec::new();
    };
    let mut targets: Vec<Target> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.strip_suffix(".target.json")?;
            match fsutil::read_json::<Target>(&e.path()) {
                Ok(t) => Some(t),
                Err(err) => {
                    tracing::warn!(%err, file = name, "unreadable build target");
                    None
                }
            }
        })
        .collect();
    targets.sort_by(|a, b| a.id.cmp(&b.id));
    targets
}

pub fn load(project: &Project, id: &str) -> Result<Target> {
    let path = target_path(project, id);
    if !path.is_file() {
        return Err(Error::NotFound(format!("build target {id}")));
    }
    Ok(fsutil::read_json(&path)?)
}

/// Validates and writes a target. The build number is Mosim's: a save keeps the one on disk.
pub fn save(project: &Project, mut target: Target) -> Result<Target> {
    if !is_valid_id(&target.id) {
        return Err(Error::Invalid(format!(
            "target id {:?} must be lowercase letters, digits, '.' or '-'",
            target.id
        )));
    }
    if target.identity.name.trim().is_empty() {
        return Err(Error::Invalid("the display name cannot be empty".into()));
    }
    if crate::builder::get(&target.builder).is_none() {
        return Err(Error::Invalid(format!(
            "unknown builder {:?}",
            target.builder
        )));
    }
    if let Ok(old) = load(project, &target.id) {
        target.identity.build = old.identity.build;
    }
    write(project, &target)?;
    Ok(target)
}

pub(crate) fn write(project: &Project, target: &Target) -> Result<()> {
    let mut value = serde_json::to_value(target).map_err(|e| Error::Invalid(e.to_string()))?;
    if let Value::Object(map) = &mut value {
        let mut ordered = Map::new();
        ordered.insert(
            "$schema".into(),
            Value::String(mosim_project::schema::schema_url("build-target")),
        );
        for (k, v) in std::mem::take(map) {
            if k != "$schema" {
                ordered.insert(k, v);
            }
        }
        *map = ordered;
    }
    fsutil::write_json(&target_path(project, &target.id), &value)?;
    Ok(())
}

/// Creates a target from the platform's template (`id` defaults to the platform, then `-2`…).
pub fn create(
    project: &Project,
    platform: PlatformId,
    id: Option<&str>,
    store: Option<&str>,
) -> Result<Target> {
    let plugin = crate::platform::get(platform).ok_or_else(|| {
        Error::Invalid(format!(
            "{} builds aren't available yet",
            crate::platform::info(platform).label
        ))
    })?;
    let mut target = plugin.template(project);
    if let Some(builder) = crate::builder::get(&target.builder) {
        if !builder.platforms().contains(&platform) {
            return Err(Error::Invalid(format!(
                "{} doesn't build for {}",
                builder.label(),
                crate::platform::info(platform).label
            )));
        }
    }
    if let Some(store) = store.filter(|s| !s.is_empty()) {
        target.store = Some(store.to_owned());
        plugin.apply_store(&mut target);
    }
    let base = id.map_or_else(
        || match &target.store {
            Some(store) => format!("{}-{store}", platform.as_str()),
            None => platform.as_str().to_owned(),
        },
        str::to_owned,
    );
    if id.is_some() && target_path(project, &base).exists() {
        return Err(Error::Invalid(format!(
            "a target named {base} already exists"
        )));
    }
    let mut unique = base.clone();
    let mut n = 2;
    while target_path(project, &unique).exists() {
        unique = format!("{base}-{n}");
        n += 1;
    }
    target.id = unique;
    if !is_valid_id(&target.id) {
        return Err(Error::Invalid(format!(
            "target id {:?} must be lowercase letters, digits, '.' or '-'",
            target.id
        )));
    }
    write(project, &target)?;
    Ok(target)
}

pub fn delete(project: &Project, id: &str) -> Result<()> {
    let path = target_path(project, id);
    if !path.is_file() {
        return Err(Error::NotFound(format!("build target {id}")));
    }
    std::fs::remove_file(&path).map_err(|e| Error::io(path.display().to_string(), e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_overrides_settings() {
        let target: Target = serde_json::from_value(serde_json::json!({
            "id": "web", "platform": "web", "builder": "web",
            "identity": { "name": "G", "version": "1.0.0" },
            "settings": { "format": "folder", "sourceMaps": "strip" },
            "profiles": { "dev": { "sourceMaps": "ship" } },
            "somethingNew": 1
        }))
        .unwrap();
        assert_eq!(target.setting_str(Profile::Dev, "sourceMaps"), Some("ship"));
        assert_eq!(
            target.setting_str(Profile::Release, "sourceMaps"),
            Some("strip")
        );
        assert!(target.extra.contains_key("somethingNew"));
    }
}
