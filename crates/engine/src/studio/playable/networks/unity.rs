//! Unity Ads (docs.unity.com, playable specifications): one `index.html` with every asset inside
//! it, under 5 MB, MRAID 3.0 (Unity adds it), `mraid.open(url)` only after the player has played,
//! start on MRAID `ready`, no network requests, responsive both ways, no own close button.

use super::{MB, MRAID_OPEN, Network, NetworkPackage};

pub fn network() -> Network {
    Network {
        id: "unity".into(),
        name: "Unity".into(),
        package: NetworkPackage::Html,
        max_bytes: Some(5 * MB),
        max_files: None,
        mraid: Some("3.0".into()),
        install: MRAID_OPEN.into(),
        head: Vec::new(),
        body_end: Vec::new(),
        rules: vec![
            "The first tap can't open the store; install comes after playing".into(),
            "Starts on MRAID ready, pauses when not on screen".into(),
            "No network requests, no own close button".into(),
            "Works upright and sideways".into(),
        ],
        source: "https://docs.unity.com/en-us/user-acquisition/creatives/specifications/playable"
            .into(),
    }
}
