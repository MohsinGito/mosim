//! Pictures (plan `studio-content`, Phase 1): the layered, non-destructive document behind every
//! edited picture, the ops that change it, and undo.
//!
//! A picture's document is `<stem>.pic.json` beside the picture it makes (always inside
//! `.mosim/`), and its pixels (painted tiles, masks, kept originals) are files in `<stem>.pic/`,
//! named by their content, so undo only swaps names. The editor draws the document on the GPU and
//! sends the ops here; this side validates them, saves the file and keeps the history. Agents use
//! the same ops. The original pixels are never changed: a layer points at a picture, and saving
//! keeps a copy of it first.

pub mod ai;
mod design;
mod store;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};

pub use ai::{AiJob, AiJobStatus, AiMade, AiTool};
pub use design::{
    Artboard, LayerVariant, Pin, PinScale, PinSide, ShapeKind, TextAlign, TextShadow, TextStroke,
    merge_patch,
};
pub use store::{
    NewPage, PicState, add, apply_ops, create, delete_work, design_facts, export, forget, has_doc,
    open, put_blobs, revs, save, undo,
};

/// The document's format version.
pub const PIC_VERSION: u32 = 1;
/// Painted pixels and masks are kept in square tiles this many pixels wide.
pub const TILE: u32 = 256;
/// The largest canvas or layer side.
pub const MAX_SIDE: u32 = 16_384;
/// Layers in one picture.
pub const MAX_LAYERS: usize = 256;
/// Filters on one layer (what the compositor draws).
pub const MAX_FILTERS: usize = 6;

/// One picture: its canvas and its layers, bottom first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PicDoc {
    pub version: u32,
    pub width: u32,
    pub height: u32,
    /// `#rrggbb` under everything; none = see-through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub background: Option<String>,
    /// Smooth scaling; off keeps hard pixels (pixel art).
    #[serde(default = "yes")]
    pub smooth: bool,
    pub layers: Vec<PicLayer>,
    /// Changed since the picture file was last made from it.
    #[serde(default)]
    pub unsaved: bool,
    /// A design: the picture format it was made for (`image-ad`, `icon`…, see
    /// `studio::formats`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub format: Option<String>,
    /// More sizes of the same design (artboards). Each lays the layers out again from the main
    /// canvas (see [`Pin`]) and can change layers on it alone.
    #[serde(default)]
    pub boards: Vec<Artboard>,
    /// The languages the words come in, the first the main one (`en`, `es`…); none = one
    /// language.
    #[serde(default)]
    pub langs: Vec<String>,
}

fn yes() -> bool {
    true
}

fn one() -> f64 {
    1.0
}

/// One layer. Every kind has a size in its own pixels and sits on the canvas by its transform.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PicLayer {
    pub id: String,
    pub name: String,
    pub source: LayerSource,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub transform: LayerTransform,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default = "one")]
    pub opacity: f64,
    #[serde(default)]
    pub blend: Blend,
    /// What shows of the layer (white shows, clear hides), in the layer's pixels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mask: Option<LayerMask>,
    /// Live filters and adjustments, in order.
    #[serde(default)]
    pub filters: Vec<LayerFilter>,
    /// How it is laid out on the design's other sizes; none = from where it sits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pin: Option<Pin>,
    /// Other versions of this layer (another headline, another background): each changes some
    /// of its values. The layer as it is is the first version.
    #[serde(default)]
    pub variants: Vec<LayerVariant>,
}

