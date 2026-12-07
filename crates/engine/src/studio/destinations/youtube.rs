//! YouTube. "YouTube recommended upload encoding settings" (support.google.com/youtube/answer/1722171):
//! MP4 with the moov first and no edit lists, H.264 High, AAC-LC at 48 kHz, stereo 384 kbps, and
//! bit rates by size and frame rate. Any size (a tall video becomes a Short).

use super::{Destination, EVEN_LOUDNESS, youtube_bitrates};

pub fn destination() -> Destination {
    Destination {
        id: "youtube".into(),
        name: "YouTube".into(),
        group: "social".into(),
        summary: "The edit's own size and frame rate".into(),
        sizes: Vec::new(),
        max_fps: None,
        min_us: None,
        max_us: None,
        max_bytes: None,
        sample_rates: vec![48_000],
        bitrates: youtube_bitrates(),
        audio_bitrate: 384_000,
        loudness: Some(EVEN_LOUDNESS),
        source: Some("https://support.google.com/youtube/answer/1722171".into()),
        note: None,
    }
}
