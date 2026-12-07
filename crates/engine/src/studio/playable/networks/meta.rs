//! Meta (developers.facebook.com, playable ad format): a single HTML file is refused over 2 MB
//! (a zip over 5 MB), the install button calls `FbPlayableAd.onCTAClick()`, and JavaScript
//! redirects are refused.

use super::{MB, Network, NetworkPackage};

pub fn network() -> Network {
    Network {
        id: "meta".into(),
        name: "Meta".into(),
        package: NetworkPackage::Html,
        max_bytes: Some(2 * MB),
        max_files: None,
        mraid: None,
        install: "if (window.FbPlayableAd) FbPlayableAd.onCTAClick();".into(),
        head: Vec::new(),
        body_end: Vec::new(),
        rules: vec![
            "No JavaScript redirects".into(),
            "Runs after a lead-in video, for app installs only".into(),
        ],
        source: "https://developers.facebook.com/docs/app-ads/formats/playable-ad".into(),
    }
}
