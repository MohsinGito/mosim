//! Formats (plan `studio-content`, Phases 3 and 5): every kind of thing Studio makes and the editor
//! it opens in. Each format is a plugin: one file plus one line in [`all`].
//!
//! - Picture formats list the sizes they need (where each rule comes from in `source`; sizes that
//!   are Mosim's own choice have none and say so) and the layouts a new design starts from.
//! - Video formats list the shapes they're cut in and the export destinations
//!   (`studio::destinations`) they go to.
//! - The playable ad lists the ad networks (`studio::playable::networks`) it's packed for.

use serde::{Deserialize, Serialize};
use serde_json::json;
use ts_rs::TS;

use crate::picture::{Blend, LayerSource, LayerTransform, PicLayer, Pin, PinScale, PinSide};

mod event_art;
mod icon;
mod image_ad;
mod key_art;
mod playable_ad;
mod social_clip;
mod social_post;
mod sound;
mod store_screenshots;
mod store_video;
mod trailer;
mod video_ad;

/// Every format, in the order Studio's Make cards show them.
#[must_use]
pub fn all() -> Vec<StudioFormat> {
    vec![
        video_ad::format(),
        image_ad::format().into(),
        playable_ad::format(),
        store_screenshots::format().into(),
        store_video::format(),
        trailer::format(),
        social_clip::format(),
        social_post::format().into(),
        key_art::format().into(),
        icon::format().into(),
        event_art::format().into(),
        sound::format(),
    ]
}

/// One format by id.
#[must_use]
pub fn get(id: &str) -> Option<StudioFormat> {
    all().into_iter().find(|f| f.id == id)
}

/// Every picture format (the designs' formats), in Studio's order.
#[must_use]
pub fn pictures() -> Vec<PictureFormat> {
    all().into_iter().filter_map(|f| f.picture).collect()
}

/// One picture format by id.
#[must_use]
pub fn picture(id: &str) -> Option<PictureFormat> {
    get(id).and_then(|f| f.picture)
}

/// The editor a format opens in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FormatEditor {
    Picture,
    Video,
    Playable,
    Sound,
}

/// One thing Studio makes (a Make card).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StudioFormat {
    pub id: String,
    pub name: String,
    /// One line under the name.
    pub summary: String,
    pub editor: FormatEditor,
    /// Pictures: the sizes and starting layouts.
    pub picture: Option<PictureFormat>,
    /// Videos: the shapes it's cut in (`9:16`…), the first the one a new edit starts in.
    pub shapes: Vec<String>,
    /// Videos: the export destinations (ids) it goes to, picked together when exporting.
    pub destinations: Vec<String>,
    /// Playables: the ad networks (ids) it's packed for.
    pub networks: Vec<String>,
    /// Where its rules come from, when it has its own (picture sizes and destinations carry
    /// theirs).
    pub source: Option<String>,
}

impl From<PictureFormat> for StudioFormat {
    fn from(p: PictureFormat) -> Self {
        Self {
            id: p.id.clone(),
            name: p.name.clone(),
            summary: p.summary.clone(),
            editor: FormatEditor::Picture,
            picture: Some(p),
            shapes: Vec::new(),
            destinations: Vec::new(),
            networks: Vec::new(),
            source: None,
        }
    }
}

/// A video format: cut in `shapes` (the first is where a new edit starts), exported to
/// `destinations`.
pub(crate) fn video(
    id: &str,
    name: &str,
    summary: &str,
    shapes: &[&str],
    destinations: &[&str],
) -> StudioFormat {
    StudioFormat {
        id: id.into(),
        name: name.into(),
        summary: summary.into(),
        editor: FormatEditor::Video,
        picture: None,
        shapes: shapes.iter().map(|s| (*s).to_owned()).collect(),
        destinations: destinations.iter().map(|s| (*s).to_owned()).collect(),
        networks: Vec::new(),
        source: None,
    }
}

