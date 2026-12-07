//! TikTok (ads.tiktok.com help, "How to create TikTok Pangle playable ads"): a zip under 5 MB
//! with `index.html` and `config.json` (`playable_orientation`) at its top, TikTok's playable SDK
//! at the end of `<body>`, `window.openAppStore()` for the click, no MRAID, no network requests.

use super::{MB, Network, NetworkPackage};

pub fn network() -> Network {
    Network {
        id: "tiktok".into(),
        name: "TikTok".into(),
        package: NetworkPackage::Zip,
        max_bytes: Some(5 * MB),
        max_files: None,
        mraid: None,
        install: "if (window.openAppStore) window.openAppStore();".into(),
        head: Vec::new(),
        body_end: vec![
            r#"<script src="https://sf16-muse-va.ibytedtos.com/obj/union-fe-nc-i18n/playable/sdk/playable-sdk.js"></script>"#.into(),
        ],
        rules: vec![
            "No network requests or redirects".into(),
            "Works on many kinds of phones".into(),
        ],
        source: "https://ads.tiktok.com/help/article/how-to-create-tiktok-pangle-playable-ads"
            .into(),
    }
}
