//! Google Play: the store page's video is a YouTube link, so the file is a YouTube upload (same
//! quality as [`super::youtube`]); there are no extra file rules to check.

use super::{Destination, EVEN_LOUDNESS, youtube_bitrates};

pub fn destination() -> Destination {
    Destination {
        id: "google-play".into(),
        name: "Google Play".into(),
        group: "stores".into(),
        summary: "Upload to YouTube, then add its link".into(),
        sizes: Vec::new(),
        max_fps: None,
        min_us: None,
        max_us: None,
        max_bytes: None,
        sample_rates: Vec::new(),
        bitrates: youtube_bitrates(),
        audio_bitrate: 384_000,
        loudness: Some(EVEN_LOUDNESS),
        source: None,
        note: Some("Google Play shows a YouTube video: upload this file there and paste the link in Play Console.".into()),
    }
}
