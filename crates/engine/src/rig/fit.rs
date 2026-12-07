//! Fit (doc 19, Body), the Rust home of `fitBody` from `runtime/src/core/rig/fit.ts`: a
//! template's joint dots placed on layered parts (every PNG on one shared canvas, in place),
//! estimated from where the parts overlap, then dragged in the Body tab. Parts go to joints by
//! name, draw order comes from a reference picture when there is one, long parts the template
//! names become dangles, and bendy pieces are meshed ([`mesh::remesh`]).
//!
//! Templates and bodies are JSON so fields this file doesn't know survive.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::many_single_char_names,
    // Halves and joint names as the TypeScript fit wrote them (parity), not file names.
    clippy::manual_midpoint,
    clippy::case_sensitive_file_extension_comparisons
)]

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value, json};

use super::dangles::dangle_line;
use super::geom::{Pt, hypot, js_round, opaque_box};
use super::mesh::{self, num};
use super::png::Bitmap;

/// One part picture: its file stem (`torso`, `hand_f--fist`), its path relative to the
/// character folder (`parts/torso.png`) and the picture.
#[derive(Debug, Clone)]
pub struct PartImage {
    pub name: String,
    pub path: String,
    pub bitmap: Bitmap,
}

const LOOK: &str = "--";

/// `hand_f--fist` → base `hand_f`, look `fist`.
#[must_use]
pub fn split_part_name(name: &str) -> (&str, Option<&str>) {
    match name.find(LOOK) {
        Some(i) => (&name[..i], Some(&name[i + LOOK.len()..])),
        None => (name, None),
    }
}

static NOT_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9_.]+").unwrap());
static LEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[^a-z]+").unwrap());
static TRAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"_+$").unwrap());

/// A valid piece or look name from a file stem.
#[must_use]
pub fn clean_name(name: &str) -> String {
    let s = name.to_lowercase();
    let s = NOT_NAME.replace_all(&s, "_");
    let s = LEAD.replace(&s, "");
    let s = TRAIL.replace(&s, "");
    if s.is_empty() {
        "part".into()
    } else {
        s.into_owned()
    }
}

static SIDES: LazyLock<[(Regex, char); 4]> = LazyLock::new(|| {
    [
        (
            Regex::new(r"(?:^|[_.-])(f|r|front|near|right)$").unwrap(),
            'r',
        ),
        (Regex::new(r"(?:^|[_.-])(b|l|back|far|left)$").unwrap(), 'l'),
        (Regex::new(r"^(front|near|right)[_.-]").unwrap(), 'r'),
        (Regex::new(r"^(back|far|left)[_.-]").unwrap(), 'l'),
    ]
});
static EDGES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[_.-]+|[_.-]+$").unwrap());