/// What a layer draws.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum LayerSource {
    /// A picture file, never changed: `blob:<hash>` (a copy kept with the document) or a
    /// project-relative path.
    Picture {
        src: String,
        /// Clears the flat background colour touching the edges (how far a colour may be from
        /// it, 0..255).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        key: Option<f64>,
        /// Made by an AI tool: what made it and what it cost.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        ai: Option<AiMade>,
    },
    /// Painted pixels, in tiles (`"<col>,<row>"` → blob hash); no tile = clear.
    Paint {
        #[serde(default)]
        tiles: BTreeMap<String, String>,
    },
    /// Changes what's under it through its filters (its mask says where).
    Adjust,
    /// Words in a box (the layer's size), drawn with the game's fonts or the system's.
    #[serde(rename_all = "camelCase")]
    Text {
        text: String,
        /// The words in the design's other languages (`es` → …); a missing one shows `text`.
        #[serde(default)]
        texts: BTreeMap<String, String>,
        /// A font name, or a game font file (`assets/fonts/pixel.ttf`).
        font: String,
        /// Letter size in the layer's pixels.
        size: f64,
        #[serde(default = "design::regular")]
        weight: u32,
        #[serde(default)]
        italic: bool,
        /// `#rrggbb`.
        color: String,
        /// A second colour the words fade to, top to bottom.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        gradient: Option<String>,
        #[serde(default)]
        align: TextAlign,
        /// Line height, times the letter size.
        #[serde(default = "design::line")]
        line_height: f64,
        /// More room between letters, in pixels.
        #[serde(default)]
        spacing: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        outline: Option<TextStroke>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        shadow: Option<TextShadow>,
        /// Shrinks the letters until the words fit the box.
        #[serde(default = "yes")]
        fit: bool,
        /// Bends one line of words into an arc: -100 (down) to 100 (up), 0 straight.
        #[serde(default)]
        curve: f64,
    },
    /// A shape filling the layer's box.
    #[serde(rename_all = "camelCase")]
    Shape {
        shape: ShapeKind,
        /// `#rrggbb`; none = not filled.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        fill: Option<String>,
        /// A second colour the fill fades to, top to bottom.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        gradient: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        stroke: Option<String>,
        #[serde(default)]
        stroke_width: f64,
        /// Rounded corners (rectangles), in pixels.
        #[serde(default)]
        radius: f64,
        /// Corners of a polygon, points of a star.
        #[serde(default = "design::five")]
        sides: u32,
        /// A star's inner points, as a share of its outer ones.
        #[serde(default = "design::half")]
        inner: f64,
    },
    /// The game's own render of an actor, scene or screen (`<id>@<state>.<device>`, as the UI
    /// gallery keeps them). It stays live: when the game changes and the render is made
    /// again, the layer shows the new one.
    Game { shot: String },
}

/// Where a layer sits: its centre on the canvas (pixels), its size and turn.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct LayerTransform {
    pub x: f64,
    pub y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    /// Degrees, clockwise.
    pub rotate: f64,
    pub flip_x: bool,
    pub flip_y: bool,
}

impl Default for LayerTransform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotate: 0.0,
            flip_x: false,
            flip_y: false,
        }
    }
}

/// How a layer mixes with what's under it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Blend {
    #[default]
    Normal,
    Multiply,
    Screen,
    Add,
}

/// A layer's mask, in tiles like painted pixels (their alpha is the mask).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LayerMask {
    #[serde(default)]
    pub tiles: BTreeMap<String, String>,
    /// Turned off for now (kept).
    #[serde(default)]
    pub off: bool,
}

/// One live filter or adjustment on a layer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LayerFilter {
    pub id: String,
    /// The filter (`levels`, `blur`, `hue-saturation`…), as the editor lists them.
    pub filter: String,
    #[serde(default)]
    pub params: BTreeMap<String, f64>,
    #[serde(default)]
    pub off: bool,
}

