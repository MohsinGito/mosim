//! Video edits (plan `studio-video`, Phase 3): the timeline document, the ops that change it,
//! and undo/redo. One edit lives in `.mosim/studio/edits/<id>/edit.json`.
//!
//! The editor applies an op to its own copy at once (the TypeScript mirror,
//! `apps/web/src/areas/studio/engine/ops.ts`) and sends it here; this is the source of truth that
//! validates it, saves the file and keeps the undo history. Agents and the CLI use the same ops.
//! Both sides run the golden fixtures in `schemas/studio-ops/` so they never drift.
//!
//! Times are whole microseconds. A clip shows `in..out` of its source (source time), starting at
//! `start` on the timeline and lasting `(out - in) / speed`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::util::slug;

/// The edit file's format version.
pub const EDIT_VERSION: u32 = 1;
/// Undo steps kept per edit.
const UNDO_LIMIT: usize = 200;
/// How long a picture lasts when it's added.
pub const STILL_US: i64 = 5_000_000;

/// Properties keyframes can drive.
pub const KEYFRAME_PROPS: [&str; 10] = [
    "transform.x",
    "transform.y",
    "transform.scale",
    "transform.rotate",
    "transform.opacity",
    "look.brightness",
    "look.contrast",
    "look.saturation",
    "look.warmth",
    "volume",
];

/// Whether a clip's property can have keyframes: the fixed list, `speed` (speed ramps), and
/// `effects.<effect id>.<setting>` for an effect the clip has.
fn keyable(c: &EditClip, prop: &str) -> bool {
    if KEYFRAME_PROPS.contains(&prop) || prop == "speed" {
        return true;
    }
    let mut parts = prop.splitn(3, '.');
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some("effects"), Some(id), Some(setting))
            if !setting.is_empty() && c.effects.iter().any(|e| e.id == id)
    )
}

/// One video edit: its picture settings, tracks (bottom first) and markers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditDoc {
    pub version: u32,
    pub name: String,
    pub settings: EditSettings,
    /// Video and text tracks draw in order (later ones on top); sound tracks mix.
    pub tracks: Vec<EditTrack>,
    #[serde(default)]
    pub markers: Vec<EditMarker>,
    /// What it's made for (a video format: `video-ad`, `trailer`…), which picks its export
    /// destinations.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub format: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditSettings {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub sample_rate: u32,
}

impl Default for EditSettings {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30.0,
            sample_rate: 48_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EditTrackKind {
    Video,
    Text,
    Audio,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditTrack {
    pub id: String,
    pub kind: EditTrackKind,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub hidden: bool,
    /// The track's channel in the mixer (sound tracks and videos' own sound).
    #[serde(default, skip_serializing_if = "TrackMix::is_plain")]
    pub mix: TrackMix,
    /// By start time, never overlapping.
    #[serde(default)]
    pub clips: Vec<EditClip>,
}

/// A track's mixer channel: level, pan, a 3-band EQ, a compressor and a reverb send.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct TrackMix {
    /// 1 = as is (0..2).
    pub volume: f64,
    /// −1 left … 1 right.
    pub pan: f64,
    /// EQ gains in dB (−12..12): lows (120 Hz shelf), middle (1 kHz), highs (8 kHz shelf).
    pub low: f64,
    pub mid: f64,
    pub high: f64,
    /// Compressor amount (0 off … 1 strong).
    pub compress: f64,
    /// Reverb send (0..1).
    pub reverb: f64,
}

impl Default for TrackMix {
    fn default() -> Self {
        Self {
            volume: 1.0,
            pan: 0.0,
            low: 0.0,
            mid: 0.0,
            high: 0.0,
            compress: 0.0,
            reverb: 0.0,
        }
    }
}

impl TrackMix {
    fn is_plain(&self) -> bool {
        *self == Self::default()
    }
}

/// Voice clean-up on a clip's sound (0 off … 1 strong).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct ClipClean {
    /// Noise gate: quiet parts between words go silent.
    pub gate: f64,
    /// Spectral noise removal: steady hiss and hum come down.
    pub denoise: f64,
}

/// What a clip shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum ClipSource {
    /// A Studio file (project-relative). `duration` is its length; `null` for a picture, which
    /// lasts as long as you like.
    Media {
        path: String,
        #[ts(type = "number | null")]
        duration: Option<i64>,
    },
    Text {
        text: String,
        font: String,
        /// Pixels at the edit's height.
        size: f64,
        color: String,
        /// `left`, `center` or `right`.
        align: String,
        bold: bool,
    },
    Color {
        color: String,
    },
    /// An adjustment layer: its look, effects and opacity change everything under it.
    Adjust {},
    /// A compound clip: clips grouped into one, on their own tracks inside it. `in`/`out` are
    /// times on its inside timeline (0 to `duration`); it plays at speed 1. Compounds don't nest.
    Compound {
        tracks: Vec<EditTrack>,
        #[ts(type = "number")]
        duration: i64,
    },
}

impl Default for ClipSource {
    fn default() -> Self {
        Self::Color {
            color: "#000000".into(),
        }
    }
}

