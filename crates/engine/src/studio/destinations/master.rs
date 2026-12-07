//! The master file: the edit's own size and frame rate at twice YouTube's bit rates, sound left as
//! mixed. For keeping, or for editing elsewhere. (H.264, not ProRes: Mosim only uses the video
//! chip's own encoders.)

use super::{Bitrate, Destination, youtube_bitrates};

pub fn destination() -> Destination {
    Destination {
        id: "master".into(),
        name: "Master file".into(),
        group: "files".into(),
        summary: "Full size · H.264 · high quality".into(),
        sizes: Vec::new(),
        max_fps: None,
        min_us: None,
        max_us: None,
        max_bytes: None,
        sample_rates: Vec::new(),
        bitrates: youtube_bitrates()
            .into_iter()
            .map(|r| Bitrate {
                lines: r.lines,
                standard: r.standard * 2,
                high: r.high * 2,
            })
            .collect(),
        audio_bitrate: 320_000,
        loudness: None,
        source: None,
        note: None,
    }
}