/// One change to a picture. Several sent together are one undo step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "op", rename_all = "camelCase")]
#[ts(export)]
#[allow(clippy::large_enum_variant)]
pub enum PicOp {
    /// Adds a layer at `index` (0 = bottom; default the top).
    AddLayer {
        layer: PicLayer,
        #[serde(default)]
        #[ts(optional)]
        index: Option<u32>,
    },
    RemoveLayer {
        layer: String,
    },
    /// Moves a layer to `index` (0 = bottom).
    MoveLayer {
        layer: String,
        index: u32,
    },
    /// Sets one value of a layer by dotted path (`opacity`, `transform.x`, `filters.0.params.radius`,
    /// `mask`).
    Set {
        layer: String,
        path: String,
        #[ts(type = "unknown")]
        value: Value,
    },
    /// Replaces painted tiles (or mask tiles); `null` clears a tile.
    SetTiles {
        layer: String,
        #[serde(default)]
        #[ts(optional)]
        mask: Option<bool>,
        tiles: BTreeMap<String, Option<String>>,
    },
    /// A new canvas size; every layer moves by `dx`, `dy` (crop, canvas size, trim, pad).
    Canvas {
        width: u32,
        height: u32,
        #[serde(default)]
        #[ts(optional)]
        dx: Option<f64>,
        #[serde(default)]
        #[ts(optional)]
        dy: Option<f64>,
    },
    /// Scales the whole picture to a new size.
    Resize {
        width: u32,
        height: u32,
    },
    /// Turns the whole picture a quarter (90, -90) or half (180) turn, clockwise.
    Turn {
        by: i32,
    },
    /// Mirrors the whole picture across (`x`) or upside down (`y`).
    Flip {
        axis: String,
    },
    /// Sets the background (`#rrggbb`, or `""` for see-through), `smooth`, the design's
    /// format (`""` for none) or its languages.
    Settings {
        #[serde(default)]
        #[ts(optional)]
        background: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        smooth: Option<bool>,
        #[serde(default)]
        #[ts(optional)]
        format: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        langs: Option<Vec<String>>,
    },
    /// Adds one more size of the design at `index` (default last).
    AddBoard {
        board: Artboard,
        #[serde(default)]
        #[ts(optional)]
        index: Option<u32>,
    },
    RemoveBoard {
        board: String,
    },
    /// Sets one value of a size by dotted path (`name`, `width`, `patches.<layer>`; a `null`
    /// patch puts the layer back to the size's own layout).
    SetBoard {
        board: String,
        path: String,
        #[ts(type = "unknown")]
        value: Value,
    },
}

pub(crate) fn bad(msg: impl Into<String>) -> Error {
    Error::Invalid(msg.into())
}

fn layer_index(doc: &PicDoc, id: &str) -> Result<usize> {
    doc.layers
        .iter()
        .position(|l| l.id == id)
        .ok_or_else(|| Error::NotFound(format!("layer {id}")))
}

impl PicDoc {
    /// A canvas with one picture layer filling it.
    #[must_use]
    pub fn of_picture(src: &str, name: &str, width: u32, height: u32) -> Self {
        Self {
            version: PIC_VERSION,
            width,
            height,
            background: None,
            smooth: true,
            layers: vec![PicLayer {
                id: "l1".to_owned(),
                name: name.to_owned(),
                source: LayerSource::Picture {
                    src: src.to_owned(),
                    key: None,
                    ai: None,
                },
                width,
                height,
                transform: LayerTransform {
                    x: f64::from(width) / 2.0,
                    y: f64::from(height) / 2.0,
                    ..LayerTransform::default()
                },
                hidden: false,
                locked: false,
                opacity: 1.0,
                blend: Blend::Normal,
                mask: None,
                filters: Vec::new(),
                pin: None,
                variants: Vec::new(),
            }],
            unsaved: false,
            format: None,
            boards: Vec::new(),
            langs: Vec::new(),
        }
    }

    /// Every blob the document uses (painted tiles, masks, kept pictures; also pictures a
    /// version or a size swaps in).
    #[must_use]
    pub fn blobs(&self) -> Vec<&str> {
        let mut out = Vec::new();
        for l in &self.layers {
            match &l.source {
                LayerSource::Picture { src, .. } => {
                    if let Some(h) = src.strip_prefix("blob:") {
                        out.push(h);
                    }
                }
                LayerSource::Paint { tiles } => out.extend(tiles.values().map(String::as_str)),
                LayerSource::Adjust
                | LayerSource::Text { .. }
                | LayerSource::Shape { .. }
                | LayerSource::Game { .. } => {}
            }
            if let Some(m) = &l.mask {
                out.extend(m.tiles.values().map(String::as_str));
            }
        }
        for src in self.patch_srcs() {
            if let Some(h) = src.strip_prefix("blob:") {
                out.push(h);
            }
        }
        out
    }

    /// Every patch (a layer's versions, a size's own changes), as JSON.
    fn patches(&self) -> impl Iterator<Item = &Value> {
        self.layers
            .iter()
            .flat_map(|l| l.variants.iter().map(|v| &v.patch))
            .chain(self.boards.iter().flat_map(|b| b.patches.values()))
    }

