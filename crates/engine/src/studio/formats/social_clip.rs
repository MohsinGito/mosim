//! Social clip: a game moment with captions for Shorts, Reels, TikTok and square feeds.

use super::{StudioFormat, video};

pub fn format() -> StudioFormat {
    video(
        "social-clip",
        "Social clip",
        "Shorts, Reels, TikTok",
        &["9:16", "1:1"],
        &["vertical", "square"],
    )
}