impl ClipSource {
    /// Whether the source has its own length (a video or sound), so `in`/`out` must fit inside.
    fn timed(&self) -> Option<i64> {
        match self {
            Self::Media { duration, .. } => *duration,
            Self::Compound { duration, .. } => Some(*duration),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct EditClip {
    pub id: String,
    pub source: ClipSource,
    #[ts(type = "number")]
    pub start: i64,
    #[serde(rename = "in")]
    #[ts(type = "number")]
    pub in_: i64,
    #[ts(type = "number")]
    pub out: i64,
    pub speed: f64,
    pub transform: ClipTransform,
    pub look: ClipLook,
    pub effects: Vec<ClipEffect>,
    /// Property → keys by time (clip-local µs from the clip's start).
    pub keyframes: BTreeMap<String, Vec<Keyframe>>,
    /// The clip's own sound, 1 = as recorded.
    pub volume: f64,
    #[ts(type = "number")]
    pub fade_in: i64,
    #[ts(type = "number")]
    pub fade_out: i64,
    /// How the clip comes in from the clip before it on its track (when they touch).
    pub transition: Option<ClipTransition>,
    /// Music: how far it goes quieter while other clips make sound (0 = not at all, 1 = silent).
    pub duck: f64,
    /// Plays its part of the file backwards (a video, from a reversed copy the editor makes
    /// once; reversed clips are silent).
    pub reverse: bool,
    /// Blends neighbouring frames when the clip plays slower than its file (smooth slow motion).
    pub blend: bool,
    /// Voice clean-up of its sound.
    pub clean: ClipClean,
}

/// A transition into a clip from the one that ends where it starts. It plays over the clip's
/// first `duration` µs; the clip before keeps going under it (its file past its end, or its last
/// frame).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ClipTransition {
    /// `dissolve`, `black`, `slide` or `zoom`.
    pub kind: String,
    #[ts(type = "number")]
    pub duration: i64,
}

/// Transitions the editor can draw.
pub const TRANSITIONS: [&str; 4] = ["dissolve", "black", "slide", "zoom"];

impl Default for EditClip {
    fn default() -> Self {
        Self {
            id: String::new(),
            source: ClipSource::default(),
            start: 0,
            in_: 0,
            out: 0,
            speed: 1.0,
            transform: ClipTransform::default(),
            look: ClipLook::default(),
            effects: Vec::new(),
            keyframes: BTreeMap::new(),
            volume: 1.0,
            fade_in: 0,
            fade_out: 0,
            transition: None,
            duck: 0.0,
            reverse: false,
            blend: false,
            clean: ClipClean::default(),
        }
    }
}

impl EditClip {
    /// How long it lasts on the timeline.
    #[must_use]
    pub fn len(&self) -> i64 {
        span(self.out - self.in_, self.speed)
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() <= 0
    }

    #[must_use]
    pub fn end(&self) -> i64 {
        self.start + self.len()
    }
}

/// Source time → timeline time at `speed` (rounded to whole µs, the same as the TS mirror).
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
fn span(source: i64, speed: f64) -> i64 {
    (source as f64 / speed).round() as i64
}

/// Timeline time → source time at `speed`.
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
fn scaled(timeline: i64, speed: f64) -> i64 {
    (timeline as f64 * speed).round() as i64
}

/// Where and how a clip sits in the frame. `x`/`y` move it in edit pixels from the center;
/// `scale` 1 fits it inside the frame.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct ClipTransform {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    /// Degrees, clockwise.
    pub rotate: f64,
    pub opacity: f64,
    pub flip_x: bool,
    pub flip_y: bool,
    pub crop: ClipCrop,
}

impl Default for ClipTransform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale: 1.0,
            rotate: 0.0,
            opacity: 1.0,
            flip_x: false,
            flip_y: false,
            crop: ClipCrop::default(),
        }
    }
}

/// How much is cut off each side, as a share of the source (0..1).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct ClipCrop {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// Color changes, each -1..1 (0 = unchanged).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct ClipLook {
    pub brightness: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub warmth: f64,
}

