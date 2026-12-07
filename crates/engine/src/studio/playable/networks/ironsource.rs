//! ironSource (docs.unity.com, ironSource Exchange MRAID guidelines): MRAID 2.0, everything the
//! phone downloads up to 4 MB, `mraid.open(url)` for the click, a loading screen, plays without a
//! tap, no own timer or close button.

use super::{MB, MRAID_OPEN, Network, NetworkPackage};

pub fn network() -> Network {
    Network {
        id: "ironsource".into(),
        name: "ironSource".into(),
        package: NetworkPackage::Html,
        max_bytes: Some(4 * MB),
        max_files: None,
        mraid: Some("2.0".into()),
        install: MRAID_OPEN.into(),
        head: Vec::new(),
        body_end: Vec::new(),
        rules: vec![
            "Shows a loading screen and plays without a tap".into(),
            "No own timer or close button".into(),
        ],
        source: "https://docs.unity.com/en-us/grow/programmatic/ironsource-exchange/mraid-specifications-guidelines".into(),
    }
}
