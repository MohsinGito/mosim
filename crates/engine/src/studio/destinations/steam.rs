//! Steam store trailer. Steamworks' trailer page (partner.steamgames.com/doc/store/trailer): the
//! highest size you have up to 1920×1080, 30 or 60 fps, 5,000+ kbps, MP4 with H.264 and AAC
//! preferred. Mosim exports at YouTube's rates (above Steam's floor).

use super::{Destination, EVEN_LOUDNESS, youtube_bitrates};

pub fn destination() -> Destination {
    Destination {
        id: "steam".into(),
        name: "Steam trailer".into(),
        group: "stores".into(),
        summary: "1920×1080 · 30 or 60 fps".into(),
        sizes: vec![[1920, 1080]],
        max_fps: Some(60.0),
        min_us: None,
        max_us: None,
        max_bytes: None,
        sample_rates: Vec::new(),
        bitrates: youtube_bitrates(),
        audio_bitrate: 256_000,
        loudness: Some(EVEN_LOUDNESS),
        source: Some("https://partner.steamgames.com/doc/store/trailer".into()),
        note: None,
    }
}
