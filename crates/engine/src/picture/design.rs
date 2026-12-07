//! Design mode (plan `studio-content`, Phase 3): words, shapes and the game's own renders as
//! layers, more sizes of one design (artboards) laid out from the main canvas, versions of a
//! layer, and the languages its words come in. The editor draws all of it; this side keeps the
//! document's shape right.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::{LayerSource, MAX_SIDE, PicDoc, PicLayer, bad, check_id, is_color};
use crate::error::{Error, Result};

/// Sizes in one design.
pub const MAX_BOARDS: usize = 64;
/// Versions of one layer (with the layer itself).
pub const MAX_VARIANTS: usize = 32;
/// Languages in one design.
pub const MAX_LANGS: usize = 32;
/// Letters in one text layer (every language).
const MAX_TEXT: usize = 5_000;

pub(super) fn regular() -> u32 {
    400
}
pub(super) fn line() -> f64 {
    1.2
}
pub(super) fn five() -> u32 {
    5
}
pub(super) fn half() -> f64 {
    0.5
}

/// How words line up in their box.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TextAlign {
    Left,
    #[default]
    Center,
    Right,
}

/// A line drawn round the letters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TextStroke {
    pub color: String,
    /// Pixels.
    pub width: f64,
}

/// A shadow under the letters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TextShadow {
    pub color: String,
    /// Offset in pixels.
    pub x: f64,
    pub y: f64,
    /// Softness in pixels.
    pub blur: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ShapeKind {
    Rect,
    Ellipse,
    Polygon,
    Star,
    Line,
    Arrow,
}

/// Which edge a layer keeps its distance to on another size.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PinSide {
    Start,
    Center,
    End,
}

/// How a layer's size follows another size of the design.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PinScale {
    /// With the design, so it fits (the smaller of the two size changes).
    Fit,
    /// Covering the new size (a background).
    Fill,
    /// Stays its own size in pixels.
    Keep,
}

/// How a layer is laid out on the design's other sizes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Pin {
    pub x: PinSide,
    pub y: PinSide,
    pub scale: PinScale,
}

/// Another version of a layer: the values it changes (a part of the layer, as JSON:
/// `{"source": {"text": "Reach the clouds"}}`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LayerVariant {
    pub id: String,
    pub name: String,
    #[ts(type = "Record<string, unknown>")]
    pub patch: Value,
}

/// One more size of a design (an artboard).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Artboard {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    /// Layers changed on this size only (by layer id, a part of the layer as JSON), over the
    /// layout made from the main canvas.
    #[serde(default)]
    #[ts(type = "Record<string, Record<string, unknown>>")]
    pub patches: BTreeMap<String, Value>,
}

pub(super) fn board_index(doc: &PicDoc, id: &str) -> Result<usize> {
    doc.boards
        .iter()
        .position(|b| b.id == id)
        .ok_or_else(|| Error::NotFound(format!("size {id}")))
}

/// Lays `patch` over `base` (JSON merge patch: objects merge, anything else replaces, `null`
/// takes a value out).
pub fn merge_patch(base: &mut Value, patch: &Value) {
    let Value::Object(p) = patch else {
        *base = patch.clone();
        return;
    };
    if !base.is_object() {
        *base = Value::Object(serde_json::Map::new());
    }
    let Value::Object(b) = base else { return };
    for (k, v) in p {
        if v.is_null() {
            b.remove(k);
        } else {
            merge_patch(b.entry(k.clone()).or_insert(Value::Null), v);
        }
    }
}

/// The layer with a patch on it, checked.
fn patched(l: &PicLayer, patch: &Value, what: &str) -> Result<PicLayer> {
    let Value::Object(p) = patch else {
        return Err(bad(format!("layer {}: {what} must be an object", l.id)));
    };
    for k in ["id", "variants"] {
        if p.contains_key(k) {
            return Err(bad(format!("layer {}: {what} can't change {k}", l.id)));
        }
    }
    let mut v = serde_json::to_value(l).map_err(|e| bad(e.to_string()))?;
    merge_patch(&mut v, patch);
    serde_json::from_value(v).map_err(|e| bad(format!("layer {}: {what}: {e}", l.id)))
}

fn is_lang(code: &str) -> bool {
    let mut parts = code.split('-');
    let head = parts.next().unwrap_or_default();
    (2..=3).contains(&head.len())
        && head.chars().all(|c| c.is_ascii_lowercase())
        && parts.all(|p| (2..=8).contains(&p.len()) && p.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn color(c: &str, l: &PicLayer, what: &str) -> Result<()> {
    if is_color(c) {
        Ok(())
    } else {
        Err(bad(format!("layer {}: {what} must be #rrggbb", l.id)))
    }
}

fn range(v: f64, lo: f64, hi: f64, l: &PicLayer, what: &str) -> Result<()> {
    if v.is_finite() && (lo..=hi).contains(&v) {
        Ok(())
    } else {
        Err(bad(format!("layer {}: {what} is {lo} to {hi}", l.id)))
    }
}

/// A shot name as the UI gallery keeps them (`actor~hero@cut.iphone-15`).
fn is_shot(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && !s.contains("..")
        && !s.starts_with('.')
        && s.contains('@')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '~' | '@' | '.'))
}