/// Which side a part name says: `_f`, `_r`, `front`, `near` are `r` (near); `_b`, `_l`, `back`,
/// `far` are `l`. Returns the side and the name without it.
#[must_use]
pub fn side_of(name: &str) -> (Option<char>, String) {
    let n = name.to_lowercase();
    for (re, side) in SIDES.iter() {
        if re.is_match(&n) {
            let core = re.replace(&n, "");
            return (Some(*side), EDGES.replace_all(&core, "").into_owned());
        }
    }
    (None, n)
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn array<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn pt(v: Option<&Value>) -> Option<Pt> {
    let a = v?.as_array()?;
    Some([a.first()?.as_f64()?, a.get(1)?.as_f64()?])
}

/// Rounds a point to 0.1 px.
fn round(p: Pt) -> Pt {
    [js_round(p[0] * 10.0) / 10.0, js_round(p[1] * 10.0) / 10.0]
}

fn pt_json(p: Pt) -> Value {
    json!([num(p[0]), num(p[1])])
}

/// The joint a part's base name rides on (and the joint it bends to), by the template's rules.
fn rule_for(template: &Value, base: &str) -> Option<(String, Option<String>)> {
    let (side, core) = side_of(base);
    let raw = base.to_lowercase();
    let names: HashSet<&str> = array(template, "joints")
        .iter()
        .filter_map(|j| text(j, "name"))
        .collect();
    let mut best: Option<(String, Option<String>, f64)> = None;
    for rule in array(template, "parts") {
        for m in array(rule, "match").iter().filter_map(Value::as_str) {
            let hit = if m.is_empty() {
                0.1
            } else if raw == m || core == m {
                3.0
            } else if raw.contains(m) {
                1.0 + m.encode_utf16().count() as f64 / 100.0
            } else {
                0.0
            };
            if hit == 0.0 {
                continue;
            }
            let fill = |j: &str| j.replace("{side}", &side.unwrap_or('r').to_string());
            let joint = fill(text(rule, "joint").unwrap_or_default());
            if !names.contains(joint.as_str()) {
                continue;
            }
            let to = text(rule, "to")
                .map(fill)
                .filter(|t| names.contains(t.as_str()));
            if best.as_ref().is_none_or(|b| hit > b.2) {
                best = Some((joint, to, hit));
            }
        }
    }
    best.map(|(j, t, _)| (j, t))
}

/// The template's dangle rule a base name matches: its parent joint and preset.
fn dangle_rule_for<'a>(template: &'a Value, base: &str) -> Option<&'a Value> {
    let raw = base.to_lowercase();
    array(template, "dangles").iter().find(|d| {
        array(d, "match")
            .iter()
            .filter_map(Value::as_str)
            .any(|m| !m.is_empty() && raw.contains(m))
    })
}

/// The joint (and bend-to joint) a part's name says it rides on, or `None` when no rule matches.
#[must_use]
pub fn joint_for_name(template: &Value, name: &str) -> Option<(String, Option<String>)> {
    rule_for(template, split_part_name(name).0)
}

struct Assigned<'a> {
    part: &'a PartImage,
    base: String,
    joint: String,
    to: Option<String>,
    /// Dangle parent and preset.
    dangle: Option<(String, Option<String>)>,
}

/// Parts → joints, by name (`upperarm_f` → `shoulder.r`). Unknown parts ride on the hip.
fn assign<'a>(template: &Value, parts: &'a [PartImage]) -> Vec<Assigned<'a>> {
    let joints = array(template, "joints");
    let fallback = if joints.iter().any(|j| text(j, "name") == Some("hip")) {
        "hip".to_owned()
    } else {
        joints
            .first()
            .and_then(|j| text(j, "name"))
            .unwrap_or("root")
            .to_owned()
    };
    let mut out = Vec::new();
    for part in parts {
        let (base, look) = split_part_name(&part.name);
        if look.is_some() || base == "reference" {
            continue;
        }
        if let Some(d) = dangle_rule_for(template, base) {
            let parent = text(d, "parent").unwrap_or_default().to_owned();
            out.push(Assigned {
                part,
                base: base.to_owned(),
                joint: parent.clone(),
                to: None,
                dangle: Some((parent, text(d, "preset").map(str::to_owned))),
            });
            continue;
        }
        let r = rule_for(template, base);
        out.push(Assigned {
            part,
            base: base.to_owned(),
            joint: r.as_ref().map_or_else(|| fallback.clone(), |r| r.0.clone()),
            to: r.and_then(|r| r.1),
            dangle: None,
        });
    }
    out
}

// ── pixel helpers ─────────────────────────────────────────────────────────

type Box4 = [u32; 4];

fn alpha(b: &Bitmap, x: u32, y: u32) -> u8 {
    b.data
        .get(((y * b.width + x) * 4 + 3) as usize)
        .copied()
        .unwrap_or(0)
}

/// Centroid of pixels opaque in both, or `None` when they don't overlap.
fn overlap_centroid(a: &Bitmap, b: &Bitmap, ba: Box4, bb: Box4) -> Option<Pt> {
    let x0 = ba[0].max(bb[0]);
    let y0 = ba[1].max(bb[1]);
    let x1 = (ba[0] + ba[2]).min(bb[0] + bb[2]);
    let y1 = (ba[1] + ba[3]).min(bb[1] + bb[3]);
    let (mut sx, mut sy, mut n) = (0.0, 0.0, 0u32);
    for y in y0..y1 {
        for x in x0..x1 {
            if alpha(a, x, y) > 100 && alpha(b, x, y) > 100 {
                sx += f64::from(x);
                sy += f64::from(y);
                n += 1;
            }
        }
    }
    (n >= 12).then(|| [sx / f64::from(n), sy / f64::from(n)])
}

