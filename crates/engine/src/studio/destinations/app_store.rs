//! App Store app preview. Rules from App Store Connect's "App preview specifications"
//! (developer.apple.com/help/app-store-connect/reference/app-information/app-preview-specifications):
//! accepted sizes per device, 15–30 s, up to 30 fps, up to 500 MB, H.264 at a 10–12 Mbps target,
//! stereo 256 kbps AAC at 44.1 or 48 kHz.

use super::{Bitrate, Destination, EVEN_LOUDNESS};

pub fn destination() -> Destination {
    Destination {
        id: "app-store".into(),
        name: "App Store preview".into(),
        group: "stores".into(),
        summary: "886×1920 · 30 fps · 15–30 s".into(),
        // Newest iPhones first, then older iPhones, then iPad.
        sizes: vec![
            [886, 1920],
            [1920, 886],
            [1080, 1920],
            [1920, 1080],
            [750, 1334],
            [1334, 750],
            [1200, 1600],
            [1600, 1200],
            [900, 1200],
            [1200, 900],
        ],
        max_fps: Some(30.0),
        min_us: Some(15_000_000),
        max_us: Some(30_000_000),
        max_bytes: Some(500_000_000),
        sample_rates: vec![44_100, 48_000],
        // Apple's target is 10–12 Mbps.
        bitrates: vec![Bitrate {
            lines: 0,
            standard: 11_000_000,
            high: 11_000_000,
        }],
        audio_bitrate: 256_000,
        loudness: Some(EVEN_LOUDNESS),
        source: Some(
            "https://developer.apple.com/help/app-store-connect/reference/app-information/app-preview-specifications"
                .into(),
        ),
        note: Some("Apple wants previews made from the app itself.".into()),
    }
}
