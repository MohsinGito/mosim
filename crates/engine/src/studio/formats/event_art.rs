//! Event art: pictures for a live event, in the game and on the stores. App Store in-app events
//! (developer.apple.com/help/app-store-connect/reference/in-app-event-metadata): event card
//! 1920×1080 (16:9) and event details 1080×1920 (9:16), JPG or PNG. Google Play promotional
//! content (support.google.com/googleplay/android-developer/answer/11222009): 1920×1080 (16:9).
//! The in-game banner is Mosim's own choice; change it to what the game shows.

use super::{DesignTemplate, PictureFormat, at, backdrop, blank, button, pin, size, text};
use crate::picture::{PinScale, PinSide};

const APPLE: &str =
    "https://developer.apple.com/help/app-store-connect/reference/in-app-event-metadata";
const PLAY: &str = "https://support.google.com/googleplay/android-developer/answer/11222009";

pub fn format() -> PictureFormat {
    let main = [1920, 1080];
    PictureFormat {
        id: "event-art".into(),
        name: "Event art".into(),
        summary: "In-game banners and store event pictures".into(),
        sizes: vec![
            size("card", "Event card", main, "App Store", Some(APPLE)),
            size(
                "details",
                "Event details",
                [1080, 1920],
                "App Store",
                Some(APPLE),
            ),
            size(
                "play",
                "Promotional content",
                [1920, 1080],
                "Google Play",
                Some(PLAY),
            ),
            size("banner", "In-game banner", [1200, 400], "In game", None),
        ],
        templates: vec![
            DesignTemplate {
                id: "event".into(),
                name: "Event title and button".into(),
                background: Some("#101826".into()),
                layers: {
                    let mut l = vec![
                        backdrop(main, "#ff5f6d", "#5b1a6e"),
                        text(
                            "title",
                            "Title",
                            "Winter Festival",
                            150.0,
                            true,
                            at(main, 0.5, 0.36, 0.8, 0.22),
                            pin(PinSide::Center, PinSide::Center, PinScale::Fit),
                        ),
                        text(
                            "dates",
                            "Dates",
                            "Dec 18 – Jan 2",
                            64.0,
                            false,
                            at(main, 0.5, 0.54, 0.6, 0.1),
                            pin(PinSide::Center, PinSide::Center, PinScale::Fit),
                        ),
                    ];
                    l.extend(button(main, 0.78, "JOIN NOW"));
                    l
                },
            },
            blank(main),
        ],
    }
}
