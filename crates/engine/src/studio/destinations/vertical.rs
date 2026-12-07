//! TikTok, Instagram Reels and YouTube Shorts: a tall 1080×1920 video. Their help pages change
//! often and don't agree on lengths and file sizes, so Mosim checks none; the size is the one
//! all three show full screen, and the bit rates are YouTube's.

use super::{Destination, EVEN_LOUDNESS, youtube_bitrates};

pub fn destination() -> Destination {
    Destination {
        id: "vertical".into(),
        name: "TikTok, Reels, Shorts".into(),
        group: "social".into(),
        summary: "1080×1920 tall".into(),
        sizes: vec![[1080, 1920]],
        max_fps: Some(60.0),
        min_us: None,
        max_us: None,
        max_bytes: None,
        sample_rates: Vec::new(),
        bitrates: youtube_bitrates(),
        audio_bitrate: 256_000,
        loudness: Some(EVEN_LOUDNESS),
        source: None,
        note: Some("The apps put buttons and captions over the bottom and right edges.".into()),
    }
}
