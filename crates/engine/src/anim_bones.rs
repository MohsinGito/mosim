//! Taking another rig's bones (doc 19): a new character on another character's skeleton, a demo's
//! say, keeping only the bones it names. Natural humanoid motion is hard to invent from numbers, so
//! a character can start from a finished rig with a body like its own and that rig's moves.
//!
//! `bones` lists a rig's bones as a tree, with how much each one moves over the rig's moves and how
//! many pieces hang on it, to pick from. `take` writes the new character: the kept bones (a dropped
//! bone's children hang on the nearest kept bone above), the pieces moved the same way (mesh weights
//! too), and the moves keeping only the kept bones' curves. Everything is scaled so the canvas is
//! `HEIGHT` px tall. `pose.png` is the source's rest pose at that size, the picture to paint the new
//! character over; `parts/` holds the source's pictures until the new character's own replace them
//! under the same names.

// Pixel and canvas maths: sizes and coordinates fit easily in the types they are cast to.
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_possible_wrap,
    clippy::many_single_char_names
)]

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil, schema};
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::characters;
use crate::error::{Error, Result};
use crate::rig::png::{self, Bitmap};

/// Canvas height of a character made by `take` (a 1024x1536 painting fits it).
const HEIGHT: f64 = 1536.0;
/// Narrowest canvas `take` makes: room for the moves around the body.
const MIN_WIDTH: f64 = 1024.0;
/// Body keys `take` carries over; the rest name pieces or bones it may drop (outfits, masks,
/// dangles, points, handles…).
const KEPT_KEYS: [&str; 6] = [
    "template", "canvas", "origin", "joints", "pieces", "hitboxes",
];

/// One bone of a rig, in tree order.
#[derive(Debug, Clone, Serialize)]
pub struct Bone {
    pub name: String,
    pub parent: Option<String>,
    /// Bones above it.
    pub depth: usize,
    /// Pieces on it, or bending with it.
    pub pieces: usize,
    /// Largest turn over any move, degrees.
    pub turn: f64,
    /// Largest move over any move, px.
    pub travel: f64,
    /// Largest stretch or squash over any move (0.5 = half its length).
    pub stretch: f64,
}

/// What `take` made.
#[derive(Debug, Clone, Serialize)]
pub struct Taken {
    pub id: String,
    pub bones: usize,
    pub of: usize,
    pub pieces: usize,
    pub moves: usize,
    pub scale: f64,
    pub canvas: [u32; 2],
    /// Body entries left out (`outfits`, `masks`…).
    pub dropped: Vec<String>,
}

fn dir(project: &Project, id: &str) -> PathBuf {
    project.meta_dir().join("characters").join(id)
}

fn read_json(path: &Path) -> Result<Value> {
    let text = std::fs::read_to_string(path).map_err(|e| mosim_project::Error::io(path, e))?;
    serde_json::from_str(&text).map_err(|e| Error::Invalid(format!("{}: {e}", path.display())))
}

fn source_body(project: &Project, from: &str) -> Result<(PathBuf, Value)> {
    let d = dir(project, from);
    let file = d.join("body.json");
    if !file.is_file() {
        return Err(Error::NotFound(format!(
            "character {from} has no body.json (a demo comes in with `mosim anim demos <id> --add`)"
        )));
    }
    let body = read_json(&file)?;
    Ok((d, body))
}