    /// Pictures the patches swap in (`source.src`).
    fn patch_srcs(&self) -> Vec<&str> {
        self.patches()
            .filter_map(|p| p.pointer("/source/src").and_then(Value::as_str))
            .collect()
    }
}

/// Sets `value` at a dotted path inside `target` (objects by key, arrays by index).
pub(crate) fn set_path(target: &mut Value, path: &str, value: Value) -> Result<()> {
    let mut at = target;
    let parts: Vec<&str> = path.split('.').collect();
    let Some((last, head)) = parts.split_last() else {
        return Err(bad("an empty path"));
    };
    for p in head {
        at = match at {
            Value::Object(m) => m
                .get_mut(*p)
                .ok_or_else(|| bad(format!("{path}: no {p}")))?,
            Value::Array(a) => {
                let i: usize = p
                    .parse()
                    .map_err(|_| bad(format!("{path}: {p} isn't a place")))?;
                a.get_mut(i).ok_or_else(|| bad(format!("{path}: no {p}")))?
            }
            _ => return Err(bad(format!("{path}: {p} has nothing inside"))),
        };
    }
    match at {
        Value::Object(m) => {
            m.insert((*last).to_owned(), value);
        }
        Value::Array(a) => {
            let i: usize = last
                .parse()
                .map_err(|_| bad(format!("{path}: {last} isn't a place")))?;
            *a.get_mut(i)
                .ok_or_else(|| bad(format!("{path}: no {last}")))? = value;
        }
        _ => return Err(bad(format!("{path}: nothing to set"))),
    }
    Ok(())
}

/// A quarter-turn count for a turn in degrees, when it is one.
fn quarter(rotate: f64) -> Option<i64> {
    let q = rotate / 90.0;
    #[allow(clippy::cast_possible_truncation)]
    ((q - q.round()).abs() < 1e-6).then(|| q.round() as i64)
}

/// Degrees in (-180, 180].
fn wrap(deg: f64) -> f64 {
    let d = deg.rem_euclid(360.0);
    if d > 180.0 { d - 360.0 } else { d }
}

