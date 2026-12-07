//! How each way did lately (`~/.mosim/fetch/health.json`): its last success and its last
//! failure with the [`FetchError`]. The order skips a way that broke within the hour; Start and
//! `mosim ref fetch --ways` show a red way with its reason. Per machine, not per project.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::FetchError;

/// One way's record. Times are ms since the epoch.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WayHealth {
    #[ts(optional)]
    pub ok: Option<f64>,
    #[ts(optional)]
    pub failed: Option<f64>,
    /// The last failure, when it is newer than the last success.
    #[ts(optional)]
    pub error: Option<FetchError>,
}

impl WayHealth {
    /// Whether its last run here failed because the way itself is broken.
    #[must_use]
    pub fn broken(&self) -> bool {
        matches!(self.error, Some(FetchError::Broken { .. }))
            && self.failed.unwrap_or(0.0) >= self.ok.unwrap_or(0.0)
    }
}

pub struct Health {
    path: PathBuf,
    ways: BTreeMap<String, WayHealth>,
}

impl Health {
    /// The health file under `home` (`~/.mosim`).
    #[must_use]
    pub fn load(home: &Path) -> Self {
        let path = home.join("fetch/health.json");
        let ways = fsutil::read_json(&path).unwrap_or_default();
        Self { path, ways }
    }

    #[must_use]
    pub fn get(&self, way: &str) -> WayHealth {
        self.ways.get(way).cloned().unwrap_or_default()
    }

    pub fn record_ok(&mut self, way: &str) {
        let h = self.ways.entry(way.to_owned()).or_default();
        h.ok = Some(mosim_engine::sessions::now());
        h.error = None;
        self.save();
    }

    /// A failure. Only some say anything about the way (an app missing from a mirror doesn't).
    pub fn record(&mut self, way: &str, error: &FetchError) {
        let h = self.ways.entry(way.to_owned()).or_default();
        h.failed = Some(mosim_engine::sessions::now());
        h.error = Some(error.clone());
        self.save();
    }

    /// When the way last failed as broken, and why (when that is its latest news).
    #[must_use]
    pub fn broken_since(&self, way: &str) -> Option<(f64, String)> {
        let h = self.ways.get(way)?;
        if !h.broken() {
            return None;
        }
        Some((h.failed?, h.error.as_ref()?.to_string()))
    }

    fn save(&self) {
        if let Err(e) = fsutil::write_json(&self.path, &self.ways) {
            tracing::warn!(err = %e, "fetch: could not save health");
        }
    }
}