/// A picture effect on a clip. Its `kind` is one of the editor's effect plugins
/// (`apps/web/src/areas/studio/engine/effects/`); an unknown kind is kept and not drawn.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ClipEffect {
    pub id: String,
    pub kind: String,
    #[serde(default = "yes")]
    pub on: bool,
    #[serde(default)]
    pub params: BTreeMap<String, f64>,
    /// A file the effect reads (a color table's `.cube`), project-relative.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Ease {
    Linear,
    In,
    Out,
    InOut,
    /// Jumps at the next key.
    Hold,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Keyframe {
    #[ts(type = "number")]
    pub t: i64,
    pub value: f64,
    /// How the value moves from this key to the next.
    pub ease: Ease,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditMarker {
    pub id: String,
    #[ts(type = "number")]
    pub t: i64,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TrimEdge {
    Head,
    Tail,
}

/// One change to an edit. Ids are chosen by whoever sends the op, so the editor's copy and the
/// saved file name new things the same way.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "op", rename_all = "camelCase")]
#[ts(export)]
#[allow(clippy::large_enum_variant)]
pub enum EditOp {
    /// Adds a clip to a track; with `ripple`, clips at or after its start move later by its
    /// length.
    Insert {
        track: String,
        clip: EditClip,
        #[serde(default)]
        #[ts(optional)]
        ripple: Option<bool>,
    },
    /// Moves a clip to a new start (and, optionally, another track of the same kind).
    Move {
        clip: String,
        #[ts(type = "number")]
        start: i64,
        #[serde(default)]
        #[ts(optional)]
        track: Option<String>,
    },
    /// Moves a clip's head or tail to timeline time `to` (the picture under it stays put).
    Trim {
        clip: String,
        edge: TrimEdge,
        #[ts(type = "number")]
        to: i64,
    },
    /// Cuts a clip in two at timeline time `at`; the second half gets `newId`.
    Split {
        clip: String,
        #[ts(type = "number")]
        at: i64,
        #[serde(rename = "newId")]
        new_id: String,
    },
    /// Removes clips; with `ripple`, later clips on their tracks close the gap.
    Delete {
        clips: Vec<String>,
        #[serde(default)]
        #[ts(optional)]
        ripple: Option<bool>,
    },
    /// Sets one property of a clip by dotted path (`transform.x`, `volume`, `source.text`).
    Set {
        clip: String,
        path: String,
        #[ts(type = "unknown")]
        value: Value,
    },
    AddEffect {
        clip: String,
        effect: ClipEffect,
    },
    RemoveEffect {
        clip: String,
        effect: String,
    },
    /// Adds a key (or replaces the one at the same time).
    SetKeyframe {
        clip: String,
        prop: String,
        key: Keyframe,
    },
    RemoveKeyframe {
        clip: String,
        prop: String,
        #[ts(type = "number")]
        t: i64,
    },
    AddTrack {
        track: EditTrack,
        #[serde(default)]
        #[ts(optional)]
        index: Option<u32>,
    },
    RemoveTrack {
        track: String,
    },
    SetTrack {
        track: String,
        #[serde(default)]
        #[ts(optional)]
        muted: Option<bool>,
        #[serde(default)]
        #[ts(optional)]
        hidden: Option<bool>,
        #[serde(default)]
        #[ts(optional)]
        mix: Option<TrackMix>,
    },
    Settings {
        settings: EditSettings,
    },
    AddMarker {
        marker: EditMarker,
    },
    RemoveMarker {
        id: String,
    },
    Rename {
        name: String,
    },
}

fn bad(msg: impl Into<String>) -> Error {
    Error::Invalid(msg.into())
}

/// Where a clip is: (track index, clip index).
fn locate(doc: &EditDoc, id: &str) -> Result<(usize, usize)> {
    for (ti, t) in doc.tracks.iter().enumerate() {
        if let Some(ci) = t.clips.iter().position(|c| c.id == id) {
            return Ok((ti, ci));
        }
    }
    Err(Error::NotFound(format!("clip {id}")))
}

fn track_index(doc: &EditDoc, id: &str) -> Result<usize> {
    doc.tracks
        .iter()
        .position(|t| t.id == id)
        .ok_or_else(|| Error::NotFound(format!("track {id}")))
}

fn clip_mut<'a>(doc: &'a mut EditDoc, id: &str) -> Result<&'a mut EditClip> {
    let (t, c) = locate(doc, id)?;
    Ok(&mut doc.tracks[t].clips[c])
}

fn sort_clips(track: &mut EditTrack) {
    track.clips.sort_by_key(|c| c.start);
}