/// Applies one op to `doc` (not validated; [`apply_all`] checks the result).
#[allow(clippy::too_many_lines, clippy::many_single_char_names)]
pub fn apply(doc: &mut PicDoc, op: &PicOp) -> Result<()> {
    match op {
        PicOp::AddLayer { layer, index } => {
            if doc.layers.iter().any(|l| l.id == layer.id) {
                return Err(bad(format!("layer {} is already there", layer.id)));
            }
            let at = index.map_or(doc.layers.len(), |i| {
                usize::try_from(i)
                    .unwrap_or(usize::MAX)
                    .min(doc.layers.len())
            });
            doc.layers.insert(at, layer.clone());
        }
        PicOp::RemoveLayer { layer } => {
            let i = layer_index(doc, layer)?;
            doc.layers.remove(i);
            for b in &mut doc.boards {
                b.patches.remove(layer);
            }
        }
        PicOp::MoveLayer { layer, index } => {
            let i = layer_index(doc, layer)?;
            let l = doc.layers.remove(i);
            let at = usize::try_from(*index)
                .unwrap_or(usize::MAX)
                .min(doc.layers.len());
            doc.layers.insert(at, l);
        }
        PicOp::Set { layer, path, value } => {
            if path == "id" || path.is_empty() {
                return Err(bad(format!("{path:?} can't be set")));
            }
            let i = layer_index(doc, layer)?;
            let mut v = serde_json::to_value(&doc.layers[i]).map_err(|e| bad(e.to_string()))?;
            set_path(&mut v, path, value.clone())?;
            doc.layers[i] = serde_json::from_value(v).map_err(|e| bad(format!("{path}: {e}")))?;
        }
        PicOp::SetTiles { layer, mask, tiles } => {
            let i = layer_index(doc, layer)?;
            let l = &mut doc.layers[i];
            let target = if mask.unwrap_or(false) {
                &mut l.mask.get_or_insert_with(LayerMask::default).tiles
            } else {
                match &mut l.source {
                    LayerSource::Paint { tiles } => tiles,
                    _ => return Err(bad(format!("layer {layer} isn't a painted layer"))),
                }
            };
            for (k, v) in tiles {
                match v {
                    Some(h) => target.insert(k.clone(), h.clone()),
                    None => target.remove(k),
                };
            }
        }
        PicOp::Canvas {
            width,
            height,
            dx,
            dy,
        } => {
            doc.width = *width;
            doc.height = *height;
            for l in &mut doc.layers {
                l.transform.x += dx.unwrap_or(0.0);
                l.transform.y += dy.unwrap_or(0.0);
            }
        }
        PicOp::Resize { width, height } => {
            if *width == 0 || *height == 0 {
                return Err(bad("a size can't be 0"));
            }
            let sx = f64::from(*width) / f64::from(doc.width);
            let sy = f64::from(*height) / f64::from(doc.height);
            for l in &mut doc.layers {
                let t = &mut l.transform;
                t.x *= sx;
                t.y *= sy;
                match quarter(t.rotate) {
                    Some(q) if q % 2 == 0 => {
                        t.scale_x *= sx;
                        t.scale_y *= sy;
                    }
                    Some(_) => {
                        t.scale_x *= sy;
                        t.scale_y *= sx;
                    }
                    None => {
                        let k = (sx * sy).sqrt();
                        t.scale_x *= k;
                        t.scale_y *= k;
                    }
                }
            }
            doc.width = *width;
            doc.height = *height;
        }
        PicOp::Turn { by } => {
            let (w, h) = (f64::from(doc.width), f64::from(doc.height));
            for l in &mut doc.layers {
                let t = &mut l.transform;
                let (x, y) = (t.x, t.y);
                (t.x, t.y) = match by {
                    90 => (h - y, x),
                    -90 => (y, w - x),
                    180 => (w - x, h - y),
                    _ => return Err(bad(format!("turn by 90, -90 or 180, not {by}"))),
                };
                t.rotate = wrap(t.rotate + f64::from(*by));
            }
            if *by != 180 {
                std::mem::swap(&mut doc.width, &mut doc.height);
            }
        }
        PicOp::Flip { axis } => {
            let (w, h) = (f64::from(doc.width), f64::from(doc.height));
            for l in &mut doc.layers {
                let t = &mut l.transform;
                match axis.as_str() {
                    "x" => {
                        t.x = w - t.x;
                        t.flip_x = !t.flip_x;
                    }
                    "y" => {
                        t.y = h - t.y;
                        t.flip_y = !t.flip_y;
                    }
                    _ => return Err(bad(format!("flip across x or y, not {axis}"))),
                }
                t.rotate = wrap(-t.rotate);
            }
        }
        PicOp::Settings {
            background,
            smooth,
            format,
            langs,
        } => {
            if let Some(b) = background {
                doc.background = Some(b.clone()).filter(|b| !b.is_empty());
            }
            if let Some(s) = smooth {
                doc.smooth = *s;
            }
            if let Some(f) = format {
                doc.format = Some(f.clone()).filter(|f| !f.is_empty());
            }
            if let Some(l) = langs {
                doc.langs.clone_from(l);
            }
        }
        PicOp::AddBoard { board, index } => {
            if doc.boards.iter().any(|b| b.id == board.id) {
                return Err(bad(format!("size {} is already there", board.id)));
            }
            let at = index.map_or(doc.boards.len(), |i| {
                usize::try_from(i)
                    .unwrap_or(usize::MAX)
                    .min(doc.boards.len())
            });
            doc.boards.insert(at, board.clone());
        }
        PicOp::RemoveBoard { board } => {
            let i = design::board_index(doc, board)?;
            doc.boards.remove(i);
        }
        PicOp::SetBoard { board, path, value } => {
            if path == "id" || path.is_empty() {
                return Err(bad(format!("{path:?} can't be set")));
            }
            let i = design::board_index(doc, board)?;
            let mut v = serde_json::to_value(&doc.boards[i]).map_err(|e| bad(e.to_string()))?;
            if let Some(Value::Object(p)) = v.get_mut("patches")
                && let Some(layer) = path.strip_prefix("patches.")
                && !layer.contains('.')
            {
                // A whole patch: `null` drops it.
                if value.is_null() {
                    p.remove(layer);
                } else {
                    p.insert(layer.to_owned(), value.clone());
                }
            } else {
                set_path(&mut v, path, value.clone())?;
            }
            let mut b: Artboard =
                serde_json::from_value(v).map_err(|e| bad(format!("{path}: {e}")))?;
            b.patches.retain(|_, p| !p.is_null());
            doc.boards[i] = b;
        }
    }
    Ok(())
}

