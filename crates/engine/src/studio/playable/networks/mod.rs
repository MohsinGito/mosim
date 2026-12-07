//! Ad networks a playable is packed for (plan `studio-content`, Phase 6). Each network is a
//! plugin: one file with the rules its own help pages publish (each with its page in `source`),
//! how its install button is called and what it needs added to the file, plus one line in
//! [`all`]. A rule a page doesn't state isn't checked.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

mod applovin;
mod google;
mod ironsource;
mod meta;
mod tiktok;
mod unity;

/// Every network, in the order the playable editor lists them.
#[must_use]
pub fn all() -> Vec<Network> {
    vec![
        applovin::network(),
        unity::network(),
        meta::network(),
        google::network(),
        tiktok::network(),
        ironsource::network(),
    ]
}

/// One network by id.
#[must_use]
pub fn get(id: &str) -> Option<Network> {
    all().into_iter().find(|n| n.id == id)
}

/// How a network takes the playable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NetworkPackage {
    /// One HTML file with everything inside it.
    Html,
    /// A zip with `index.html` (and the network's own files) at its top.
    Zip,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Network {
    pub id: String,
    pub name: String,
    pub package: NetworkPackage,
    /// The largest file it takes.
    #[ts(type = "number | null")]
    pub max_bytes: Option<u64>,
    /// Most files in its zip.
    pub max_files: Option<u32>,
    /// The MRAID version it runs the ad in, when it uses MRAID.
    pub mraid: Option<String>,
    /// The JavaScript the install button runs (`url` is the store page).
    pub install: String,
    /// Tags added at the top of `<head>`.
    pub head: Vec<String>,
    /// Tags added at the end of `<body>`.
    pub body_end: Vec<String>,
    /// Rules Mosim can't check from the file, shown under the checks.
    pub rules: Vec<String>,
    /// Where the rules come from.
    pub source: String,
}

pub(crate) const MB: u64 = 1024 * 1024;

/// The MRAID install call: `mraid.open` once MRAID is there, else a plain link.
pub(crate) const MRAID_OPEN: &str =
    "if (window.mraid && mraid.open) mraid.open(url); else window.open(url, '_blank');";
