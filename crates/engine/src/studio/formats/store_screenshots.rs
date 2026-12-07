//! Store screenshots: a caption over a game screen, at the stores' exact sizes. App Store
//! (developer.apple.com/help/app-store-connect/reference/screenshot-specifications): 6.9-inch
//! iPhone 1290×2796, 13-inch iPad 2048×2732, JPG or PNG. Google Play
//! (support.google.com/googleplay/android-developer/answer/9866151): JPG or 24-bit PNG without
//! see-through, 16:9 or 9:16, up to 8 MB. Steam (partner.steamgames.com/doc/store/assets/standard):
//! 1920×1080 screenshots.

use super::{DesignTemplate, PictureFormat, at, backdrop, blank, mb, pin, size, text};
use crate::picture::{PinScale, PinSide};

const APPLE: &str =
    "https://developer.apple.com/help/app-store-connect/reference/screenshot-specifications";
const PLAY: &str = "https://support.google.com/googleplay/android-developer/answer/9866151";
const STEAM: &str = "https://partner.steamgames.com/doc/store/assets/standard";

pub fn format() -> PictureFormat {
    let main = [1290, 2796];
    PictureFormat {
        id: "store-screenshots".into(),
        name: "Store screenshots".into(),
        summary: "Game screens with a caption, at each store's size".into(),
        sizes: vec![
            size("iphone", "iPhone 6.9″", main, "App Store", Some(APPLE)),
            size("ipad", "iPad 13″", [2048, 2732], "App Store", Some(APPLE)),
            size(
                "play-phone",
                "Phone",
                [1080, 1920],
                "Google Play",
                Some(PLAY),
            )
            .max(mb(8))
            .opaque(),
            size("steam", "Screenshot", [1920, 1080], "Steam", Some(STEAM)),
        ],
        templates: vec![
            DesignTemplate {
                id: "caption-top".into(),
                name: "Caption on top".into(),
                background: Some("#0c111c".into()),
                layers: vec![
                    backdrop(main, "#5b4bdb", "#1a1240"),
                    text(
                        "caption",
                        "Caption",
                        "Explore a world of your own",
                        110.0,
                        true,
                        at(main, 0.5, 0.1, 0.86, 0.12),
                        pin(PinSide::Center, PinSide::Start, PinScale::Fit),
                    ),
                ],
            },
            blank(main),
        ],
    }
}