/// Applies one op to `doc` (not validated; [`apply_all`] checks the result).
#[allow(clippy::too_many_lines)]
pub fn apply(doc: &mut EditDoc, op: &EditOp) -> Result<()> {
    match op {
        EditOp::Insert {
            track,
            clip,
            ripple,
        } => {
            let ti = track_index(doc, track)?;
            let t = &mut doc.tracks[ti];
            if ripple.unwrap_or(false) {
                let len = clip.len();
                for c in &mut t.clips {
                    if c.start >= clip.start {
                        c.start += len;
                    }
                }
            }
            t.clips.push(clip.clone());
            sort_clips(t);
        }
        EditOp::Move { clip, start, track } => {
            let (ti, ci) = locate(doc, clip)?;
            let to = match track {
                Some(id) => track_index(doc, id)?,
                None => ti,
            };
            let mut c = doc.tracks[ti].clips.remove(ci);
            c.start = *start;
            doc.tracks[to].clips.push(c);
            sort_clips(&mut doc.tracks[to]);
        }
        EditOp::Trim { clip, edge, to } => {
            let c = clip_mut(doc, clip)?;
            match edge {
                TrimEdge::Head => {
                    if *to >= c.end() {
                        return Err(bad("the head can't pass the tail"));
                    }
                    let delta = to - c.start;
                    c.in_ += scaled(delta, c.speed);
                    c.start = *to;
                    for keys in c.keyframes.values_mut() {
                        for k in keys.iter_mut() {
                            k.t -= delta;
                        }
                    }
                }
                TrimEdge::Tail => {
                    if *to <= c.start {
                        return Err(bad("the tail can't pass the head"));
                    }
                    c.out = c.in_ + scaled(to - c.start, c.speed);
                }
            }
            let len = c.len();
            if let Some(tr) = &mut c.transition {
                tr.duration = tr.duration.min(len);
            }
            let (ti, _) = locate(doc, clip)?;
            sort_clips(&mut doc.tracks[ti]);
        }
        EditOp::Split { clip, at, new_id } => {
            let (ti, ci) = locate(doc, clip)?;
            let c = &mut doc.tracks[ti].clips[ci];
            if *at <= c.start || *at >= c.end() {
                return Err(bad("split inside the clip"));
            }
            let cut = at - c.start;
            let mut b = c.clone();
            let mid = c.in_ + scaled(cut, c.speed);
            c.out = mid;
            c.fade_out = 0;
            c.fade_in = c.fade_in.min(c.len());
            for keys in c.keyframes.values_mut() {
                keys.retain(|k| k.t <= cut);
            }
            c.keyframes.retain(|_, k| !k.is_empty());
            b.id.clone_from(new_id);
            b.transition = None;
            if let Some(tr) = &mut c.transition {
                tr.duration = tr.duration.min(cut);
            }
            b.start = *at;
            b.in_ = mid;
            b.fade_in = 0;
            b.fade_out = b.fade_out.min(b.len());
            for keys in b.keyframes.values_mut() {
                keys.retain(|k| k.t >= cut);
                for k in keys.iter_mut() {
                    k.t -= cut;
                }
            }
            b.keyframes.retain(|_, k| !k.is_empty());
            doc.tracks[ti].clips.insert(ci + 1, b);
        }
        EditOp::Delete { clips, ripple } => {
            let mut gone: Vec<(usize, i64, i64)> = Vec::new();
            for id in clips {
                let (ti, ci) = locate(doc, id)?;
                let c = doc.tracks[ti].clips.remove(ci);
                gone.push((ti, c.start, c.len()));
            }
            if ripple.unwrap_or(false) {
                // Latest first, so each shift only moves what's after that gap.
                gone.sort_by_key(|g| std::cmp::Reverse(g.1));
                for (ti, start, len) in gone {
                    for c in &mut doc.tracks[ti].clips {
                        if c.start >= start + len {
                            c.start -= len;
                        }
                    }
                }
            }
        }
        EditOp::Set { clip, path, value } => {
            let parts: Vec<&str> = path.split('.').collect();
            if parts.first() == Some(&"id")
                || path == "source.kind"
                || parts.iter().any(|p| p.is_empty())
            {
                return Err(bad(format!("can't set {path}")));
            }
            let c = clip_mut(doc, clip)?;
            let mut v = serde_json::to_value(&*c).map_err(|e| bad(e.to_string()))?;
            let mut at = &mut v;
            for p in &parts[..parts.len() - 1] {
                at = at
                    .get_mut(*p)
                    .filter(|x| x.is_object())
                    .ok_or_else(|| bad(format!("no {path} on a clip")))?;
            }
            let last = parts[parts.len() - 1];
            let slot = at
                .get_mut(last)
                .ok_or_else(|| bad(format!("no {path} on a clip")))?;
            *slot = value.clone();
            *c = serde_json::from_value(v).map_err(|e| bad(format!("{path}: {e}")))?;
            if path == "start" {
                let (ti, _) = locate(doc, clip)?;
                sort_clips(&mut doc.tracks[ti]);
            }
        }
        EditOp::AddEffect { clip, effect } => {
            let c = clip_mut(doc, clip)?;
            if c.effects.iter().any(|e| e.id == effect.id) {
                return Err(bad(format!("effect {} is already there", effect.id)));
            }
            c.effects.push(effect.clone());
        }
        EditOp::RemoveEffect { clip, effect } => {
            let c = clip_mut(doc, clip)?;
            let n = c.effects.len();
            c.effects.retain(|e| &e.id != effect);
            if c.effects.len() == n {
                return Err(Error::NotFound(format!("effect {effect}")));
            }
        }
        EditOp::SetKeyframe { clip, prop, key } => {
            let c = clip_mut(doc, clip)?;
            let keys = c.keyframes.entry(prop.clone()).or_default();
            keys.retain(|k| k.t != key.t);
            keys.push(*key);
            keys.sort_by_key(|k| k.t);
        }
        EditOp::RemoveKeyframe { clip, prop, t } => {
            let c = clip_mut(doc, clip)?;
            let keys = c
                .keyframes
                .get_mut(prop)
                .ok_or_else(|| Error::NotFound(format!("keys for {prop}")))?;
            keys.retain(|k| k.t != *t);
            if keys.is_empty() {
                c.keyframes.remove(prop);
            }
        }
        EditOp::AddTrack { track, index } => {
            let at = index.map_or(doc.tracks.len(), |i| (i as usize).min(doc.tracks.len()));
            doc.tracks.insert(at, track.clone());
        }
        EditOp::RemoveTrack { track } => {
            let ti = track_index(doc, track)?;
            doc.tracks.remove(ti);
        }
        EditOp::SetTrack {
            track,
            muted,
            hidden,
            mix,
        } => {
            let ti = track_index(doc, track)?;
            let t = &mut doc.tracks[ti];
            if let Some(m) = muted {
                t.muted = *m;
            }
            if let Some(h) = hidden {
                t.hidden = *h;
            }
            if let Some(m) = mix {
                t.mix = *m;
            }
        }
        EditOp::Settings { settings } => doc.settings = *settings,
        EditOp::AddMarker { marker } => {
            doc.markers.push(marker.clone());
            doc.markers.sort_by_key(|m| m.t);
        }
        EditOp::RemoveMarker { id } => {
            let n = doc.markers.len();
            doc.markers.retain(|m| &m.id != id);
            if doc.markers.len() == n {
                return Err(Error::NotFound(format!("marker {id}")));
            }
        }
        EditOp::Rename { name } => name.trim().clone_into(&mut doc.name),
    }
    Ok(())
}

