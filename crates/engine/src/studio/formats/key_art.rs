//! Key art: the game's main picture at every store capsule and wallpaper size. Steam's store
//! graphics (partner.steamgames.com/doc/store/assets/standard): header 920×430, small 462×174,
//! main 1232×706, vertical 748×896; library (…/assets/libraryassets): capsule 600×900, hero
//! 3840×1240. Google Play's feature graphic
//! (support.google.com/googleplay/android-developer/answer/9866151): 1024×500, JPG or 24-bit PNG
//! without see-through, up to 15 MB. The wallpapers are Mosim's own choice (common screen sizes).

use super::{DesignTemplate, PictureFormat, at, backdrop, blank, mb, pin, size, text};
use crate::picture::{PinScale, PinSide};

const STEAM: &str = "https://partner.steamgames.com/doc/store/assets/standard";
const LIBRARY: &str = "https://partner.steamgames.com/doc/store/assets/libraryassets";
const PLAY: &str = "https://support.google.com/googleplay/android-developer/answer/9866151";

pub fn format() -> PictureFormat {
    let main = [1232, 706];
    PictureFormat {
        id: "key-art".into(),
        name: "Key art".into(),
        summary: "Store capsules, feature graphics and wallpapers".into(),
        sizes: vec![
            size("main-capsule", "Main capsule", main, "Steam", Some(STEAM)),
            size("header", "Header capsule", [920, 430], "Steam", Some(STEAM)),
            size(
                "small-capsule",
                "Small capsule",
                [462, 174],
                "Steam",
                Some(STEAM),
            ),
            size(
                "vertical-capsule",
                "Vertical capsule",
                [748, 896],
                "Steam",
                Some(STEAM),
            ),
            size(
                "library-capsule",
                "Library capsule",
                [600, 900],
                "Steam",
                Some(LIBRARY),
            ),
            size(
                "library-hero",
                "Library hero",
                [3840, 1240],
                "Steam",
                Some(LIBRARY),
            ),
            size(
                "feature",
                "Feature graphic",
                [1024, 500],
                "Google Play",
                Some(PLAY),
            )
            .max(mb(15))
            .opaque(),
            size("wallpaper", "Wallpaper", [3840, 2160], "Wallpapers", None),
            size(
                "phone-wallpaper",
                "Phone wallpaper",
                [1080, 1920],
                "Wallpapers",
                None,
            ),
        ],
        templates: vec![
            DesignTemplate {
                id: "title".into(),
                name: "Title over art".into(),
                background: Some("#0c111c".into()),
                layers: vec![
                    backdrop(main, "#1f6f78", "#0b1d2a"),
                    text(
                        "title",
                        "Title",
                        "GAME TITLE",
                        120.0,
                        true,
                        at(main, 0.5, 0.78, 0.8, 0.22),
                        pin(PinSide::Center, PinSide::End, PinScale::Fit),
                    ),
                ],
            },
            blank(main),
        ],
    }
}
