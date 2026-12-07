//! Image ad: one design for the feed, story and banner sizes ad networks take. Meta's image ad
//! guide (facebook.com/business/ads-guide/image): JPG or PNG up to 30 MB, 1080×1080 square,
//! 1080×1350 tall feed, 1080×1920 stories. Google Ads uploaded image ads
//! (support.google.com/google-ads/answer/1722096): GIF, JPG or PNG up to 150 KB in the standard
//! display sizes, and 1200×628 for wide responsive display pictures.

use super::{DesignTemplate, KB, PictureFormat, at, backdrop, blank, button, mb, pin, size, text};
use crate::picture::{PinScale, PinSide};

const META: &str = "https://www.facebook.com/business/ads-guide/image";
const GOOGLE: &str = "https://support.google.com/google-ads/answer/1722096";

pub fn format() -> PictureFormat {
    let meta = |id, name, s| size(id, name, s, "Meta", Some(META)).max(mb(30));
    let google = |id, name, s| {
        size(id, name, s, "Google Ads", Some(GOOGLE))
            .types(&["png", "jpg", "gif"])
            .max(150 * KB)
    };
    let main = [1080, 1080];
    PictureFormat {
        id: "image-ad".into(),
        name: "Image ad".into(),
        summary: "Feed, story and banner sizes for ad networks".into(),
        sizes: vec![
            meta("square", "Feed square", main),
            meta("tall", "Feed tall", [1080, 1350]),
            meta("story", "Story", [1080, 1920]),
            size("wide", "Wide", [1200, 628], "Google Ads", Some(GOOGLE)).max(mb(5)),
            google("rectangle", "Medium rectangle", [300, 250]),
            google("leaderboard", "Leaderboard", [728, 90]),
            google("mobile", "Mobile banner", [320, 50]),
            google("half-page", "Half page", [300, 600]),
        ],
        templates: vec![
            DesignTemplate {
                id: "headline-button".into(),
                name: "Headline and button".into(),
                background: Some("#101826".into()),
                layers: {
                    let mut l = vec![
                        backdrop(main, "#3a7bd5", "#16213e"),
                        text(
                            "headline",
                            "Headline",
                            "Your game's big moment",
                            96.0,
                            true,
                            at(main, 0.5, 0.2, 0.86, 0.24),
                            pin(PinSide::Center, PinSide::Start, PinScale::Fit),
                        ),
                    ];
                    l.extend(button(main, 0.86, "PLAY FREE"));
                    l
                },
            },
            blank(main),
        ],
    }
}