/// Opaque pixels of an image, sampled on a grid (for nearest/farthest searches).
fn samples(b: &Bitmap, bx: Box4, step: u32) -> Vec<Pt> {
    let mut out = Vec::new();
    let mut y = bx[1];
    while y < bx[1] + bx[3] {
        let mut x = bx[0];
        while x < bx[0] + bx[2] {
            if alpha(b, x, y) > 100 {
                out.push([f64::from(x), f64::from(y)]);
            }
            x += step;
        }
        y += step;
    }
    out
}

fn closest_pair(a: &[Pt], b: &[Pt]) -> Option<Pt> {
    let mut best = f64::INFINITY;
    let mut mid = None;
    for p in a {
        for q in b {
            let d = (p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2);
            if d < best {
                best = d;
                mid = Some([(p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0]);
            }
        }
    }
    mid
}

fn farthest(pts: &[Pt], from: Pt, towards: Option<Pt>) -> Option<Pt> {
    let mut best = -1.0;
    let mut out = None;
    for &p in pts {
        if let Some(t) = towards
            && (p[0] - from[0]) * t[0] + (p[1] - from[1]) * t[1] < 0.0
        {
            continue;
        }
        let d = (p[0] - from[0]).powi(2) + (p[1] - from[1]).powi(2);
        if d > best {
            best = d;
            out = Some(p);
        }
    }
    out
}

// ── fit ───────────────────────────────────────────────────────────────────

/// Template joints placed in a canvas box (no art: new bodies, and the fallback for any joint).
#[must_use]
pub fn place_template(template: &Value, origin: Pt, height: f64) -> Vec<Value> {
    let place = |p: Pt| round([origin[0] + p[0] * height, origin[1] - p[1] * height]);
    array(template, "joints")
        .iter()
        .map(|j| {
            let mut m = Map::new();
            m.insert("name".into(), json!(text(j, "name").unwrap_or_default()));
            if let Some(p) = text(j, "parent") {
                m.insert("parent".into(), json!(p));
            }
            m.insert(
                "at".into(),
                pt_json(place(pt(j.get("at")).unwrap_or([0.0, 0.0]))),
            );
            if let Some(t) = pt(j.get("tip")) {
                m.insert("tip".into(), pt_json(place(t)));
            }
            if let Some(l) = j.get("limit") {
                m.insert("limit".into(), l.clone());
            }
            Value::Object(m)
        })
        .collect()
}

/// The template's stance at a body height (shifts are in units of height).
#[must_use]
pub fn scaled_stance(template: &Value, height: f64) -> Value {
    let mut out = Map::new();
    if let Some(stance) = template.get("stance").and_then(Value::as_object) {
        for (name, c) in stance {
            let mut m = Map::new();
            if let Some(r) = c.get("rotate") {
                m.insert("rotate".into(), r.clone());
            }
            for k in ["x", "y"] {
                if let Some(v) = c.get(k).and_then(Value::as_f64) {
                    m.insert(k.into(), num(js_round(v * height * 10.0) / 10.0));
                }
            }
            out.insert(name.clone(), Value::Object(m));
        }
    }
    Value::Object(out)
}

static RANKS: LazyLock<Vec<(Regex, f64, f64)>> = LazyLock::new(|| {
    [
        (r"^wing", 0.0, 92.0),
        (r"^tail", 2.0, 2.0),
        (r"^thigh|^leg", 5.0, 30.0),
        (r"^knee", 6.0, 31.0),
        (r"^foot", 7.0, 32.0),
        (r"^shoulder", 10.0, 60.0),
        (r"^elbow", 11.0, 61.0),
        (r"^weapon", 61.5, 61.5),
        (r"^hand", 12.0, 62.0),
        (r"^hip|^seg", 19.0, 19.0),
        (r"^chest", 20.0, 20.0),
        (r"^neck", 25.0, 25.0),
        (r"^head", 40.0, 40.0),
        (r"^jaw", 41.0, 41.0),
    ]
    .into_iter()
    .map(|(re, b, f)| (Regex::new(re).unwrap(), b, f))
    .collect()
});

/// Draw rank when there is no reference picture: far side, body, head, near side.
fn rank(a: &Assigned<'_>) -> f64 {
    let j = a.joint.as_str();
    let far = j.ends_with(".l") || j.ends_with(".bl") || j.ends_with(".fl");
    if let Some((_, preset)) = &a.dangle {
        return if preset.as_deref() == Some("hair") {
            3.0
        } else {
            1.0
        };
    }
    for (re, back, front) in RANKS.iter() {
        if re.is_match(j) {
            return if far { *back } else { *front };
        }
    }
    45.0
}

/// String order like JavaScript's `localeCompare` for file stems: punctuation before digits
/// before letters, letters case-blind first (lower case first on a tie).
fn locale_cmp(a: &str, b: &str) -> Ordering {
    const PUNCT: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    let key = |c: char| -> (u8, u32) {
        if c.is_ascii_digit() {
            (2, u32::from(c))
        } else if c.is_alphabetic() {
            (3, c.to_lowercase().next().map_or(0, u32::from))
        } else if c.is_whitespace() {
            (0, u32::from(c))
        } else {
            (1, PUNCT.find(c).map_or(1000 + u32::from(c), |i| i as u32))
        }
    };
    let primary = a.chars().map(key).cmp(b.chars().map(key));
    primary.then_with(|| {
        a.chars()
            .map(char::is_uppercase)
            .cmp(b.chars().map(char::is_uppercase))
    })
}

/// Draw order from a reference picture: where two parts overlap, the one whose colour matches
/// is in front. Ties and cycles fall back to [`rank`].
fn draw_order(list: &[Assigned<'_>], reference: Option<&Bitmap>, boxes: &[Box4]) -> Vec<usize> {
    let mut under: Vec<HashSet<usize>> = vec![HashSet::new(); list.len()];
    if let Some(r) = reference {
        let px = |img: &Bitmap, o: usize| img.data.get(o).copied().unwrap_or(0);
        for i in 0..list.len() {
            for j in i + 1..list.len() {
                let (ba, bb) = (boxes[i], boxes[j]);
                let x0 = ba[0].max(bb[0]);
                let y0 = ba[1].max(bb[1]);
                let x1 = (ba[0] + ba[2]).min(bb[0] + bb[2]);
                let y1 = (ba[1] + ba[3]).min(bb[1] + bb[3]);
                let (ia, ib) = (&list[i].part.bitmap, &list[j].part.bitmap);
                let (mut va, mut vb) = (0u32, 0u32);
                for y in y0..y1 {
                    for x in x0..x1 {
                        let o = ((y * r.width + x) * 4) as usize;
                        if px(ia, o + 3) < 200 || px(ib, o + 3) < 200 || px(r, o + 3) < 200 {
                            continue;
                        }
                        let (mut da, mut db) = (0i32, 0i32);
                        for k in 0..3 {
                            da += (i32::from(px(ia, o + k)) - i32::from(px(r, o + k))).abs();
                            db += (i32::from(px(ib, o + k)) - i32::from(px(r, o + k))).abs();
                        }
                        if da + 12 < db {
                            va += 1;
                        } else if db + 12 < da {
                            vb += 1;
                        }
                    }
                }
                if va >= 10 && va > vb * 2 {
                    under[i].insert(j);
                } else if vb >= 10 && vb > va * 2 {
                    under[j].insert(i);
                }
            }
        }
    }
    // A part goes once everything under it is placed.
    let mut out = Vec::new();
    let mut left: Vec<usize> = (0..list.len()).collect();
    while !left.is_empty() {
        let ready: Vec<usize> = left
            .iter()
            .copied()
            .filter(|&p| under[p].iter().all(|q| !left.contains(q)))
            .collect();
        let pool = if ready.is_empty() { &left } else { &ready };
        let mut pick = pool[0];
        for &p in &pool[1..] {
            let ord = rank(&list[p])
                .total_cmp(&rank(&list[pick]))
                .then_with(|| locale_cmp(&list[p].base, &list[pick].base));
            if ord == Ordering::Less {
                pick = p;
            }
        }
        out.push(pick);
        left.retain(|&p| p != pick);
    }
    out
}

/// The `at` of a placed joint.
fn at_of(j: &Value) -> Pt {
    pt(j.get("at")).unwrap_or([0.0, 0.0])
}

/// Estimates a body from layered parts (every PNG on one shared canvas, in place). `keep`:
/// joints to leave where they are (the user already dragged them).
#[must_use]
pub fn fit_body(template: &Value, parts: Vec<PartImage>, keep: &[Value]) -> Value {
    let body = fit_unmeshed(template, &parts, keep);
    let mut bitmaps: HashMap<String, Bitmap> = HashMap::new();
    for p in parts {
        bitmaps.insert(p.path, p.bitmap);
    }
    mesh::remesh(&body, &bitmaps)
}

#[allow(clippy::too_many_lines)]
fn fit_unmeshed(template: &Value, parts: &[PartImage], keep: &[Value]) -> Value {
    let tjoints = array(template, "joints");
    let tj = |name: &str| tjoints.iter().find(|t| text(t, "name") == Some(name));
    let first = parts.first().map(|p| &p.bitmap);
    let canvas = [
        first.map_or(1024, |b| b.width),
        first.map_or(1024, |b| b.height),
    ];
    let reference = parts
        .iter()
        .find(|p| split_part_name(&p.name).0 == "reference")
        .map(|p| &p.bitmap);
    let live: Vec<(Assigned<'_>, Box4)> = assign(template, parts)
        .into_iter()
        .filter_map(|a| opaque_box(&a.part.bitmap, 8).map(|b| (a, b)))
        .collect();
    let (live, boxes): (Vec<Assigned<'_>>, Vec<Box4>) = live.into_iter().unzip();
    // Art bounds (dangles excluded: a scarf flying out doesn't make the body taller).
    let (mut x0, mut y0, mut x1, mut y1) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for (a, b) in live.iter().zip(&boxes) {
        if a.dangle.is_some() {
            continue;
        }
        x0 = x0.min(f64::from(b[0]));
        y0 = y0.min(f64::from(b[1]));
        x1 = x1.max(f64::from(b[0] + b[2]));
        y1 = y1.max(f64::from(b[1] + b[3]));
    }
    if !x0.is_finite() {
        x0 = f64::from(canvas[0]) * 0.3;
        x1 = f64::from(canvas[0]) * 0.7;
        y0 = f64::from(canvas[1]) * 0.1;
        y1 = f64::from(canvas[1]) * 0.95;
    }
    let height = (y1 - y0).max(1.0);
    let origin: Pt = [(x0 + x1) / 2.0, y1];
    let mut placed: Vec<Value> = place_template(template, origin, height);
    let index: HashMap<String, usize> = placed
        .iter()
        .enumerate()
        .map(|(i, j)| (text(j, "name").unwrap_or_default().to_owned(), i))
        .collect();
    let on = |joint: &str| -> Vec<usize> {
        (0..live.len())
            .filter(|&i| live[i].dangle.is_none() && live[i].joint == joint)
            .collect()
    };
    let ending = |joint: &str, parent: &str| -> Vec<usize> {
        (0..live.len())
            .filter(|&i| {
                let a = &live[i];
                a.dangle.is_none()
                    && (a.to.as_deref() == Some(joint)
                        || a.to.as_deref() == Some(parent)
                        || a.joint == parent)
            })
            .collect()
    };
    let step = js_round(height / 120.0).max(2.0) as u32;
    let mut sampled: HashMap<usize, Vec<Pt>> = HashMap::new();
    let mut points_of = |i: usize| -> Vec<Pt> {
        sampled
            .entry(i)
            .or_insert_with(|| samples(&live[i].part.bitmap, boxes[i], step))
            .clone()
    };
    // Joints between two parts: their overlap (or where they come closest).
    let mut estimate: Vec<(String, Pt)> = Vec::new();
    let set = |est: &mut Vec<(String, Pt)>, name: &str, p: Pt| {
        if let Some(e) = est.iter_mut().find(|e| e.0 == name) {
            e.1 = p;
        } else {
            est.push((name.to_owned(), p));
        }
    };
    let has = |est: &[(String, Pt)], name: &str| est.iter().any(|e| e.0 == name);
    let get = |est: &[(String, Pt)], name: &str| est.iter().find(|e| e.0 == name).map(|e| e.1);
    for j in tjoints {
        let (Some(name), Some(parent)) = (text(j, "name"), text(j, "parent")) else {
            continue;
        };
        let ends = ending(name, parent);
        let starts = on(name);
        let mut at: Option<Pt> = None;
        for &e in &ends {
            for &s in &starts {
                if e == s {
                    continue;
                }
                if let Some(c) = overlap_centroid(
                    &live[e].part.bitmap,
                    &live[s].part.bitmap,
                    boxes[e],
                    boxes[s],
                ) {
                    at = Some(at.map_or(c, |a| [(a[0] + c[0]) / 2.0, (a[1] + c[1]) / 2.0]));
                }
            }
        }
        if at.is_none()
            && let (Some(&e), Some(&s)) = (ends.first(), starts.first())
        {
            at = closest_pair(&points_of(e), &points_of(s));
        }
        if let Some(at) = at {
            set(&mut estimate, name, at);
        }
    }
    // Hips sit between the two thigh sockets, a little above.
    let has_hip = index.contains_key("hip");
    match (get(&estimate, "thigh.l"), get(&estimate, "thigh.r")) {
        (Some(tl), Some(tr)) if has_hip => set(
            &mut estimate,
            "hip",
            [(tl[0] + tr[0]) / 2.0, tl[1].min(tr[1]) - height * 0.02],
        ),
        (Some(t), None) | (None, Some(t)) if has_hip => {
            set(&mut estimate, "hip", [t[0], t[1] - height * 0.02]);
        }
        _ => {}
    }
    for (name, at) in &estimate {
        if let Some(&i) = index.get(name) {
            placed[i]["at"] = pt_json(round(*at));
        }
    }
    // Joints with no estimate keep their template spot, shifted with their parent's estimate.
    for j in tjoints {
        let (Some(name), Some(parent)) = (text(j, "name"), text(j, "parent")) else {
            continue;
        };
        if has(&estimate, name) || !has(&estimate, parent) {
            continue;
        }
        let (Some(&pi), Some(&mi), Some(tp)) = (index.get(parent), index.get(name), tj(parent))
        else {
            continue;
        };
        let p = at_of(&placed[pi]);
        let (ja, ta) = (
            pt(j.get("at")).unwrap_or([0.0, 0.0]),
            pt(tp.get("at")).unwrap_or([0.0, 0.0]),
        );
        let me = round([
            p[0] + (ja[0] - ta[0]) * height,
            p[1] - (ja[1] - ta[1]) * height,
        ]);
        placed[mi]["at"] = pt_json(me);
        set(&mut estimate, name, me);
    }
    // Tips: the far end of the joint's own part.
    for j in tjoints {
        let Some(name) = text(j, "name") else {
            continue;
        };
        if j.get("tip").is_none() {
            continue;
        }
        let (Some(&mi), Some(&own)) = (index.get(name), on(name).first()) else {
            continue;
        };
        let me = at_of(&placed[mi]);
        let dir = text(j, "parent").and_then(|p| index.get(p)).map(|&pi| {
            let p = at_of(&placed[pi]);
            [me[0] - p[0], me[1] - p[1]]
        });
        if let Some(far) = farthest(&points_of(own), me, dir)
            && let Some(o) = placed[mi].as_object_mut()
        {
            o.insert("tip".into(), pt_json(round(far)));
        }
    }
    // Mid-body joints (chest in a bendy torso): between their neighbours by template proportion.
    for j in tjoints {
        let (Some(name), Some(parent)) = (text(j, "name"), text(j, "parent")) else {
            continue;
        };
        if has(&estimate, name) {
            continue;
        }
        let child = tjoints.iter().find(|c| {
            text(c, "parent") == Some(name) && text(c, "name").is_some_and(|n| has(&estimate, n))
        });
        let (Some(child), Some(tp), Some(&pi), Some(&mi)) =
            (child, tj(parent), index.get(parent), index.get(name))
        else {
            continue;
        };
        let Some(&ci) = text(child, "name").and_then(|n| index.get(n)) else {
            continue;
        };
        let (ca, ta, ja) = (
            pt(child.get("at")).unwrap_or([0.0, 0.0]),
            pt(tp.get("at")).unwrap_or([0.0, 0.0]),
            pt(j.get("at")).unwrap_or([0.0, 0.0]),
        );
        let total = hypot(ca[0] - ta[0], ca[1] - ta[1]);
        let total = if total == 0.0 { 1.0 } else { total };
        let part = hypot(ja[0] - ta[0], ja[1] - ta[1]);
        let t = (part / total).min(1.0);
        let (p, c) = (at_of(&placed[pi]), at_of(&placed[ci]));
        placed[mi]["at"] = pt_json(round([p[0] + (c[0] - p[0]) * t, p[1] + (c[1] - p[1]) * t]));
    }
    let root_name = tjoints
        .first()
        .and_then(|j| text(j, "name"))
        .unwrap_or("root");
    let hip_x = index.get("hip").map(|&i| at_of(&placed[i])[0]);
    let origin = round([hip_x.unwrap_or(origin[0]), y1]);
    if let Some(&ri) = index.get(root_name) {
        placed[ri]["at"] = pt_json(origin);
    }
    for k in keep {
        let Some(&i) = text(k, "name").and_then(|n| index.get(n)) else {
            continue;
        };
        if let Some(at) = k.get("at") {
            placed[i]["at"] = at.clone();
        }
        if let Some(tip) = k.get("tip")
            && let Some(o) = placed[i].as_object_mut()
        {
            o.insert("tip".into(), tip.clone());
        }
    }

    let ordered = draw_order(&live, reference, &boxes);
    let looks_of = |base: &str| -> Map<String, Value> {
        let mut out = Map::new();
        for p in parts {
            let (b, look) = split_part_name(&p.name);
            if let Some(look) = look
                && b == base
            {
                out.insert(clean_name(look), json!(p.path));
            }
        }
        out
    };
    let mut names: HashSet<String> = HashSet::new();
    let mut unique = |n: &str| -> String {
        let mut name = n.to_owned();
        let mut i = 2;
        while names.contains(&name) {
            name = format!("{n}_{i}");
            i += 1;
        }
        names.insert(name.clone());
        name
    };
    let mut pieces: Vec<Value> = Vec::new();
    for &i in &ordered {
        let a = &live[i];
        let mut m = Map::new();
        m.insert("name".into(), json!(unique(&clean_name(&a.base))));
        m.insert("image".into(), json!(a.part.path));
        m.insert("joint".into(), json!(a.joint));
        if let Some(to) = &a.to {
            m.insert("to".into(), json!(to));
        }
        m.insert("box".into(), json!(boxes[i]));
        let looks = looks_of(&a.base);
        if !looks.is_empty() {
            m.insert("looks".into(), Value::Object(looks));
        }
        pieces.push(Value::Object(m));
    }
    let mut dangles: Vec<Value> = Vec::new();
    for (k, &i) in ordered.iter().enumerate() {
        let a = &live[i];
        let Some((parent, preset)) = &a.dangle else {
            continue;
        };
        let Some(&pi) = index.get(parent) else {
            continue;
        };
        let piece = text(&pieces[k], "name").unwrap_or_default().to_owned();
        let points = dangle_line(&a.part.bitmap, boxes[i].map(f64::from), at_of(&placed[pi]));
        let mut d = Map::new();
        d.insert("name".into(), json!(unique(&format!("{piece}_d"))));
        d.insert("parent".into(), json!(parent));
        d.insert(
            "points".into(),
            Value::Array(points.into_iter().map(pt_json).collect()),
        );
        d.insert("joints".into(), json!(3));
        if let Some(p) = preset {
            d.insert("preset".into(), json!(p));
        }
        d.insert("pieces".into(), json!([piece]));
        dangles.push(Value::Object(d));
    }
    json!({
        "template": template.get("id").cloned().unwrap_or(Value::Null),
        "canvas": canvas,
        "origin": pt_json(origin),
        "joints": placed,
        "stance": scaled_stance(template, height),
        "pieces": pieces,
        "dangles": dangles,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn template(id: &str) -> Value {
        crate::anim::library()
            .templates
            .into_iter()
            .find(|t| text(t, "id") == Some(id))
            .unwrap()
    }

    /// A part on a 200×200 canvas: an opaque rectangle.
    fn part(name: &str, x: u32, y: u32, w: u32, h: u32) -> PartImage {
        let mut bitmap = Bitmap::blank(200, 200);
        for py in y..y + h {
            for px in x..x + w {
                let o = ((py * 200 + px) * 4) as usize;
                bitmap.data[o..o + 4].copy_from_slice(&[200, 120, 80, 255]);
            }
        }
        PartImage {
            name: name.into(),
            path: format!("parts/{name}.png"),
            bitmap,
        }
    }

    fn piece<'a>(body: &'a Value, name: &str) -> &'a Value {
        array(body, "pieces")
            .iter()
            .find(|p| text(p, "name") == Some(name))
            .unwrap()
    }

    /// The bodies the TypeScript player's tests stand on (`runtime/src/core/rig/fixtures/`), made
    /// here: a humanoid placed from its template alone, 200 px tall, and a slime fitted on two
    /// rectangles. `MOSIM_WRITE_FIXTURES=1` writes them again after a fit change.
    #[test]
    fn player_test_bodies_match_the_fit() {
        let t = template("humanoid");
        let humanoid = json!({
            "template": "humanoid",
            "canvas": [400, 400],
            "origin": [200, 380],
            "joints": place_template(&t, [200.0, 380.0], 200.0),
            "stance": scaled_stance(&t, 200.0),
            "pieces": [],
        });
        let slime = fit_body(
            &template("blob"),
            vec![part("body", 60, 80, 80, 100), part("face", 80, 100, 40, 20)],
            &[],
        );
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../runtime/src/core/rig/fixtures");
        for (name, body) in [("humanoid", humanoid), ("slime", slime)] {
            let path = dir.join(format!("{name}.body.json"));
            let text = mosim_project::fsutil::format_json(&body);
            if std::env::var_os("MOSIM_WRITE_FIXTURES").is_some() {
                std::fs::create_dir_all(&dir).unwrap();
                std::fs::write(&path, &text).unwrap();
            }
            let stored: Value =
                serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(
                stored, body,
                "{name}.body.json is stale: run with MOSIM_WRITE_FIXTURES=1"
            );
        }
    }

    #[test]
    fn places_joints_on_part_overlaps_and_assigns_parts_by_name() {
        let parts = vec![
            part("torso", 85, 40, 30, 70),
            part("head", 82, 10, 36, 34),
            part("thigh_f", 98, 100, 12, 45),
            part("shin_f", 98, 140, 12, 45),
            part("thigh_b", 88, 100, 12, 45),
            part("shin_b", 88, 140, 12, 45),
            part("hand_f--fist", 120, 90, 10, 10),
        ];
        let body = fit_body(&template("humanoid"), parts, &[]);
        let knee = array(&body, "joints")
            .iter()
            .find(|j| text(j, "name") == Some("knee.r"))
            .unwrap();
        let ky = at_of(knee)[1];
        assert!(ky > 139.0 && ky < 146.0, "{ky}");
        let torso = piece(&body, "torso");
        assert_eq!(torso["joint"], "hip");
        assert_eq!(torso["to"], "chest");
        assert!(torso["mesh"]["vertices"].as_array().unwrap().len() > 6);
        assert_eq!(piece(&body, "thigh_f")["joint"], "thigh.r");
        assert_eq!(piece(&body, "shin_b")["joint"], "knee.l");
        assert_eq!(body["origin"][1], 185);
    }
}