/// Checks a text, shape or game layer's own values.
pub(super) fn check_source(l: &PicLayer) -> Result<()> {
    match &l.source {
        LayerSource::Text {
            text,
            texts,
            font,
            size,
            weight,
            color: c,
            gradient,
            line_height,
            spacing,
            outline,
            shadow,
            curve,
            ..
        } => {
            let letters = text.len() + texts.values().map(String::len).sum::<usize>();
            if letters > MAX_TEXT {
                return Err(bad(format!(
                    "layer {}: at most {MAX_TEXT} letters of words",
                    l.id
                )));
            }
            if let Some(k) = texts.keys().find(|k| !is_lang(k)) {
                return Err(bad(format!("layer {}: {k:?} isn't a language", l.id)));
            }
            if font.trim().is_empty() || font.len() > 200 || font.contains("..") {
                return Err(bad(format!("layer {}: pick a font", l.id)));
            }
            range(*size, 1.0, 4000.0, l, "the letter size")?;
            range(f64::from(*weight), 100.0, 900.0, l, "the weight")?;
            color(c, l, "the color")?;
            if let Some(g) = gradient {
                color(g, l, "the fade color")?;
            }
            range(*line_height, 0.5, 4.0, l, "the line height")?;
            range(*spacing, -100.0, 1000.0, l, "the letter spacing")?;
            range(*curve, -100.0, 100.0, l, "the bend")?;
            if let Some(o) = outline {
                color(&o.color, l, "the outline")?;
                range(o.width, 0.0, 500.0, l, "the outline width")?;
            }
            if let Some(s) = shadow {
                color(&s.color, l, "the shadow")?;
                range(s.x, -2000.0, 2000.0, l, "the shadow's place")?;
                range(s.y, -2000.0, 2000.0, l, "the shadow's place")?;
                range(s.blur, 0.0, 500.0, l, "the shadow's softness")?;
            }
        }
        LayerSource::Shape {
            fill,
            gradient,
            stroke,
            stroke_width,
            radius,
            sides,
            inner,
            ..
        } => {
            for (c, what) in [
                (fill, "the fill"),
                (gradient, "the fade"),
                (stroke, "the line"),
            ] {
                if let Some(c) = c {
                    color(c, l, what)?;
                }
            }
            range(*stroke_width, 0.0, 1000.0, l, "the line width")?;
            range(*radius, 0.0, f64::from(MAX_SIDE), l, "the corner")?;
            range(f64::from(*sides), 3.0, 64.0, l, "the corners")?;
            range(*inner, 0.05, 1.0, l, "the inner points")?;
        }
        LayerSource::Game { shot } => {
            if !is_shot(shot) {
                return Err(bad(format!("layer {}: {shot:?} isn't a game render", l.id)));
            }
        }
        LayerSource::Picture { .. } | LayerSource::Paint { .. } | LayerSource::Adjust => {}
    }
    Ok(())
}

/// Checks the design's sizes, versions and languages (the layers are checked already).
pub(super) fn validate(doc: &PicDoc) -> Result<()> {
    if let Some(f) = &doc.format {
        check_id(f, "format")?;
    }
    if doc.langs.len() > MAX_LANGS {
        return Err(bad(format!("at most {MAX_LANGS} languages")));
    }
    let mut langs = HashSet::new();
    for code in &doc.langs {
        if !is_lang(code) {
            return Err(bad(format!("{code:?} isn't a language (en, es, pt-BR…)")));
        }
        if !langs.insert(code) {
            return Err(bad(format!("{code} is there twice")));
        }
    }
    let ids: HashSet<&str> = doc.layers.iter().map(|l| l.id.as_str()).collect();
    for l in &doc.layers {
        if l.variants.len() + 1 > MAX_VARIANTS {
            return Err(bad(format!(
                "layer {}: at most {MAX_VARIANTS} versions",
                l.id
            )));
        }
        let mut seen = HashSet::new();
        for v in &l.variants {
            check_id(&v.id, "version")?;
            if !seen.insert(&v.id) {
                return Err(bad(format!("layer {}: two versions are {}", l.id, v.id)));
            }
            let p = patched(l, &v.patch, &format!("version {}", v.name))?;
            check_one(&p)?;
        }
    }
    if doc.boards.len() > MAX_BOARDS {
        return Err(bad(format!("at most {MAX_BOARDS} sizes")));
    }
    let mut seen = HashSet::new();
    for b in &doc.boards {
        check_id(&b.id, "size")?;
        if !seen.insert(&b.id) {
            return Err(bad(format!("two sizes are {}", b.id)));
        }
        if b.name.trim().is_empty() || b.name.len() > 80 {
            return Err(bad(format!("size {}: name it", b.id)));
        }
        for v in [b.width, b.height] {
            if !(1..=MAX_SIDE).contains(&v) {
                return Err(bad(format!(
                    "size {}: sides are 1 to {MAX_SIDE} pixels",
                    b.name
                )));
            }
        }
        for (layer, patch) in &b.patches {
            if !ids.contains(layer.as_str()) {
                return Err(bad(format!("size {}: no layer {layer}", b.name)));
            }
            let l = doc
                .layers
                .iter()
                .find(|l| &l.id == layer)
                .ok_or_else(|| bad(format!("size {}: no layer {layer}", b.name)))?;
            let p = patched(l, patch, &format!("size {}", b.name))?;
            check_one(&p)?;
        }
    }
    Ok(())
}

/// Checks one layer as a whole document would (a patched copy).
fn check_one(l: &PicLayer) -> Result<()> {
    let doc = PicDoc {
        version: super::PIC_VERSION,
        width: 1,
        height: 1,
        background: None,
        smooth: true,
        layers: vec![PicLayer {
            variants: Vec::new(),
            ..l.clone()
        }],
        unsaved: false,
        format: None,
        boards: Vec::new(),
        langs: Vec::new(),
    };
    super::validate(&doc)
}
