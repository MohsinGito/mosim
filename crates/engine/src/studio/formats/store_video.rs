//! Store video: real gameplay for the store pages (App Store app previews, Google Play's
//! YouTube video, Steam's trailer). Each destination carries its store's rules and source.

use super::{StudioFormat, video};

pub fn format() -> StudioFormat {
    video(
        "store-video",
        "Store video",
        "App preview, promo video",
        &["16:9", "9:16"],
        &["app-store", "google-play", "steam"],
    )
}
