//! Trailer: launch, update or teaser, wide, for YouTube and Steam plus a full-quality master.

use super::{StudioFormat, video};

pub fn format() -> StudioFormat {
    video(
        "trailer",
        "Trailer",
        "Launch, update, teaser",
        &["16:9"],
        &["youtube", "steam", "master"],
    )
}