/// A new edit's size for a shape (`9:16` → 1080×1920). Mosim's own choice: 1080 on the short
/// side, the size every destination here takes.
#[must_use]
pub fn shape_size(shape: &str) -> Option<(u32, u32)> {
    match shape {
        "16:9" => Some((1920, 1080)),
        "9:16" => Some((1080, 1920)),
        "1:1" => Some((1080, 1080)),
        "4:5" => Some((1080, 1350)),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PictureFormat {
    pub id: String,
    pub name: String,
    /// One line under the name.
    pub summary: String,
    /// The sizes it needs; the first is the design's main canvas.
    pub sizes: Vec<FormatSize>,
    /// Layouts a new design can start from (made for the first size).
    pub templates: Vec<DesignTemplate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FormatSize {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    /// Where it goes (`Meta`, `Google Ads`, `App Store`…).
    pub group: String,
    /// File types it takes (`png`, `jpg`, `webp`, `gif`).
    pub types: Vec<String>,
    /// The largest file it takes.
    #[ts(type = "number | null")]
    pub max_bytes: Option<u64>,
    /// It can't be see-through (exports get the design's background, else white).
    pub opaque: bool,
    /// Where the rule comes from; none = Mosim's own choice.
    pub source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DesignTemplate {
    pub id: String,
    pub name: String,
    /// `#rrggbb` under everything.
    pub background: Option<String>,
    pub layers: Vec<PicLayer>,
}

/// A size with the usual file types and no file limit.
pub(crate) fn size(
    id: &str,
    name: &str,
    [width, height]: [u32; 2],
    group: &str,
    source: Option<&str>,
) -> FormatSize {
    FormatSize {
        id: id.into(),
        name: name.into(),
        width,
        height,
        group: group.into(),
        types: vec!["png".into(), "jpg".into()],
        max_bytes: None,
        opaque: false,
        source: source.map(Into::into),
    }
}

impl FormatSize {
    pub(crate) fn max(mut self, bytes: u64) -> Self {
        self.max_bytes = Some(bytes);
        self
    }
    pub(crate) fn types(mut self, types: &[&str]) -> Self {
        self.types = types.iter().map(|t| (*t).to_owned()).collect();
        self
    }
    pub(crate) fn opaque(mut self) -> Self {
        self.opaque = true;
        self
    }
}

const MB: u64 = 1024 * 1024;
pub(crate) const KB: u64 = 1024;

pub(crate) const fn mb(n: u64) -> u64 {
    n * MB
}

/// A layer box: centre and size in the template's pixels.
#[derive(Clone, Copy)]
pub(crate) struct At {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// A box as shares of a `w` × `h` canvas (centre x, centre y, width, height).
pub(crate) fn at([w, h]: [u32; 2], cx: f64, cy: f64, bw: f64, bh: f64) -> At {
    let (w, h) = (f64::from(w), f64::from(h));
    At {
        x: cx * w,
        y: cy * h,
        w: (bw * w).round().max(1.0),
        h: (bh * h).round().max(1.0),
    }
}

pub(crate) fn pin(x: PinSide, y: PinSide, scale: PinScale) -> Pin {
    Pin { x, y, scale }
}

fn layer(id: &str, name: &str, source: LayerSource, a: At, pin: Pin) -> PicLayer {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let side = |v: f64| v.round().clamp(1.0, 16_384.0) as u32;
    PicLayer {
        id: id.into(),
        name: name.into(),
        source,
        width: side(a.w),
        height: side(a.h),
        transform: LayerTransform {
            x: a.x,
            y: a.y,
            ..LayerTransform::default()
        },
        hidden: false,
        locked: false,
        opacity: 1.0,
        blend: Blend::Normal,
        mask: None,
        filters: Vec::new(),
        pin: Some(pin),
        variants: Vec::new(),
    }
}

/// A text layer in the app's font, white with a soft shadow.
pub(crate) fn text(
    id: &str,
    name: &str,
    words: &str,
    size: f64,
    bold: bool,
    a: At,
    p: Pin,
) -> PicLayer {
    let source = serde_json::from_value(json!({
        "kind": "text",
        "text": words,
        "font": "Inter Variable",
        "size": size,
        "weight": if bold { 800 } else { 500 },
        "color": "#ffffff",
        "shadow": { "color": "#000000", "x": 0, "y": size * 0.06, "blur": size * 0.18 },
    }))
    .expect("a text layer");
    layer(id, name, source, a, p)
}

/// A filled shape (`rect`, `ellipse`…), with an optional fade and rounded corners.
pub(crate) fn shape(
    id: &str,
    name: &str,
    kind: &str,
    fill: &str,
    fade: Option<&str>,
    radius: f64,
    a: At,
    p: Pin,
) -> PicLayer {
    let mut v = json!({ "kind": "shape", "shape": kind, "fill": fill, "radius": radius });
    if let Some(f) = fade {
        v["gradient"] = json!(f);
    }
    let source = serde_json::from_value(v).expect("a shape layer");
    layer(id, name, source, a, p)
}

/// A background covering the canvas: a fade between two colours.
pub(crate) fn backdrop(s: [u32; 2], from: &str, to: &str) -> PicLayer {
    shape(
        "background",
        "Background",
        "rect",
        from,
        Some(to),
        0.0,
        at(s, 0.5, 0.5, 1.0, 1.0),
        pin(PinSide::Center, PinSide::Center, PinScale::Fill),
    )
}

/// A blank design: the background only.
pub(crate) fn blank(s: [u32; 2]) -> DesignTemplate {
    DesignTemplate {
        id: "blank".into(),
        name: "Blank".into(),
        background: Some("#101826".into()),
        layers: vec![backdrop(s, "#1b2a4a", "#0c111c")],
    }
}

/// A call-to-action button: a rounded box and its words.
pub(crate) fn button(canvas: [u32; 2], cy: f64, words: &str) -> [PicLayer; 2] {
    let short = f64::from(canvas[0].min(canvas[1]));
    let centre = at(canvas, 0.5, cy, 0.0, 0.0);
    let tall = (short * 0.11).round();
    let place = At {
        w: (short * 0.46).round(),
        h: tall,
        ..centre
    };
    let keep = pin(PinSide::Center, PinSide::End, PinScale::Fit);
    [
        shape(
            "button",
            "Button",
            "rect",
            "#ffcc33",
            Some("#ff9d1a"),
            tall / 2.0,
            place,
            keep,
        ),
        {
            let mut t = text(
                "button-text",
                "Button text",
                words,
                tall * 0.42,
                true,
                place,
                keep,
            );
            if let LayerSource::Text { color, shadow, .. } = &mut t.source {
                "#1a1206".clone_into(color);
                *shadow = None;
            }
            t
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::picture::{PIC_VERSION, PicDoc};

    #[test]
    fn every_format_opens_somewhere_and_names_real_rules() {
        let mut ids = std::collections::HashSet::new();
        for f in all() {
            assert!(ids.insert(f.id.clone()), "two formats are {}", f.id);
            match f.editor {
                FormatEditor::Picture => assert!(f.picture.is_some(), "{}", f.id),
                FormatEditor::Video => {
                    assert!(!f.shapes.is_empty(), "{} has no shapes", f.id);
                    for s in &f.shapes {
                        assert!(shape_size(s).is_some(), "{}: shape {s}", f.id);
                    }
                    for d in &f.destinations {
                        assert!(
                            crate::studio::destinations::get(d).is_some(),
                            "{}: no destination {d}",
                            f.id
                        );
                    }
                }
                FormatEditor::Playable => {
                    assert!(!f.networks.is_empty(), "{} has no networks", f.id);
                    for n in &f.networks {
                        assert!(
                            crate::studio::playable::networks::get(n).is_some(),
                            "{}: no network {n}",
                            f.id
                        );
                    }
                }
                FormatEditor::Sound => {}
            }
        }
        assert_eq!(ids.len(), 12);
    }

    #[test]
    fn every_picture_format_is_whole_and_its_templates_are_valid_documents() {
        let mut ids = std::collections::HashSet::new();
        for f in pictures() {
            assert!(ids.insert(f.id.clone()), "two formats are {}", f.id);
            assert!(!f.sizes.is_empty(), "{} has no sizes", f.id);
            let mut sizes = std::collections::HashSet::new();
            for s in &f.sizes {
                assert!(sizes.insert(&s.id), "{}: two sizes are {}", f.id, s.id);
                assert_ne!(s.types.len(), 0);
            }
            assert!(!f.templates.is_empty(), "{} has no templates", f.id);
            let main = &f.sizes[0];
            for t in &f.templates {
                let doc = PicDoc {
                    version: PIC_VERSION,
                    width: main.width,
                    height: main.height,
                    background: t.background.clone(),
                    smooth: true,
                    layers: t.layers.clone(),
                    unsaved: false,
                    format: Some(f.id.clone()),
                    boards: Vec::new(),
                    langs: Vec::new(),
                };
                crate::picture::validate(&doc)
                    .unwrap_or_else(|e| panic!("{} / {}: {e}", f.id, t.id));
            }
        }
    }
}
