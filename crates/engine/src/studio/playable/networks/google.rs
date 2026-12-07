//! Google Ads (support.google.com/google-ads/answer/9981650, HTML5 for App campaigns): a zip up
//! to 5 MB with at most 512 files, `exitapi.js` in the head and `ExitApi.exit()` for the click,
//! an `ad.orientation` meta tag, and no outside files but Google's listed libraries.

use super::{MB, Network, NetworkPackage};

pub fn network() -> Network {
    Network {
        id: "google".into(),
        name: "Google".into(),
        package: NetworkPackage::Zip,
        max_bytes: Some(5 * MB),
        max_files: Some(512),
        mraid: None,
        install: "if (window.ExitApi) ExitApi.exit();".into(),
        head: vec![
            // The orientation tag is filled from the playable's orientation when packed.
            r#"<meta name="ad.orientation" content="{orientation}">"#.into(),
            r#"<script type="text/javascript" src="https://tpc.googlesyndication.com/pagead/gadgets/html5/api/exitapi.js"></script>"#.into(),
        ],
        body_end: Vec::new(),
        rules: vec!["No outside files except Google's listed libraries".into()],
        source: "https://support.google.com/google-ads/answer/9981650".into(),
    }
}