/// Applies ops in order to a copy of `doc` and checks the result; all or nothing.
pub fn apply_all(doc: &EditDoc, ops: &[EditOp]) -> Result<EditDoc> {
    let mut out = doc.clone();
    for op in ops {
        apply(&mut out, op)?;
    }
    validate(&out)?;
    Ok(out)
}

fn check_id(id: &str, what: &str) -> Result<()> {
    if id.is_empty() || id.len() > 64 {
        return Err(bad(format!("a {what} needs an id")));
    }
    Ok(())
}

fn within(v: f64, lo: f64, hi: f64) -> bool {
    v.is_finite() && v >= lo && v <= hi
}

/// Checks an edit is whole: sizes, ids, clip times, tracks don't overlap, sources fit tracks.
pub fn validate(doc: &EditDoc) -> Result<()> {
    let s = &doc.settings;
    if !(16..=7680).contains(&s.width) || !(16..=7680).contains(&s.height) {
        return Err(bad("the picture size must be 16 to 7680 pixels"));
    }
    if !within(s.fps, 1.0, 240.0) {
        return Err(bad("frames per second must be 1 to 240"));
    }
    if !(8_000..=192_000).contains(&s.sample_rate) {
        return Err(bad("the sound rate must be 8000 to 192000"));
    }
    let mut clips = HashSet::new();
    check_tracks(&doc.tracks, &mut clips, false)?;
    let mut markers = HashSet::new();
    for m in &doc.markers {
        check_id(&m.id, "marker")?;
        if m.t < 0 || !markers.insert(m.id.as_str()) {
            return Err(bad(format!("marker {} is before 0 or twice", m.id)));
        }
    }
    Ok(())
}

/// Checks tracks and their clips; `clips` = every clip id seen (across compounds too).
/// `inside` = the tracks of a compound clip (no compounds there).
#[allow(clippy::too_many_lines)]
fn check_tracks<'a>(
    list: &'a [EditTrack],
    clips: &mut HashSet<&'a str>,
    inside: bool,
) -> Result<()> {
    let mut tracks = HashSet::new();
    for t in list {
        check_id(&t.id, "track")?;
        if !tracks.insert(t.id.as_str()) {
            return Err(bad(format!("two tracks are called {}", t.id)));
        }
        let m = &t.mix;
        let ok = within(m.volume, 0.0, 2.0)
            && within(m.pan, -1.0, 1.0)
            && [m.low, m.mid, m.high]
                .iter()
                .all(|g| within(*g, -12.0, 12.0))
            && within(m.compress, 0.0, 1.0)
            && within(m.reverb, 0.0, 1.0);
        if !ok {
            return Err(bad(format!(
                "track {}: a mixer setting is out of range",
                t.id
            )));
        }
        let mut end = i64::MIN;
        for c in &t.clips {
            check_id(&c.id, "clip")?;
            if !clips.insert(c.id.as_str()) {
                return Err(bad(format!("two clips are called {}", c.id)));
            }
            let fits = matches!(
                (&c.source, t.kind),
                (
                    ClipSource::Media { .. },
                    EditTrackKind::Video | EditTrackKind::Audio
                ) | (ClipSource::Text { .. }, EditTrackKind::Text)
                    | (
                        ClipSource::Color { .. }
                            | ClipSource::Adjust {}
                            | ClipSource::Compound { .. },
                        EditTrackKind::Video
                    )
            );
            if !fits {
                return Err(bad(format!(
                    "clip {} can't go on a {:?} track",
                    c.id, t.kind
                )));
            }
            if let ClipSource::Media { path, .. } = &c.source
                && (path.is_empty()
                    || path.starts_with('/')
                    || path.split('/').any(|p| p == ".." || p.is_empty()))
            {
                return Err(bad(format!("clip {} has a bad file path", c.id)));
            }
            if let ClipSource::Text { align, size, .. } = &c.source
                && (!["left", "center", "right"].contains(&align.as_str())
                    || !within(*size, 1.0, 2000.0))
            {
                return Err(bad(format!(
                    "clip {}: text size 1–2000, align left/center/right",
                    c.id
                )));
            }
            if let ClipSource::Compound { tracks, duration } = &c.source {
                if inside {
                    return Err(bad(format!(
                        "clip {}: a compound can't hold a compound",
                        c.id
                    )));
                }
                if *duration <= 0 {
                    return Err(bad(format!("clip {}: the compound has no length", c.id)));
                }
                #[allow(clippy::float_cmp)]
                if c.speed != 1.0 || c.reverse || c.keyframes.contains_key("speed") {
                    return Err(bad(format!(
                        "clip {}: a compound plays at its own speed",
                        c.id
                    )));
                }
                check_tracks(tracks, clips, true)?;
            }
            if !within(c.speed, 0.1, 16.0) {
                return Err(bad(format!("clip {}: speed must be 0.1 to 16", c.id)));
            }
            if c.start < 0 {
                return Err(bad(format!("clip {} starts before 0", c.id)));
            }
            if c.out <= c.in_ || c.is_empty() {
                return Err(bad(format!("clip {} has no length", c.id)));
            }
            if let Some(d) = c.source.timed()
                && (c.in_ < 0 || c.out > d)
            {
                return Err(bad(format!("clip {} goes past its file", c.id)));
            }
            if c.start < end {
                return Err(bad(format!("clip {} overlaps the clip before it", c.id)));
            }
            end = c.end();
            let tr = &c.transform;
            let crop = &tr.crop;
            let crop_ok = [crop.left, crop.top, crop.right, crop.bottom]
                .iter()
                .all(|v| within(*v, 0.0, 0.99))
                && crop.left + crop.right < 1.0
                && crop.top + crop.bottom < 1.0;
            if !within(tr.x, -1e6, 1e6)
                || !within(tr.y, -1e6, 1e6)
                || !within(tr.rotate, -1e6, 1e6)
                || !within(tr.scale, 0.001, 100.0)
                || !within(tr.opacity, 0.0, 1.0)
                || !crop_ok
            {
                return Err(bad(format!("clip {}: frame settings out of range", c.id)));
            }
            let l = &c.look;
            if ![l.brightness, l.contrast, l.saturation, l.warmth]
                .iter()
                .all(|v| within(*v, -1.0, 1.0))
            {
                return Err(bad(format!("clip {}: look settings must be -1 to 1", c.id)));
            }
            if !within(c.volume, 0.0, 4.0) {
                return Err(bad(format!("clip {}: volume must be 0 to 4", c.id)));
            }
            if c.fade_in < 0 || c.fade_out < 0 || c.fade_in + c.fade_out > c.len() {
                return Err(bad(format!(
                    "clip {}: fades are longer than the clip",
                    c.id
                )));
            }
            if let Some(tr) = &c.transition
                && (!TRANSITIONS.contains(&tr.kind.as_str())
                    || tr.duration <= 0
                    || tr.duration > c.len())
            {
                return Err(bad(format!(
                    "clip {}: the transition must be {} and fit in the clip",
                    c.id,
                    TRANSITIONS.join(", ")
                )));
            }
            if !within(c.duck, 0.0, 1.0) {
                return Err(bad(format!("clip {}: ducking must be 0 to 1", c.id)));
            }
            if !within(c.clean.gate, 0.0, 1.0) || !within(c.clean.denoise, 0.0, 1.0) {
                return Err(bad(format!("clip {}: clean-up must be 0 to 1", c.id)));
            }
            if c.reverse && c.source.timed().is_none() {
                return Err(bad(format!("clip {}: only videos play backwards", c.id)));
            }
            let mut effects = HashSet::new();
            for e in &c.effects {
                check_id(&e.id, "effect")?;
                if e.kind.is_empty() || !effects.insert(e.id.as_str()) {
                    return Err(bad(format!(
                        "clip {}: effect {} twice or unnamed",
                        c.id, e.id
                    )));
                }
                if e.params.values().any(|v| !v.is_finite()) {
                    return Err(bad(format!(
                        "clip {}: effect {} has a bad value",
                        c.id, e.id
                    )));
                }
            }
            for (prop, keys) in &c.keyframes {
                if !keyable(c, prop) {
                    return Err(bad(format!("{prop} can't have keyframes")));
                }
                if prop == "speed" && keys.iter().any(|k| !(0.0..=16.0).contains(&k.value)) {
                    return Err(bad(format!("clip {}: ramp speeds are 0 to 16", c.id)));
                }
                if keys.windows(2).any(|w| w[0].t >= w[1].t)
                    || keys.iter().any(|k| !k.value.is_finite())
                {
                    return Err(bad(format!("clip {}: {prop} keys are out of order", c.id)));
                }
            }
        }
    }
    Ok(())
}

