//! Video ad: a short ad cut from the game, tall first. Ad networks' own length and file rules
//! differ and change, so Mosim checks the destinations' rules only; the shapes are the three
//! the networks show (Mosim's choice of which to offer).

use super::{StudioFormat, video};

pub fn format() -> StudioFormat {
    video(
        "video-ad",
        "Video ad",
        "TikTok, Meta, AppLovin",
        &["9:16", "1:1", "16:9"],
        &["vertical", "square", "youtube"],
    )
}
