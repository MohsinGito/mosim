//! Dangles from parts (doc 20, C4; doc 19, engine split): long, thin pieces hanging off the trunk,
//! head, wings or tail (hair strands, sashes, skirt panels, tails, ribbons, wing membranes) are
//! found from their shape, whatever they are called. A centre line becomes a chain and the chain
//! gets a preset by size. Suggestions only: the agent looks at one render with the chains drawn
//! before `--apply`. Pieces looked at and left out are listed with the reason.
//!
//! Bodies are read as JSON so fields this file doesn't know survive.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]

use std::collections::{HashMap, HashSet};
use std::hash::BuildHasher;

use serde::Serialize;
use serde_json::{Value, json};

use super::geom::{self, Pt, hypot, js_round};
use super::mesh::{num, resample};
use super::png::Bitmap;

/// Joints that carry hanging things; limbs never dangle.
const TRUNK: [&str; 7] = ["root", "hip", "chest", "neck", "head", "body", "spine"];

/// One suggested dangle and why.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Suggestion {
    /// The `body.json` dangle to add.
    pub dangle: Value,
    /// Length / width of the shape.
    pub elongation: f64,
    /// Length as a share of body height.
    pub length: f64,
    pub why: String,
}

/// A piece that was looked at and left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Skipped {
    pub piece: String,
    pub why: String,
}

/// Suggestions and the pieces left out.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Dangles {
    pub suggestions: Vec<Suggestion>,
    pub skipped: Vec<Skipped>,
}

/// Which pieces are looked at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Options {
    /// Also pieces with `to` (they bend over two joints, but a wing on `wing.l → wing.l2` is long
    /// and thin too), and pieces on wing and tail joints. Off only reproduces the first version.
    pub bendy: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self { bendy: true }
    }
}

/// Whether a joint carries hanging things.
fn carries(joint: &str, bendy: bool) -> bool {
    if TRUNK.contains(&joint) {
        return true;
    }
    let j = joint.to_ascii_lowercase();
    bendy && (j.contains("wing") || j.contains("tail"))
}

/// Alpha at `(x, y)` read the way the TypeScript builder indexes pixels (a row-overflowing `x`
/// reads the next row; anything off the picture is clear).
fn alpha_at(img: &Bitmap, x: f64, y: f64) -> u8 {
    let i = (y * f64::from(img.width) + x) * 4.0 + 3.0;
    if i < 0.0 || i.fract() != 0.0 || i >= img.data.len() as f64 {
        return 0;
    }
    img.data[i as usize]
}

/// Principal axes of the opaque pixels: length and width (2σ each way).
fn shape_of(img: &Bitmap, bx: [f64; 4]) -> Option<(f64, f64)> {
    let step = js_round(bx[2].max(bx[3]) / 120.0).max(1.0);
    let (mut n, mut mx, mut my) = (0.0, 0.0, 0.0);
    let mut pts: Vec<Pt> = Vec::new();
    let mut y = bx[1];
    while y < bx[1] + bx[3] {
        let mut x = bx[0];
        while x < bx[0] + bx[2] {
            if alpha_at(img, x, y) >= 64 {
                pts.push([x, y]);
                mx += x;
                my += y;
                n += 1.0;
            }
            x += step;
        }
        y += step;
    }
    if n < 8.0 {
        return None;
    }
    mx /= n;
    my /= n;
    let (mut sxx, mut syy, mut sxy) = (0.0, 0.0, 0.0);
    for [x, y] in &pts {
        sxx += (x - mx).powi(2);
        syy += (y - my).powi(2);
        sxy += (x - mx) * (y - my);
    }
    sxx /= n;
    syy /= n;
    sxy /= n;
    let tr = sxx + syy;
    let det = sxx * syy - sxy * sxy;
    let root = (tr * tr / 4.0 - det).max(0.0).sqrt();
    let l1 = tr / 2.0 + root;
    let l2 = tr / 2.0 - root;
    Some((4.0 * l1.sqrt(), 4.0 * l2.max(1e-6).sqrt()))
}

fn preset_for(joint: &str, elongation: f64, width: f64, height: f64) -> &'static str {
    if joint == "head" {
        return if elongation > 4.0 { "hair" } else { "ribbon" };
    }
    if width > height * 0.12 {
        return "cloth";
    }
    if elongation > 5.0 { "ribbon" } else { "tail" }
}