impl EditDoc {
    /// An empty edit: one video, one text and one sound track.
    #[must_use]
    pub fn new(name: &str, settings: EditSettings) -> Self {
        let track = |id: &str, kind| EditTrack {
            id: id.to_owned(),
            kind,
            muted: false,
            hidden: false,
            mix: TrackMix::default(),
            clips: Vec::new(),
        };
        Self {
            version: EDIT_VERSION,
            name: name.to_owned(),
            settings,
            tracks: vec![
                track("v1", EditTrackKind::Video),
                track("t1", EditTrackKind::Text),
                track("a1", EditTrackKind::Audio),
            ],
            markers: Vec::new(),
            format: None,
        }
    }

    /// Where the last clip ends.
    #[must_use]
    pub fn duration(&self) -> i64 {
        self.tracks
            .iter()
            .flat_map(|t| t.clips.iter().map(EditClip::end))
            .max()
            .unwrap_or(0)
    }
}

// ---- Files and undo -----------------------------------------------------------------------------

/// An edit as the editor gets it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditState {
    pub id: String,
    pub doc: EditDoc,
    /// Goes up with every change, so the editor knows its copy is current.
    #[ts(type = "number")]
    pub rev: u64,
    pub can_undo: bool,
    pub can_redo: bool,
}

/// An edit in Studio's list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditSummary {
    pub id: String,
    pub name: String,
    pub modified: f64,
    #[ts(type = "number")]
    pub duration: i64,
    pub clips: u32,
    pub width: u32,
    pub height: u32,
    /// The first video or picture in it, for the card.
    pub cover: Option<String>,
    /// What it's made for (a video format id).
    pub format: Option<String>,
    /// Changed since it was made: an edit only opened, never changed, isn't work yet.
    pub changed: bool,
}

/// Beside a new `edit.json` until its first change.
const UNTOUCHED: &str = ".untouched";

