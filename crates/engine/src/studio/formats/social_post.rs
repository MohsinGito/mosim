//! Social post: a picture with words for feeds and stories. Instagram
//! (help.instagram.com/1631821640426723): 1080 pixels wide, from 1.91:1 wide to 4:5 tall.
//! Stories and reels are 1080×1920 (9:16). Link cards: 1200×630, the size Meta's sharing guide
//! asks for (developers.facebook.com/docs/sharing/webmasters/images).

use super::{DesignTemplate, PictureFormat, at, backdrop, blank, pin, size, text};
use crate::picture::{PinScale, PinSide};

const INSTAGRAM: &str = "https://help.instagram.com/1631821640426723";
const LINK: &str = "https://developers.facebook.com/docs/sharing/webmasters/images";

pub fn format() -> PictureFormat {
    let main = [1080, 1080];
    PictureFormat {
        id: "social-post".into(),
        name: "Social post".into(),
        summary: "Feed and story pictures with words".into(),
        sizes: vec![
            size("square", "Square post", main, "Instagram", Some(INSTAGRAM)),
            size(
                "tall",
                "Tall post",
                [1080, 1350],
                "Instagram",
                Some(INSTAGRAM),
            ),
            size(
                "wide",
                "Wide post",
                [1080, 566],
                "Instagram",
                Some(INSTAGRAM),
            ),
            size("story", "Story", [1080, 1920], "Instagram", Some(INSTAGRAM)),
            size(
                "link",
                "Link card",
                [1200, 630],
                "Link previews",
                Some(LINK),
            ),
        ],
        templates: vec![
            DesignTemplate {
                id: "announce".into(),
                name: "Announcement".into(),
                background: Some("#101826".into()),
                layers: vec![
                    backdrop(main, "#ff7a59", "#7a1f5c"),
                    text(
                        "title",
                        "Title",
                        "Out now",
                        150.0,
                        true,
                        at(main, 0.5, 0.42, 0.86, 0.2),
                        pin(PinSide::Center, PinSide::Center, PinScale::Fit),
                    ),
                    text(
                        "line",
                        "Line",
                        "Play free on phone and PC",
                        54.0,
                        false,
                        at(main, 0.5, 0.58, 0.8, 0.1),
                        pin(PinSide::Center, PinSide::Center, PinScale::Fit),
                    ),
                ],
            },
            blank(main),
        ],
    }
}