/// The move files of a character, as `(file name, move)`.
fn moves(d: &Path) -> Vec<(String, Value)> {
    let mut out: Vec<(String, Value)> = std::fs::read_dir(d.join("moves"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".move.json"))
        .filter_map(|e| {
            let v = read_json(&e.path()).ok()?;
            Some((e.file_name().to_string_lossy().into_owned(), v))
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn joints(body: &Value) -> Vec<Value> {
    body.get("joints")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn pieces(body: &Value) -> Vec<Value> {
    body.get("pieces")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

/// Value range of one curve channel (`[[frame, value, …]…]`).
fn range(keys: &Value) -> f64 {
    let vals: Vec<f64> = keys
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|k| k.get(1).and_then(Value::as_f64))
        .collect();
    let lo = vals.iter().copied().fold(f64::INFINITY, f64::min);
    let hi = vals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if vals.is_empty() { 0.0 } else { hi - lo }
}

/// Bones a piece hangs on or bends with.
fn piece_bones(p: &Value) -> HashSet<String> {
    let mut out = HashSet::new();
    if let Some(j) = str_of(p, "joint") {
        out.insert(j.to_owned());
    }
    for mesh in p
        .get("meshes")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        for vw in mesh
            .1
            .get("weights")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            for bw in vw.as_array().into_iter().flatten() {
                if let Some(b) = bw.get(0).and_then(Value::as_str) {
                    out.insert(b.to_owned());
                }
            }
        }
    }
    out
}

/// A rig's bones as a tree, with how much each moves and how many pieces it carries.
pub fn bones(project: &Project, from: &str) -> Result<(Vec<Bone>, usize)> {
    let (d, body) = source_body(project, from)?;
    let all = moves(&d);
    let mut motion: HashMap<String, [f64; 3]> = HashMap::new();
    for (_, m) in &all {
        for layer in m
            .get("layers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            for (joint, ch) in layer
                .get("curves")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
            {
                let e = motion.entry(joint.clone()).or_default();
                let r = |c: &str| ch.get(c).map_or(0.0, range);
                e[0] = e[0].max(r("rotate"));
                e[1] = e[1].max(r("x").max(r("y")));
                e[2] = e[2].max(r("scaleX").max(r("scaleY")));
            }
        }
    }
    let mut carried: HashMap<String, usize> = HashMap::new();
    for p in pieces(&body) {
        for b in piece_bones(&p) {
            *carried.entry(b).or_default() += 1;
        }
    }
    let js = joints(&body);
    let mut kids: HashMap<Option<String>, Vec<String>> = HashMap::new();
    for j in &js {
        if let Some(n) = str_of(j, "name") {
            kids.entry(str_of(j, "parent").map(str::to_owned))
                .or_default()
                .push(n.to_owned());
        }
    }
    let mut out = Vec::new();
    let mut stack: Vec<(String, Option<String>, usize)> = kids
        .get(&None)
        .into_iter()
        .flatten()
        .rev()
        .map(|n| (n.clone(), None, 0))
        .collect();
    while let Some((name, parent, depth)) = stack.pop() {
        for k in kids.get(&Some(name.clone())).into_iter().flatten().rev() {
            stack.push((k.clone(), Some(name.clone()), depth + 1));
        }
        let m = motion.get(&name).copied().unwrap_or_default();
        out.push(Bone {
            pieces: carried.get(&name).copied().unwrap_or(0),
            name,
            parent,
            depth,
            turn: m[0],
            travel: m[1],
            stretch: m[2],
        });
    }
    Ok((out, all.len()))
}

/// Bilinear copy of `src` scaled by `k` and placed at `(ox, oy)` on a `w`×`h` canvas.
fn scaled(src: &Bitmap, k: f64, ox: f64, oy: f64, w: u32, h: u32) -> Bitmap {
    let mut out = Bitmap::blank(w, h);
    // only the area the picture covers
    let (mut x0, mut y0, mut x1, mut y1) = (src.width, src.height, 0, 0);
    for y in 0..src.height {
        for x in 0..src.width {
            if src.alpha((y * src.width + x) as usize) > 0 {
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(x + 1);
                y1 = y1.max(y + 1);
            }
        }
    }
    if x1 <= x0 {
        return out;
    }
    let to = |v: u32, o: f64| f64::from(v) * k + o;
    let clamp = |v: f64, hi: u32| v.max(0.0).min(f64::from(hi)) as u32;
    let (dx0, dy0) = (clamp(to(x0, ox) - 2.0, w), clamp(to(y0, oy) - 2.0, h));
    let (dx1, dy1) = (clamp(to(x1, ox) + 2.0, w), clamp(to(y1, oy) + 2.0, h));
    let px = |x: i64, y: i64| -> [f64; 4] {
        if x < 0 || y < 0 || x >= i64::from(src.width) || y >= i64::from(src.height) {
            return [0.0; 4];
        }
        let i = (y as usize * src.width as usize + x as usize) * 4;
        let a = f64::from(src.data[i + 3]) / 255.0;
        [
            f64::from(src.data[i]) * a,
            f64::from(src.data[i + 1]) * a,
            f64::from(src.data[i + 2]) * a,
            a,
        ]
    };
    for y in dy0..dy1 {
        for x in dx0..dx1 {
            let sx = (f64::from(x) + 0.5 - ox) / k - 0.5;
            let sy = (f64::from(y) + 0.5 - oy) / k - 0.5;
            let (fx, fy) = (sx.floor(), sy.floor());
            let (u, v) = (sx - fx, sy - fy);
            let (ix, iy) = (fx as i64, fy as i64);
            let mut acc = [0.0; 4];
            for (dx, dy, wgt) in [
                (0, 0, (1.0 - u) * (1.0 - v)),
                (1, 0, u * (1.0 - v)),
                (0, 1, (1.0 - u) * v),
                (1, 1, u * v),
            ] {
                let p = px(ix + dx, iy + dy);
                for c in 0..4 {
                    acc[c] += p[c] * wgt;
                }
            }
            if acc[3] <= 0.0 {
                continue;
            }
            let i = (y as usize * w as usize + x as usize) * 4;
            for c in 0..3 {
                out.data[i + c] = (acc[c] / acc[3]).round().clamp(0.0, 255.0) as u8;
            }
            out.data[i + 3] = (acc[3] * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }
    out
}

fn point(v: &Value, k: f64, ox: f64, oy: f64) -> Value {
    match v.as_array().map(Vec::as_slice) {
        Some([x, y, ..]) => {
            let r = |n: f64| (n * 100.0).round() / 100.0;
            json!([
                r(x.as_f64().unwrap_or(0.0) * k + ox),
                r(y.as_f64().unwrap_or(0.0) * k + oy)
            ])
        }
        _ => v.clone(),
    }
}

/// Picture paths a piece uses (its image, its looks, its meshes).
fn piece_images(p: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(i) = str_of(p, "image") {
        out.push(i.to_owned());
    }
    for (_, v) in p
        .get("looks")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        if let Some(i) = v.as_str() {
            out.push(i.to_owned());
        }
    }
    for (k, _) in p
        .get("meshes")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        out.push(k.clone());
    }
    out.sort();
    out.dedup();
    out
}

/// A new character `to` on the bones of `from` named in `keep` (roots always stay).
#[allow(clippy::too_many_lines)] // one pass per file kind: body, pictures, moves
pub fn take(project: &Project, from: &str, keep: &[String], to: &str) -> Result<Taken> {
    if !mosim_project::content::is_valid_id(to) {
        return Err(Error::Invalid(format!(
            "{to:?} is not a valid character id"
        )));
    }
    let out_dir = dir(project, to);
    if out_dir.exists() {
        return Err(Error::Invalid(format!("character {to} already exists")));
    }
    let (src_dir, body) = source_body(project, from)?;
    let js = joints(&body);
    let parent: HashMap<String, Option<String>> = js
        .iter()
        .filter_map(|j| {
            Some((
                str_of(j, "name")?.to_owned(),
                str_of(j, "parent").map(str::to_owned),
            ))
        })
        .collect();
    let mut kept: HashSet<String> = HashSet::new();
    for k in keep {
        if !parent.contains_key(k) {
            return Err(Error::NotFound(format!("{from} has no bone {k}")));
        }
        kept.insert(k.clone());
    }
    kept.extend(
        parent
            .iter()
            .filter(|(_, p)| p.is_none())
            .map(|(n, _)| n.clone()),
    );
    let up = |name: &str| -> String {
        let mut n = name.to_owned();
        while !kept.contains(&n) {
            match parent.get(&n).cloned().flatten() {
                Some(p) => n = p,
                None => break,
            }
        }
        n
    };

    let canvas = body.get("canvas").and_then(Value::as_array);
    let cw = canvas
        .and_then(|c| c.first())
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let ch = canvas
        .and_then(|c| c.get(1))
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    if cw <= 0.0 || ch <= 0.0 {
        return Err(Error::Invalid(format!("{from}'s body.json has no canvas")));
    }
    let k = HEIGHT / ch;
    let w = (cw * k).max(MIN_WIDTH).ceil();
    let (ox, oy) = (((w - cw * k) / 2.0).round(), 0.0);
    let (wu, hu) = (w as u32, HEIGHT as u32);

    // body
    let mut out = Map::new();
    let mut dropped = Vec::new();
    for (key, v) in body.as_object().into_iter().flatten() {
        if KEPT_KEYS.contains(&key.as_str()) {
            out.insert(key.clone(), v.clone());
        } else {
            dropped.push(key.clone());
        }
    }
    out.insert("canvas".into(), json!([wu, hu]));
    if let Some(o) = body.get("origin") {
        out.insert("origin".into(), point(o, k, ox, oy));
    }
    let new_joints: Vec<Value> = js
        .iter()
        .filter(|j| str_of(j, "name").is_some_and(|n| kept.contains(n)))
        .map(|j| {
            let mut j = j.clone();
            if let Some(o) = j.as_object_mut() {
                if let Some(p) = o.get("parent").and_then(Value::as_str).map(up) {
                    o.insert("parent".into(), json!(p));
                }
                for key in ["at", "tip"] {
                    if let Some(v) = o.get(key).map(|v| point(v, k, ox, oy)) {
                        o.insert(key.into(), v);
                    }
                }
            }
            j
        })
        .collect();
    out.insert("joints".into(), Value::Array(new_joints.clone()));
    let mut images = Vec::new();
    let new_pieces: Vec<Value> = pieces(&body)
        .into_iter()
        .map(|mut p| {
            images.extend(piece_images(&p));
            if let Some(o) = p.as_object_mut() {
                if let Some(j) = o.get("joint").and_then(Value::as_str).map(up) {
                    o.insert("joint".into(), json!(j));
                }
                for (_, mesh) in o
                    .get_mut("meshes")
                    .and_then(Value::as_object_mut)
                    .into_iter()
                    .flatten()
                {
                    let Some(m) = mesh.as_object_mut() else {
                        continue;
                    };
                    if let Some(vs) = m.get("vertices").and_then(Value::as_array) {
                        let moved: Vec<Value> = vs
                            .chunks(2)
                            .flat_map(|c| {
                                point(&Value::Array(c.to_vec()), k, ox, oy)
                                    .as_array()
                                    .cloned()
                                    .unwrap_or_default()
                            })
                            .collect();
                        m.insert("vertices".into(), Value::Array(moved));
                    }
                    if let Some(ws) = m.get("weights").and_then(Value::as_array) {
                        let merged: Vec<Value> = ws
                            .iter()
                            .map(|vw| {
                                let mut acc: Vec<(String, f64)> = Vec::new();
                                for bw in vw.as_array().into_iter().flatten() {
                                    let b = up(bw.get(0).and_then(Value::as_str).unwrap_or(""));
                                    let x = bw.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                                    match acc.iter_mut().find(|(n, _)| *n == b) {
                                        Some(e) => e.1 += x,
                                        None => acc.push((b, x)),
                                    }
                                }
                                Value::Array(acc.into_iter().map(|(n, x)| json!([n, x])).collect())
                            })
                            .collect();
                        m.insert("weights".into(), Value::Array(merged));
                    }
                }
            }
            p
        })
        .collect();
    let piece_count = new_pieces.len();
    out.insert("pieces".into(), Value::Array(new_pieces));
    if let Some(hb) = body.get("hitboxes").and_then(Value::as_array) {
        let moved: Vec<Value> = hb
            .iter()
            .map(|h| {
                let mut h = h.clone();
                if let Some(o) = h.as_object_mut() {
                    if let Some(j) = o.get("joint").and_then(Value::as_str).map(up) {
                        o.insert("joint".into(), json!(j));
                    }
                    if let Some(poly) = o.get("polygon").and_then(Value::as_array) {
                        let p: Vec<Value> = poly.iter().map(|q| point(q, k, ox, oy)).collect();
                        o.insert("polygon".into(), Value::Array(p));
                    }
                }
                h
            })
            .collect();
        out.insert("hitboxes".into(), Value::Array(moved));
    }
    let new_body = Value::Object(out);
    if let Some(issue) = schema::validate("body", &new_body).first() {
        return Err(Error::Invalid(format!(
            "body.json: {} {}",
            issue.pointer, issue.message
        )));
    }

    // pictures: the source's at the new size, and its rest pose to paint over
    images.sort();
    images.dedup();
    for rel in &images {
        let src = fsutil::join_inside(&src_dir, rel)?;
        if !src.is_file() {
            continue;
        }
        let dest = fsutil::join_inside(&out_dir, rel)?;
        png::write(&dest, &scaled(&png::read(&src)?, k, ox, oy, wu, hu))?;
    }
    let master = src_dir.join("master.png");
    if master.is_file() {
        png::write(
            &out_dir.join("pose.png"),
            &scaled(&png::read(&master)?, k, ox, oy, wu, hu),
        )?;
    }

    // moves: the kept bones' curves, moves in px at the new size
    let all = moves(&src_dir);
    let moves_dir = out_dir.join("moves");
    std::fs::create_dir_all(&moves_dir).map_err(|e| mosim_project::Error::io(&moves_dir, e))?;
    for (file, mut m) in all.clone() {
        for layer in m
            .get_mut("layers")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            let Some(curves) = layer.get_mut("curves").and_then(Value::as_object_mut) else {
                continue;
            };
            curves.retain(|j, _| kept.contains(j));
            for (_, chs) in curves.iter_mut() {
                for c in ["x", "y"] {
                    for key in chs
                        .get_mut(c)
                        .and_then(Value::as_array_mut)
                        .into_iter()
                        .flatten()
                    {
                        if let Some(v) = key.get(1).and_then(Value::as_f64) {
                            key[1] = json!((v * k * 1000.0).round() / 1000.0);
                        }
                    }
                }
            }
        }
        fsutil::write_atomic(&moves_dir.join(&file), fsutil::format_json(&m).as_bytes())?;
    }
    fsutil::write_atomic(
        &out_dir.join("body.json"),
        fsutil::format_json(&new_body).as_bytes(),
    )?;
    let character = json!({ "id": to, "dim": "rig", "source": "body.json", "use": "character" });
    characters::save(project, to, &character)?;
    dropped.sort();
    Ok(Taken {
        id: to.to_owned(),
        bones: new_joints.len(),
        of: js.len(),
        pieces: piece_count,
        moves: all.len(),
        scale: (k * 100.0).round() / 100.0,
        canvas: [wu, hu],
        dropped,
    })
}