/// `doc` with the ops applied, checked.
pub fn apply_all(doc: &PicDoc, ops: &[PicOp]) -> Result<PicDoc> {
    let mut out = doc.clone();
    for op in ops {
        apply(&mut out, op)?;
    }
    validate(&out)?;
    Ok(out)
}

pub(crate) fn check_id(id: &str, what: &str) -> Result<()> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
    if ok {
        Ok(())
    } else {
        Err(bad(format!("{id:?} isn't a {what} id")))
    }
}

fn is_hash(h: &str) -> bool {
    (16..=64).contains(&h.len()) && h.chars().all(|c| c.is_ascii_hexdigit())
}

pub(crate) fn is_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// The tile at `"<col>,<row>"`, when the key is one inside a `w` × `h` layer.
#[must_use]
pub fn tile_at(key: &str, w: u32, h: u32) -> Option<(u32, u32)> {
    let (c, r) = key.split_once(',')?;
    let (c, r): (u32, u32) = (c.parse().ok()?, r.parse().ok()?);
    (c < w.div_ceil(TILE) && r < h.div_ceil(TILE)).then_some((c, r))
}

fn check_tiles(tiles: &BTreeMap<String, String>, l: &PicLayer) -> Result<()> {
    for (k, h) in tiles {
        if tile_at(k, l.width, l.height).is_none() {
            return Err(bad(format!("layer {}: no tile {k}", l.id)));
        }
        if !is_hash(h) {
            return Err(bad(format!("layer {}: {h:?} isn't a blob", l.id)));
        }
    }
    Ok(())
}

/// Checks a document's shape and numbers (not that its files are there).
pub fn validate(doc: &PicDoc) -> Result<()> {
    let side = |v: u32, what: &str| {
        if (1..=MAX_SIDE).contains(&v) {
            Ok(())
        } else {
            Err(bad(format!(
                "{what} must be 1 to {MAX_SIDE} pixels, not {v}"
            )))
        }
    };
    side(doc.width, "the width")?;
    side(doc.height, "the height")?;
    if doc.background.as_deref().is_some_and(|c| !is_color(c)) {
        return Err(bad("the background must be #rrggbb"));
    }
    if doc.layers.len() > MAX_LAYERS {
        return Err(bad(format!("at most {MAX_LAYERS} layers")));
    }
    let mut seen = std::collections::HashSet::new();
    for l in &doc.layers {
        check_id(&l.id, "layer")?;
        if !seen.insert(&l.id) {
            return Err(bad(format!("two layers are {}", l.id)));
        }
        side(l.width, "a layer's width")?;
        side(l.height, "a layer's height")?;
        if !(0.0..=1.0).contains(&l.opacity) {
            return Err(bad(format!("layer {}: opacity is 0 to 1", l.id)));
        }
        let t = &l.transform;
        let fine = [t.x, t.y, t.rotate]
            .iter()
            .all(|v| v.is_finite() && v.abs() < 1e7)
            && [t.scale_x, t.scale_y]
                .iter()
                .all(|s| s.is_finite() && *s > 1e-4 && *s <= 1000.0);
        if !fine {
            return Err(bad(format!("layer {}: its place or size is off", l.id)));
        }
        match &l.source {
            LayerSource::Picture { src, key, .. } => {
                let ok = match src.strip_prefix("blob:") {
                    Some(h) => is_hash(h),
                    None => {
                        !src.is_empty()
                            && !src.starts_with('/')
                            && !src.split('/').any(|p| p == ".." || p.is_empty())
                    }
                };
                if !ok {
                    return Err(bad(format!("layer {}: {src:?} isn't a picture", l.id)));
                }
                if key.is_some_and(|k| !(0.0..=255.0).contains(&k)) {
                    return Err(bad(format!(
                        "layer {}: the background tolerance is 0 to 255",
                        l.id
                    )));
                }
            }
            LayerSource::Paint { tiles } => check_tiles(tiles, l)?,
            LayerSource::Adjust => {}
            LayerSource::Text { .. } | LayerSource::Shape { .. } | LayerSource::Game { .. } => {
                design::check_source(l)?;
            }
        }
        if let Some(m) = &l.mask {
            check_tiles(&m.tiles, l)?;
        }
        if l.filters.len() > MAX_FILTERS {
            return Err(bad(format!(
                "layer {}: at most {MAX_FILTERS} filters",
                l.id
            )));
        }
        let mut fids = std::collections::HashSet::new();
        for f in &l.filters {
            check_id(&f.id, "filter")?;
            check_id(&f.filter, "filter")?;
            if !fids.insert(&f.id) {
                return Err(bad(format!("layer {}: two filters are {}", l.id, f.id)));
            }
            if f.params.values().any(|v| !v.is_finite()) {
                return Err(bad(format!(
                    "layer {}: filter {} has a bad value",
                    l.id, f.id
                )));
            }
        }
    }
    design::validate(doc)?;
    Ok(())
}