/// The middle line of a long shape from its end nearest `from`: six bands by distance, each
/// band's mean point (0.1 px).
#[must_use]
pub fn dangle_line(img: &Bitmap, bx: [f64; 4], from: Pt) -> Vec<Pt> {
    let step = js_round(bx[2].max(bx[3]) / 80.0).max(2.0);
    let mut pts: Vec<Pt> = Vec::new();
    let mut y = bx[1];
    while y < bx[1] + bx[3] {
        let mut x = bx[0];
        while x < bx[0] + bx[2] {
            if alpha_at(img, x, y) > 100 {
                pts.push([x, y]);
            }
            x += step;
        }
        y += step;
    }
    if pts.len() < 2 {
        return vec![from, [from[0], from[1] + 20.0]];
    }
    let mut start = pts[0];
    let mut best = f64::INFINITY;
    for &p in &pts {
        let d = (p[0] - from[0]).powi(2) + (p[1] - from[1]).powi(2);
        if d < best {
            best = d;
            start = p;
        }
    }
    let dist: Vec<f64> = pts
        .iter()
        .map(|p| hypot(p[0] - start[0], p[1] - start[1]))
        .collect();
    let far = dist.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mut line = vec![start];
    let bands = 6.0;
    for k in 1..=6 {
        let k = f64::from(k);
        let lo = (far * (k - 0.5)) / bands;
        let hi = (far * (k + 0.5)) / bands;
        let (mut sx, mut sy, mut n) = (0.0, 0.0, 0.0);
        for (p, &d) in pts.iter().zip(&dist) {
            if d >= lo && d < hi {
                sx += p[0];
                sy += p[1];
                n += 1.0;
            }
        }
        if n > 0.0 {
            line.push([sx / n, sy / n]);
        }
    }
    line.into_iter()
        .map(|p| [js_round(p[0] * 10.0) / 10.0, js_round(p[1] * 10.0) / 10.0])
        .collect()
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn pt(v: Option<&Value>) -> Option<Pt> {
    let a = v?.as_array()?;
    Some([a.first()?.as_f64()?, a.get(1)?.as_f64()?])
}

fn array<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Body height in rig pixels: the highest joint origin or tip in the drawn pose (as the
/// TypeScript `buildBody` measures it).
#[must_use]
pub fn body_height(body: &Value) -> f64 {
    let canvas = pt(body.get("canvas")).unwrap_or([1024.0, 1024.0]);
    let oy = pt(body.get("origin")).map_or(canvas[1], |o| o[1]);
    // Every joint (own, then the dangles'): name, parent, at, tip.
    let mut list: Vec<(String, Option<String>, Pt, Option<Pt>)> = Vec::new();
    for j in array(body, "joints") {
        list.push((
            text(j, "name").unwrap_or_default().to_owned(),
            text(j, "parent").map(str::to_owned),
            pt(j.get("at")).unwrap_or([0.0, 0.0]),
            pt(j.get("tip")),
        ));
    }
    let mut dangle_joints: HashSet<String> = HashSet::new();
    for d in array(body, "dangles") {
        let points: Vec<Pt> = array(d, "points")
            .iter()
            .filter_map(|p| pt(Some(p)))
            .collect();
        let n = d.get("joints").and_then(Value::as_u64).unwrap_or(3) as usize;
        let name = text(d, "name").unwrap_or_default();
        let names: Vec<String> = (1..=n).map(|i| format!("{name}.{i}")).collect();
        dangle_joints.extend(names.iter().cloned());
        if points.len() < 2 {
            continue;
        }
        let pts = resample(&points, names.len());
        for (k, jn) in names.iter().enumerate() {
            let parent = if k == 0 {
                text(d, "parent").map(str::to_owned)
            } else {
                Some(names[k - 1].clone())
            };
            let tip = (k == names.len() - 1).then(|| pts.get(k + 1).copied().unwrap_or([0.0, 0.0]));
            list.push((
                jn.clone(),
                parent,
                pts.get(k).copied().unwrap_or([0.0, 0.0]),
                tip,
            ));
        }
    }
    let deg = 180.0 / std::f64::consts::PI;
    let rad = std::f64::consts::PI / 180.0;
    let index = |name: &str| list.iter().rposition(|j| j.0 == name);
    let mut angles: Vec<f64> = Vec::with_capacity(list.len());
    let mut height = 0.0f64;
    for (i, (name, parent, at, tip)) in list.iter().enumerate() {
        let at_y = oy - at[1];
        let child = list
            .iter()
            .find(|c| c.1.as_deref() == Some(name.as_str()) && !dangle_joints.contains(&c.0));
        let target = tip.or_else(|| child.map(|c| c.2));
        let parent_index = parent.as_deref().and_then(index);
        let mut angle;
        let mut length = 0.0;
        match target {
            Some(t) if hypot(t[0] - at[0], (oy - t[1]) - at_y) > 1e-3 => {
                let (dx, dy) = (t[0] - at[0], (oy - t[1]) - at_y);
                angle = dy.atan2(dx) * deg;
                length = hypot(dx, dy);
            }
            _ => {
                angle = parent_index
                    .and_then(|p| angles.get(p).copied())
                    .unwrap_or(0.0);
            }
        }
        if i == 0 && parent.is_none() {
            angle = 0.0;
        }
        angles.push(angle);
        let tip_y = at_y + (angle * rad).sin() * length;
        height = height.max(at_y).max(tip_y);
    }
    height.max(1.0)
}

#[allow(clippy::too_many_lines)]
/// Long, thin pieces on the trunk, head, wings or tail that no dangle moves yet. `images`: the
/// pictures by the piece's `image` path.
#[must_use]
pub fn suggest<S: BuildHasher>(
    body: &Value,
    images: &HashMap<String, Bitmap, S>,
    options: Options,
) -> Dangles {
    let height = body_height(body);
    let dangles = array(body, "dangles");
    let taken: HashSet<&str> = dangles
        .iter()
        .flat_map(|d| array(d, "pieces"))
        .filter_map(Value::as_str)
        .collect();
    let mut names: HashSet<String> = dangles
        .iter()
        .filter_map(|d| text(d, "name").map(str::to_owned))
        .collect();
    let mut out = Dangles::default();
    let r1 = |x: f64| js_round(x * 10.0) / 10.0;
    for p in array(body, "pieces") {
        let name = text(p, "name").unwrap_or_default();
        let joint = text(p, "joint").unwrap_or_default();
        let to = text(p, "to").filter(|t| !t.is_empty());
        let hidden = p.get("hidden").and_then(Value::as_bool).unwrap_or(false);
        let mut skip = |why: String| {
            if options.bendy {
                out.skipped.push(Skipped {
                    piece: name.to_owned(),
                    why,
                });
            }
        };
        if taken.contains(name) || hidden {
            continue;
        }
        if to.is_some() && !options.bendy {
            continue;
        }
        let on_carrier = carries(joint, options.bendy);
        let Some(img) = text(p, "image").and_then(|i| images.get(i)) else {
            if on_carrier {
                skip(format!("{name}: no picture"));
            }
            continue;
        };
        let bx = p
            .get("box")
            .and_then(|b| serde_json::from_value::<[f64; 4]>(b.clone()).ok())
            .or_else(|| geom::opaque_box(img, 8).map(|b| b.map(f64::from)));
        let Some(bx) = bx else {
            continue;
        };
        let Some((length, width)) = shape_of(img, bx) else {
            continue;
        };
        let elongation = length / width;
        let share = length / height;
        let thin = elongation >= 2.2 && share >= 0.12;
        let numbers = format!(
            "{}× longer than wide, {}% of the body",
            r1(elongation),
            js_round(share * 100.0)
        );
        if !on_carrier {
            // Only long, thin limbs are worth naming: they look like dangles and aren't.
            if thin {
                skip(format!(
                    "{name}: {numbers}, but {joint} is a limb (only trunk, head, wing and tail joints dangle)"
                ));
            }
            continue;
        }
        if !thin {
            skip(format!("{name}: {numbers} (a dangle needs 2.2× and 12%)"));
            continue;
        }
        let Some(parent) = array(body, "joints")
            .iter()
            .find(|j| text(j, "name") == Some(joint))
        else {
            continue;
        };
        let parent_at = pt(parent.get("at")).unwrap_or([0.0, 0.0]);
        let points = dangle_line(img, bx, parent_at);
        // A shape that runs away from its joint hangs; one centred on it is the trunk itself.
        let first = points.first().copied().unwrap_or(parent_at);
        let last = points.last().copied().unwrap_or(first);
        if hypot(last[0] - first[0], last[1] - first[1]) < length * 0.5 {
            skip(format!(
                "{name}: centred on {joint}, not hanging off it (part of the body)"
            ));
            continue;
        }
        let mut dname = format!("{name}_d");
        let mut i = 2;
        while names.contains(&dname) {
            dname = format!("{name}_d{i}");
            i += 1;
        }
        names.insert(dname.clone());
        let joints = js_round(share / 0.08).clamp(2.0, 6.0) as u32;
        let preset = preset_for(joint, elongation, width, height);
        let bends = to.map_or(String::new(), |t| format!(" (bends {joint} → {t} today)"));
        out.suggestions.push(Suggestion {
            dangle: json!({
                "name": dname,
                "parent": joint,
                "points": points.iter().map(|p| json!([num(p[0]), num(p[1])])).collect::<Vec<_>>(),
                "joints": joints,
                "preset": preset,
                "pieces": [name],
            }),
            elongation: r1(elongation),
            length: js_round(share * 100.0) / 100.0,
            why: format!("{name}: {numbers}, hangs off {joint}{bends} → {joints}-joint {preset}"),
        });
    }
    out
}

/// The body with the suggestions added.
#[must_use]
pub fn with_dangles(body: &Value, list: &[Suggestion]) -> Value {
    let mut next = body.as_object().cloned().unwrap_or_default();
    let mut all: Vec<Value> = array(body, "dangles").to_vec();
    all.extend(list.iter().map(|s| s.dangle.clone()));
    next.insert("dangles".into(), Value::Array(all));
    Value::Object(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tall thin strip (a ribbon) with its top at `top`.
    fn strip(w: u32, h: u32, x0: u32, x1: u32, y0: u32, y1: u32) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for y in y0..y1 {
            for x in x0..x1 {
                img.data[((y * w + x) * 4 + 3) as usize] = 255;
            }
        }
        img
    }

    #[allow(clippy::needless_pass_by_value)]
    fn body(pieces: Value) -> Value {
        json!({
            "template": "flyer",
            "canvas": [400, 400],
            "joints": [
                { "name": "hip", "at": [200, 300] },
                { "name": "chest", "parent": "hip", "at": [200, 200] },
                { "name": "head", "parent": "chest", "at": [200, 100], "tip": [200, 20] },
                { "name": "wing.l", "parent": "chest", "at": [210, 200] },
                { "name": "wing.l2", "parent": "wing.l", "at": [300, 200], "tip": [390, 200] },
                { "name": "arm.r", "parent": "chest", "at": [190, 200], "tip": [190, 380] }
            ],
            "pieces": pieces
        })
    }

    #[test]
    fn a_strand_on_the_head_is_hair_and_the_trunk_is_left_alone() {
        // Hair strand hanging 90 px down from the head; a torso box on the hip.
        let strand = strip(400, 400, 196, 204, 100, 190);
        let torso = strip(400, 400, 180, 220, 150, 230);
        let images = HashMap::from([
            ("strand.png".to_owned(), strand),
            ("torso.png".to_owned(), torso),
        ]);
        let b = body(json!([
            { "name": "strand", "image": "strand.png", "joint": "head" },
            { "name": "torso", "image": "torso.png", "joint": "hip", "to": "chest" }
        ]));
        let r = suggest(&b, &images, Options::default());
        assert_eq!(r.suggestions.len(), 1, "{r:?}");
        let d = &r.suggestions[0].dangle;
        assert_eq!(d["pieces"], json!(["strand"]));
        assert_eq!(d["parent"], "head");
        assert_eq!(d["preset"], "hair");
        assert!(d["joints"].as_u64().unwrap() >= 2);
        // The chain starts at the head end and runs down.
        let pts = d["points"].as_array().unwrap();
        let (y0, y1) = (
            pts[0][1].as_f64().unwrap(),
            pts.last().unwrap()[1].as_f64().unwrap(),
        );
        assert!(y1 - y0 > 50.0);
    }
}