#[derive(Default)]
struct History {
    rev: u64,
    undo: Vec<EditDoc>,
    redo: Vec<EditDoc>,
}

/// Undo histories by edit file, kept while Mosim runs. The lock also keeps one edit's changes
/// in order.
fn histories() -> &'static Mutex<HashMap<PathBuf, History>> {
    static H: OnceLock<Mutex<HashMap<PathBuf, History>>> = OnceLock::new();
    H.get_or_init(Default::default)
}

pub(crate) fn edits_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("studio").join(EDITS)
}

/// The Studio folder edits live in (left out of the media library).
pub const EDITS: &str = "edits";

pub(crate) fn edit_file(project: &Project, id: &str) -> Result<PathBuf> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(bad(format!("{id:?} isn't an edit id")));
    }
    Ok(edits_dir(project).join(id).join("edit.json"))
}

pub(crate) fn load(file: &Path, id: &str) -> Result<EditDoc> {
    if !file.is_file() {
        return Err(Error::NotFound(format!("edit {id}")));
    }
    Ok(fsutil::read_json(file)?)
}

fn state(id: &str, doc: EditDoc, h: &History) -> EditState {
    EditState {
        id: id.to_owned(),
        doc,
        rev: h.rev,
        can_undo: !h.undo.is_empty(),
        can_redo: !h.redo.is_empty(),
    }
}

/// Every edit, newest first.
#[must_use]
pub fn list(project: &Project) -> Vec<EditSummary> {
    let mut out: Vec<EditSummary> = std::fs::read_dir(edits_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_str()?.to_owned();
            let file = e.path().join("edit.json");
            let doc: EditDoc = fsutil::read_json(&file).ok()?;
            let modified = std::fs::metadata(&file)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
            let clips = doc.tracks.iter().map(|t| t.clips.len()).sum::<usize>();
            let cover = doc
                .tracks
                .iter()
                .filter(|t| t.kind == EditTrackKind::Video)
                .flat_map(|t| &t.clips)
                .find_map(|c| match &c.source {
                    ClipSource::Media { path, .. } => Some(path.clone()),
                    _ => None,
                });
            Some(EditSummary {
                id,
                name: doc.name.clone(),
                modified,
                duration: doc.duration(),
                clips: u32::try_from(clips).unwrap_or(u32::MAX),
                width: doc.settings.width,
                height: doc.settings.height,
                cover,
                format: doc.format.clone(),
                changed: !e.path().join(UNTOUCHED).exists(),
            })
        })
        .collect();
    out.sort_by(|a, b| b.modified.total_cmp(&a.modified));
    out
}

/// What a Studio file brings to an edit: its source, length on the timeline, and whether it's a
/// sound (goes on a sound track).
/// (width, height, fps) of a picture or video.
type Size = Option<(u32, u32, f64)>;

/// What a Studio file brings to an edit, for the editor's shelf.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditSource {
    pub source: ClipSource,
    /// How long it lasts when added (a picture: a few seconds).
    #[ts(type = "number")]
    pub length: i64,
    /// A sound: it goes on a sound track.
    pub audio: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

/// A Studio file as a clip source, with its exact length.
pub fn source(project: &Project, path: &str) -> Result<EditSource> {
    let (source, length, audio, size) = source_for(project, path)?;
    Ok(EditSource {
        source,
        length,
        audio,
        width: size.map(|s| s.0),
        height: size.map(|s| s.1),
    })
}

fn source_for(project: &Project, path: &str) -> Result<(ClipSource, i64, bool, Size)> {
    let file = super::studio_file(project, path)?;
    match super::kind_of(&file) {
        Some("image") => {
            let size = imagesize::size(&file).ok().and_then(|s| {
                Some((
                    u32::try_from(s.width).ok()?,
                    u32::try_from(s.height).ok()?,
                    0.0,
                ))
            });
            Ok((
                ClipSource::Media {
                    path: path.to_owned(),
                    duration: None,
                },
                STILL_US,
                false,
                size,
            ))
        }
        Some(kind) => {
            let probed = std::fs::File::open(&file)
                .ok()
                .and_then(|f| mosim_media::probe(std::io::BufReader::new(f)).ok())
                .filter(|p| p.duration_us > 0);
            let p = match probed {
                Some(p) => p,
                // Other sound files (MP3, Ogg, FLAC, WAV) play from samples decoded once.
                None if kind == "audio" => {
                    let s = super::analysis::pcm_sound(&file)?;
                    let us =
                        i64::try_from(s.frames * 1_000_000 / u64::from(s.rate.max(1))).unwrap_or(0);
                    mosim_media::Probe {
                        duration_us: us,
                        has_audio: true,
                        ..mosim_media::Probe::default()
                    }
                }
                None => {
                    return Err(bad(format!(
                        "{path}: only MP4 and MOV videos can be edited for now"
                    )));
                }
            };
            let audio = kind == "audio" || !p.has_video;
            let size = (!audio && p.width > 0).then_some((p.width, p.height, p.fps));
            Ok((
                ClipSource::Media {
                    path: path.to_owned(),
                    duration: Some(p.duration_us),
                },
                p.duration_us,
                audio,
                size,
            ))
        }
        None => Err(bad(format!("{path} isn't a picture, video or sound"))),
    }
}

