//! A square post (1080×1080) for feeds. Mosim's own size choice; no rules to check.

use super::{Destination, EVEN_LOUDNESS, youtube_bitrates};

pub fn destination() -> Destination {
    Destination {
        id: "square".into(),
        name: "Square post".into(),
        group: "social".into(),
        summary: "1080×1080".into(),
        sizes: vec![[1080, 1080]],
        max_fps: Some(60.0),
        min_us: None,
        max_us: None,
        max_bytes: None,
        sample_rates: Vec::new(),
        bitrates: youtube_bitrates(),
        audio_bitrate: 256_000,
        loudness: Some(EVEN_LOUDNESS),
        source: None,
        note: None,
    }
}
