//! Timing numbers for one of our moves (doc 19, Measure), read from how it was keyed: each joint
//! is a timeline with a key on every pose that names it and on every curve key (fine curves and
//! layers); colours and draw order count too. Printed by `mosim anim measure`, used by the move
//! checks (`anim.coverage`) and `mosim anim target`. The browser's Reference panel keeps the
//! TypeScript copy (`runtime/src/core/rig/measure.ts`, it runs live); the parity test keeps both
//! the same.

#![allow(clippy::cast_precision_loss)]

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::geom::js_round;

/// Timing numbers for a move.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveMeasure {
    pub name: String,
    /// Seconds.
    pub length: f64,
    pub frames: f64,
    /// Joints the move names.
    pub joints_moved: usize,
    /// Timelines with keys (one per joint, colour and draw order).
    pub timelines: usize,
    pub keys: usize,
    pub keys_per_second: f64,
    /// Gaps between neighbouring keys, in frames: 1, 2, 3–5, 6–10, 11–20, 21+.
    pub gaps: [usize; 6],
    /// Share of segments by curve.
    pub curves: Curves,
    /// Median gap in frames.
    pub median_gap: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Curves {
    pub linear: f64,
    pub stepped: f64,
    pub bezier: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Seg {
    Linear,
    Stepped,
    Bezier,
}

/// Pose fields that aren't goals.
pub const POSE_KEYS: [&str; 4] = ["at", "role", "spacing", "label"];

fn gap_bucket(frames: f64) -> usize {
    match frames {
        f if f <= 1.0 => 0,
        f if f <= 2.0 => 1,
        f if f <= 5.0 => 2,
        f if f <= 10.0 => 3,
        f if f <= 20.0 => 4,
        _ => 5,
    }
}

fn spacing_kind(spacing: Option<&Value>) -> Seg {
    match spacing.and_then(Value::as_str) {
        Some("hold") => Seg::Stepped,
        Some("linear") => Seg::Linear,
        _ => Seg::Bezier,
    }
}

fn curve_kind(key: &[Value]) -> Seg {
    if key.len() == 4 {
        return Seg::Bezier;
    }
    match key.get(2).and_then(Value::as_str) {
        Some("step") => Seg::Stepped,
        Some("smooth") => Seg::Bezier,
        _ => Seg::Linear,
    }
}

/// `Number(v) || 0`.
#[must_use]
pub fn number(v: Option<&Value>) -> f64 {
    let n = match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse().unwrap_or(f64::NAN)
            }
        }
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        _ => 0.0,
    };
    if n.is_nan() { 0.0 } else { n }
}

/// A pose's frame (`at`).
pub fn at_of(p: &Value) -> f64 {
    p.get("at").and_then(Value::as_f64).unwrap_or(0.0)
}

/// Poses in time order (stable: equal frames keep file order).
pub fn sorted_poses(m: &Value) -> Vec<&Value> {
    let mut poses: Vec<&Value> = m
        .get("poses")
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    poses.sort_by(|a, b| at_of(a).total_cmp(&at_of(b)));
    poses
}

fn objects(v: Option<&Value>) -> impl Iterator<Item = (&String, &Value)> {
    v.and_then(Value::as_object).into_iter().flatten()
}

