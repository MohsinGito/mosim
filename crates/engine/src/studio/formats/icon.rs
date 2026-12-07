//! Icon & logo: the game's icon at every store and web size, and its logo. App Store
//! (developer.apple.com/design/human-interface-guidelines/app-icons): 1024×1024, no
//! see-through. Google Play (developer.android.com/distribute/google-play/resources/icon-design-specifications):
//! 512×512 32-bit PNG up to 1024 KB. Web app icons 192×192 and 512×512
//! (web.dev/articles/add-manifest), Apple touch icon 180×180 (Safari web content guide). Steam
//! (partner.steamgames.com/doc/store/assets/libraryassets): library logo 1280×720, see-through
//! PNG. The favicon size is Mosim's own choice (a common one).

use serde_json::json;

use super::{DesignTemplate, KB, PictureFormat, at, blank, pin, shape, size, text};
use crate::picture::{PinScale, PinSide};

const APPLE: &str = "https://developer.apple.com/design/human-interface-guidelines/app-icons";
const PLAY: &str =
    "https://developer.android.com/distribute/google-play/resources/icon-design-specifications";
const WEB: &str = "https://web.dev/articles/add-manifest";
const SAFARI: &str = "https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html";
const STEAM: &str = "https://partner.steamgames.com/doc/store/assets/libraryassets";

pub fn format() -> PictureFormat {
    let main = [1024, 1024];
    let png = |s: super::FormatSize| s.types(&["png"]);
    PictureFormat {
        id: "icon".into(),
        name: "Icon & logo".into(),
        summary: "Every store and web icon size, and the game's logo".into(),
        sizes: vec![
            png(size(
                "app-store",
                "App Store icon",
                main,
                "App Store",
                Some(APPLE),
            ))
            .opaque(),
            png(size(
                "play",
                "Google Play icon",
                [512, 512],
                "Google Play",
                Some(PLAY),
            ))
            .max(1024 * KB),
            png(size("web-512", "Web app 512", [512, 512], "Web", Some(WEB))),
            png(size("web-192", "Web app 192", [192, 192], "Web", Some(WEB))),
            png(size(
                "touch",
                "Apple touch icon",
                [180, 180],
                "Web",
                Some(SAFARI),
            )),
            png(size("favicon", "Favicon", [32, 32], "Web", None)),
            png(size(
                "steam-logo",
                "Library logo",
                [1280, 720],
                "Steam",
                Some(STEAM),
            )),
        ],
        templates: vec![
            DesignTemplate {
                id: "letter".into(),
                name: "Letter on color".into(),
                background: None,
                layers: {
                    let bg = shape(
                        "background",
                        "Background",
                        "rect",
                        "#7c5cff",
                        Some("#3b1f9e"),
                        0.0,
                        at(main, 0.5, 0.5, 1.0, 1.0),
                        pin(PinSide::Center, PinSide::Center, PinScale::Fill),
                    );
                    let mut letter = text(
                        "letter",
                        "Letter",
                        "G",
                        620.0,
                        true,
                        at(main, 0.5, 0.5, 0.8, 0.8),
                        pin(PinSide::Center, PinSide::Center, PinScale::Fit),
                    );
                    if let crate::picture::LayerSource::Text { shadow, .. } = &mut letter.source {
                        *shadow = serde_json::from_value(
                            json!({ "color": "#1a0b4d", "x": 0, "y": 24, "blur": 40 }),
                        )
                        .ok();
                    }
                    vec![bg, letter]
                },
            },
            blank(main),
        ],
    }
}
