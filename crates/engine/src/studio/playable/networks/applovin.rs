//! `AppLovin` (support.applovin.com, "Best practices and guidelines" for creatives): one HTML file,
//! every resource inside it, up to 5 MB, MRAID 2.0, `mraid.open()` for the click, no network
//! calls, and it must work turned both ways.

use super::{MB, MRAID_OPEN, Network, NetworkPackage};

pub fn network() -> Network {
    Network {
        id: "applovin".into(),
        name: "AppLovin".into(),
        package: NetworkPackage::Html,
        max_bytes: Some(5 * MB),
        max_files: None,
        mraid: Some("2.0".into()),
        install: MRAID_OPEN.into(),
        head: Vec::new(),
        body_end: Vec::new(),
        rules: vec![
            "No network calls while it plays".into(),
            "Works upright and sideways".into(),
        ],
        source: "https://support.applovin.com/en/growth/promoting-your-apps/creatives/best-practices-and-guidelines".into(),
    }
}