/// Timing numbers for a move file, `name` as given (the file's own name field is not used).
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn measure_move(name: &str, m: &Value) -> MoveMeasure {
    let fps = m.get("fps").and_then(Value::as_f64).unwrap_or(30.0);
    let poses = sorted_poses(m);
    // Timeline → frame → how the gap after it plays (insertion order kept for named joints).
    let mut lines: HashMap<String, BTreeMap<i64, Seg>> = HashMap::new();
    let mut key = |line: &str, frame: f64, kind: Seg, wins: bool| {
        // Frames are whole after rounding; i64 keeps them ordered.
        #[allow(clippy::cast_possible_truncation)]
        let f = js_round(frame) as i64;
        let m = lines.entry(line.to_owned()).or_default();
        if wins || !m.contains_key(&f) {
            m.insert(f, kind);
        }
    };
    let mut named: HashSet<String> = HashSet::new();
    for (i, p) in poses.iter().enumerate() {
        let kind = spacing_kind(poses.get(i + 1).and_then(|n| n.get("spacing")));
        let goals: Vec<&String> = p
            .as_object()
            .into_iter()
            .flatten()
            .map(|(k, _)| k)
            .filter(|k| !POSE_KEYS.contains(&k.as_str()))
            .collect();
        if goals.is_empty() {
            key("pose", at_of(p), kind, false);
        }
        for g in goals {
            named.insert(g.clone());
            key(g, at_of(p), kind, false);
        }
    }
    let mut sets = vec![m.get("curves")];
    for l in m
        .get("layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        sets.push(l.get("curves"));
    }
    for set in sets {
        for (joint, chans) in objects(set) {
            for (_, keys) in objects(Some(chans)) {
                let Some(keys) = keys.as_array().filter(|k| !k.is_empty()) else {
                    continue;
                };
                named.insert(joint.clone());
                for k in keys {
                    let k = k.as_array().map_or(&[][..], Vec::as_slice);
                    key(joint, number(k.first()), curve_kind(k), true);
                }
            }
        }
    }
    for (piece, keys) in objects(m.get("colors")) {
        for k in keys.as_array().into_iter().flatten() {
            let k = k.as_array().map_or(&[][..], Vec::as_slice);
            key(
                &format!("color:{piece}"),
                number(k.first()),
                curve_kind(k),
                true,
            );
        }
    }
    for k in m
        .get("order")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        key("order", at_of(k), Seg::Stepped, true);
    }

    let mut gaps = [0usize; 6];
    let (mut linear, mut stepped, mut bezier) = (0usize, 0usize, 0usize);
    let mut all: Vec<f64> = Vec::new();
    let mut keys = 0;
    for m in lines.values() {
        keys += m.len();
        let frames: Vec<(&i64, &Seg)> = m.iter().collect();
        for w in frames.windows(2) {
            let g = (w[1].0 - w[0].0) as f64;
            gaps[gap_bucket(g)] += 1;
            all.push(g);
            match w[0].1 {
                Seg::Linear => linear += 1,
                Seg::Stepped => stepped += 1,
                Seg::Bezier => bezier += 1,
            }
        }
    }
    let total = match linear + stepped + bezier {
        0 => 1.0,
        n => n as f64,
    };
    all.sort_by(f64::total_cmp);
    let frames = m.get("length").and_then(Value::as_f64).unwrap_or(0.0);
    let length = frames / fps;
    MoveMeasure {
        name: name.to_owned(),
        length,
        frames,
        joints_moved: named.len(),
        timelines: lines.len(),
        keys,
        keys_per_second: if length > 0.0 {
            keys as f64 / length
        } else {
            keys as f64
        },
        gaps,
        curves: Curves {
            linear: linear as f64 / total,
            stepped: stepped as f64 / total,
            bezier: bezier as f64 / total,
        },
        median_gap: all.get(all.len() >> 1).copied().unwrap_or(0.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn measures_hand_keying_like_the_reference_skill() {
        // A master keys the arm every 2–3 frames, linear with a few holds.
        let mut keys = Vec::new();
        let (mut f, mut i) = (0, 0);
        while f <= 40 {
            keys.push(if i % 8 == 7 {
                json!([f, (i % 3) * 5, "step"])
            } else {
                json!([f, (i % 3) * 5])
            });
            f += if i % 2 == 1 { 2 } else { 3 };
            i += 1;
        }
        let m = measure_move(
            "skill",
            &json!({
                "kind": "action", "fps": 30, "length": 40,
                "poses": [
                    { "at": 0, "role": "ready" },
                    { "at": 9, "role": "contact", "spacing": "linear", "hand.r": { "rotate": 20 } },
                    { "at": 40, "role": "settle", "spacing": "linear" }
                ],
                "curves": { "elbow.r": { "rotate": keys }, "shoulder.r": { "rotate": keys } }
            }),
        );
        assert!(m.median_gap <= 3.0);
        assert!(m.curves.linear > 0.7);
        assert!(m.curves.stepped > 0.05);
        assert!(m.keys_per_second > 20.0);
    }
}