/// A short line for the history list.
#[must_use]
pub fn describe(doc: &PicDoc, ops: &[PicOp]) -> String {
    let name = |id: &str| {
        doc.layers
            .iter()
            .find(|l| l.id == id)
            .map_or_else(|| id.to_owned(), |l| l.name.clone())
    };
    let board_name = |id: &str| {
        doc.boards
            .iter()
            .find(|b| b.id == id)
            .map_or_else(|| id.to_owned(), |b| b.name.clone())
    };
    let Some(op) = ops.first() else {
        return "Nothing".to_owned();
    };
    match op {
        PicOp::AddLayer { layer, .. } => format!("Add {}", layer.name),
        PicOp::RemoveLayer { layer } => format!("Delete {}", name(layer)),
        PicOp::MoveLayer { layer, .. } => format!("Reorder {}", name(layer)),
        PicOp::Set { layer, path, value } => {
            let n = name(layer);
            let head = path.split('.').next().unwrap_or_default();
            match head {
                "transform" => format!("Move {n}"),
                "opacity" => format!("Opacity of {n}"),
                "hidden" if value == &Value::Bool(true) => format!("Hide {n}"),
                "hidden" => format!("Show {n}"),
                "locked" => format!("Lock {n}"),
                "name" => format!("Rename {n}"),
                "blend" => format!("Blend {n}"),
                "mask" => format!("Mask on {n}"),
                "filters" => format!("Filters on {n}"),
                "pin" => format!("Layout of {n}"),
                "variants" => format!("Versions of {n}"),
                _ => format!("Change {n}"),
            }
        }
        PicOp::SetTiles { layer, mask, .. } => {
            if mask.unwrap_or(false) {
                format!("Mask on {}", name(layer))
            } else {
                format!("Paint on {}", name(layer))
            }
        }
        PicOp::Canvas { width, height, .. } => format!("Canvas {width}×{height}"),
        PicOp::Resize { width, height } => format!("Resize to {width}×{height}"),
        PicOp::Turn { .. } => "Turn".to_owned(),
        PicOp::Flip { .. } => "Flip".to_owned(),
        PicOp::Settings { langs: Some(_), .. } => "Languages".to_owned(),
        PicOp::Settings { .. } => "Settings".to_owned(),
        PicOp::AddBoard { board, .. } => format!("Add size {}", board.name),
        PicOp::RemoveBoard { board } => format!("Delete size {}", board_name(board)),
        PicOp::SetBoard { board, path, .. } => {
            let n = board_name(board);
            match path.split('.').next().unwrap_or_default() {
                "patches" => format!("Change on {n} only"),
                "name" => format!("Rename {n}"),
                _ => format!("Change {n}"),
            }
        }
    }
}

#[cfg(test)]
mod tests;