/// Starts an edit with these Studio files one after another (videos and pictures on the video
/// track, sounds on the sound track). Its size and frame rate come from the first video.
/// Starts an edit named `name` holding `media`, sized from the first video in it; made for a
/// video `format`, it starts in the format's first shape (and is marked for it) instead.
pub fn create(
    project: &Project,
    name: &str,
    media: &[String],
    format: Option<&str>,
) -> Result<EditState> {
    let format = match format {
        Some(id) => Some(
            crate::studio::formats::get(id)
                .filter(|f| f.editor == crate::studio::formats::FormatEditor::Video)
                .ok_or_else(|| Error::NotFound(format!("video format {id}")))?,
        ),
        None => None,
    };
    let base = match slug(name) {
        s if s.is_empty() => "edit".to_owned(),
        s => s,
    };
    let dir = edits_dir(project);
    let mut id = base.clone();
    let mut n = 2;
    while dir.join(&id).exists() {
        id = format!("{base}-{n}");
        n += 1;
    }
    let mut settings = EditSettings::default();
    let shape = format
        .as_ref()
        .and_then(|f| f.shapes.first())
        .and_then(|s| crate::studio::formats::shape_size(s));
    if let Some((w, h)) = shape {
        settings.width = w;
        settings.height = h;
    }
    let mut sized = shape.is_some();
    let mut doc = EditDoc::new(name.trim(), settings);
    doc.format = format.map(|f| f.id);
    let (mut vt, mut at) = (0i64, 0i64);
    for (i, path) in media.iter().enumerate() {
        let (source, len, audio, size) = source_for(project, path)?;
        if let Some((w, h, fps)) = size
            && !sized
            && fps > 0.0
        {
            // Even sizes: video encoders want them.
            settings.width = (w.clamp(16, 7680) / 2) * 2;
            settings.height = (h.clamp(16, 7680) / 2) * 2;
            settings.fps = if fps > 50.0 { 60.0 } else { 30.0 };
            sized = true;
        }
        let track = if audio { 2 } else { 0 };
        let start = if audio { &mut at } else { &mut vt };
        doc.tracks[track].clips.push(EditClip {
            id: format!("c{}", i + 1),
            source,
            start: *start,
            in_: 0,
            out: len,
            ..EditClip::default()
        });
        *start += len;
    }
    doc.settings = settings;
    validate(&doc)?;
    let file = edit_file(project, &id)?;
    fsutil::write_json(&file, &doc)?;
    if let Some(dir) = file.parent() {
        fsutil::write_atomic(&dir.join(UNTOUCHED), b"")?;
    }
    let mut all = histories().lock().expect("edit history");
    let h = all.entry(file).or_default();
    *h = History::default();
    Ok(state(&id, doc, h))
}

/// Counts a new edit as work from the start (an agent made it on purpose), not one only opened.
pub fn keep(project: &Project, id: &str) -> Result<()> {
    let file = edit_file(project, id)?;
    if let Some(dir) = file.parent() {
        let _ = std::fs::remove_file(dir.join(UNTOUCHED));
    }
    Ok(())
}

/// An edit and its undo state.
pub fn open(project: &Project, id: &str) -> Result<EditState> {
    let file = edit_file(project, id)?;
    let doc = load(&file, id)?;
    let mut all = histories().lock().expect("edit history");
    let h = all.entry(file).or_default();
    Ok(state(id, doc, h))
}

/// Applies ops as one undo step, saves the file and answers the new state.
pub fn apply_ops(project: &Project, id: &str, ops: &[EditOp]) -> Result<EditState> {
    let file = edit_file(project, id)?;
    let mut all = histories().lock().expect("edit history");
    let before = load(&file, id)?;
    let after = apply_all(&before, ops)?;
    let h = all.entry(file.clone()).or_default();
    if after != before {
        fsutil::write_json(&file, &after)?;
        if let Some(dir) = file.parent() {
            let _ = std::fs::remove_file(dir.join(UNTOUCHED));
        }
        h.undo.push(before);
        if h.undo.len() > UNDO_LIMIT {
            h.undo.remove(0);
        }
        h.redo.clear();
        h.rev += 1;
    }
    Ok(state(id, after, h))
}

/// Steps back (`redo = false`) or forward through the history.
pub fn undo(project: &Project, id: &str, redo: bool) -> Result<EditState> {
    let file = edit_file(project, id)?;
    let mut all = histories().lock().expect("edit history");
    let now = load(&file, id)?;
    let h = all.entry(file.clone()).or_default();
    let next = if redo { h.redo.pop() } else { h.undo.pop() };
    let Some(doc) = next else {
        return Ok(state(id, now, h));
    };
    fsutil::write_json(&file, &doc)?;
    if redo {
        h.undo.push(now);
    } else {
        h.redo.push(now);
    }
    h.rev += 1;
    Ok(state(id, doc, h))
}

/// Deletes an edit (its folder, exports included).
pub fn delete(project: &Project, id: &str) -> Result<()> {
    let file = edit_file(project, id)?;
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
    if !dir.is_dir() {
        return Err(Error::NotFound(format!("edit {id}")));
    }
    histories().lock().expect("edit history").remove(&file);
    std::fs::remove_dir_all(&dir).map_err(|e| bad(format!("couldn't delete the edit: {e}")))
}

#[cfg(test)]
mod tests;
