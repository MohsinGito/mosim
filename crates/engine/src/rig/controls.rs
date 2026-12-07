//! Rig controls (doc 19, engine split): what a body adds beyond joints and pieces. Shape keys
//! (offsets worked out from a description), handles, follows, points, hit shapes (traced from
//! piece pictures), masks and mix times, plus the checks that judge them. The player
//! (`runtime/src/core/rig/body.ts`) turns them into rig data; nothing here poses a rig.
//!
//! Bodies are edited as JSON so fields this file doesn't know survive.

#![allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::many_single_char_names
)]

use std::collections::HashMap;
use std::hash::BuildHasher;

use serde_json::{Map, Value, json};

use super::geom::{self, Pt};
use super::mesh::num;
use super::png::Bitmap;

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn point(v: Option<&Value>) -> Option<Pt> {
    let a = v?.as_array()?;
    Some([a.first()?.as_f64()?, a.get(1)?.as_f64()?])
}

fn array<'a>(body: &'a Value, key: &str) -> &'a [Value] {
    body.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Joint names (the body's own and its dangles').
fn joint_names(body: &Value) -> Vec<String> {
    let mut out: Vec<String> = array(body, "joints")
        .iter()
        .filter_map(|j| text(j, "name").map(str::to_owned))
        .collect();
    for d in array(body, "dangles") {
        let Some(name) = text(d, "name") else {
            continue;
        };
        let n = d.get("joints").and_then(Value::as_u64).unwrap_or(3);
        out.extend((1..=n).map(|i| format!("{name}.{i}")));
    }
    for h in array(body, "handles") {
        if h.get("live").and_then(Value::as_bool) == Some(true)
            && let Some(name) = text(h, "name")
        {
            out.push(format!("{name}.aim"));
        }
    }
    out
}

fn joint_at(body: &Value, name: &str) -> Option<Pt> {
    array(body, "joints")
        .iter()
        .find(|j| text(j, "name") == Some(name))
        .and_then(|j| point(j.get("at")))
}

fn parent_of<'a>(body: &'a Value, name: &str) -> Option<&'a str> {
    array(body, "joints")
        .iter()
        .find(|j| text(j, "name") == Some(name))
        .and_then(|j| text(j, "parent"))
}

// ── shape keys ────────────────────────────────────────────────────────────

/// Offsets (x, y per vertex, canvas px) a shape description makes on mesh `vertices`.
#[must_use]
pub fn shape_offsets(body: &Value, shape: &Value, vertices: &[f64]) -> Vec<f64> {
    let count = vertices.len() / 2;
    let mut out = vec![0.0; count * 2];
    let at = |v: usize| [vertices[v * 2], vertices[v * 2 + 1]];
    if let Some([cx, cy, r, amount]) = shape.get("bulge").and_then(|b| {
        let a = b.as_array()?;
        Some([
            a.first()?.as_f64()?,
            a.get(1)?.as_f64()?,
            a.get(2)?.as_f64()?,
            a.get(3)?.as_f64()?,
        ])
    }) {
        for v in 0..count {
            let [x, y] = at(v);
            let (dx, dy) = (x - cx, y - cy);
            let d = geom::hypot(dx, dy);
            if r <= 0.0 || d >= r || d < 1e-6 {
                continue;
            }
            let f = (1.0 - (d / r).powi(2)).powi(2);
            out[v * 2] += dx / d * amount * f;
            out[v * 2 + 1] += dy / d * amount * f;
        }
    }
    if let Some(pull) = shape.get("pull")
        && let Some(target) = text(pull, "joint").and_then(|j| joint_at(body, j))
    {
        let amount = pull.get("amount").and_then(Value::as_f64).unwrap_or(0.0);
        let radius = pull.get("radius").and_then(Value::as_f64);
        for v in 0..count {
            let [x, y] = at(v);
            let (dx, dy) = (target[0] - x, target[1] - y);
            let f = radius.map_or(1.0, |r| {
                let u = (geom::hypot(dx, dy) / r.max(1e-6)).min(1.0);
                (1.0 - u * u).powi(2)
            });
            out[v * 2] += dx * amount * f;
            out[v * 2 + 1] += dy * amount * f;
        }
    }
    if let Some(squash) = shape.get("squash") {
        let angle = squash
            .get("angle")
            .and_then(Value::as_f64)
            .unwrap_or(90.0)
            .to_radians();
        let amount = squash.get("amount").and_then(Value::as_f64).unwrap_or(0.0);
        let centre = point(squash.get("at")).unwrap_or_else(|| {
            let n = count.max(1) as f64;
            let sx: f64 = (0..count).map(|v| at(v)[0]).sum();
            let sy: f64 = (0..count).map(|v| at(v)[1]).sum();
            [sx / n, sy / n]
        });
        // Canvas y runs down, angles turn counter-clockwise on screen.
        let u = [angle.cos(), -angle.sin()];
        let p = [-u[1], u[0]];
        for v in 0..count {
            let [x, y] = at(v);
            let d = [x - centre[0], y - centre[1]];
            let along = d[0] * u[0] + d[1] * u[1];
            let across = d[0] * p[0] + d[1] * p[1];
            // Flatter along the axis, a little wider across it (keeps the volume).
            out[v * 2] += -u[0] * along * amount + p[0] * across * amount * 0.5;
            out[v * 2 + 1] += -u[1] * along * amount + p[1] * across * amount * 0.5;
        }
    }
    out
}

/// Works out `offsets` for every described shape key on meshed pieces (after a remesh the vertex
/// count changes, so this runs on every save). Shapes with only `offsets` keep them while their
/// count still matches the mesh.
#[must_use]
pub fn fill_shapes(body: &Value) -> Value {
    let mut out = body.clone();
    let Some(pieces) = out.get_mut("pieces").and_then(Value::as_array_mut) else {
        return out;
    };
    for piece in pieces.iter_mut() {
        let vertices: Vec<f64> = piece
            .pointer("/mesh/vertices")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default();
        let Some(shapes) = piece.get_mut("shapes").and_then(Value::as_object_mut) else {
            continue;
        };
        for shape in shapes.values_mut() {
            let described = ["bulge", "pull", "squash"]
                .iter()
                .any(|k| shape.get(*k).is_some());
            let Some(obj) = shape.as_object_mut() else {
                continue;
            };
            if described && vertices.len() >= 6 {
                let offsets = shape_offsets(body, &Value::Object(obj.clone()), &vertices);
                obj.insert(
                    "offsets".into(),
                    Value::Array(
                        offsets
                            .into_iter()
                            .map(|v| num((v * 100.0).round() / 100.0))
                            .collect(),
                    ),
                );
            } else if described
                || obj
                    .get("offsets")
                    .and_then(Value::as_array)
                    .is_some_and(|o| o.len() != vertices.len())
            {
                obj.remove("offsets");
            }
        }
    }
    out
}

// ── edits ─────────────────────────────────────────────────────────────────

/// Adds `item` to the body's `key` list, replacing one with the same name.
#[must_use]
pub fn upsert(body: &Value, key: &str, item: Value) -> Value {
    let mut out = body.clone();
    let name = text(&item, "name").map(str::to_owned);
    if let Some(obj) = out.as_object_mut() {
        let list = obj.entry(key).or_insert_with(|| json!([]));
        if let Some(a) = list.as_array_mut() {
            a.retain(|x| name.is_none() || text(x, "name") != name.as_deref());
            a.push(item);
        }
    }
    out
}

/// Removes the named item from the body's `key` list; false when there was none.
#[must_use]
pub fn remove(body: &Value, key: &str, name: &str) -> (Value, bool) {
    let mut out = body.clone();
    let mut hit = false;
    if let Some(a) = out.get_mut(key).and_then(Value::as_array_mut) {
        let before = a.len();
        a.retain(|x| text(x, "name") != Some(name));
        hit = a.len() != before;
        if a.is_empty()
            && let Some(o) = out.as_object_mut()
        {
            o.remove(key);
        }
    }
    (out, hit)
}

/// Sets (or with `None` removes) shape key `name` on `piece`.
#[must_use]
pub fn set_shape(body: &Value, piece: &str, name: &str, shape: Option<Value>) -> Option<Value> {
    let mut out = body.clone();
    let p = out
        .get_mut("pieces")?
        .as_array_mut()?
        .iter_mut()
        .find(|p| text(p, "name") == Some(piece))?;
    let obj = p.as_object_mut()?;
    let shapes = obj.entry("shapes").or_insert_with(|| json!({}));
    let map = shapes.as_object_mut()?;
    match shape {
        Some(s) => {
            map.insert(name.to_owned(), s);
        }
        None => {
            map.remove(name);
        }
    }
    if map.is_empty() {
        obj.remove("shapes");
    }
    Some(fill_shapes(&out))
}

/// A hit shape traced around the union of pieces' pictures (canvas px), or empty when they draw
/// nothing. `bitmaps`: pictures by the piece's `image` path.
#[must_use]
pub fn trace_hitbox<S: BuildHasher>(
    body: &Value,
    pieces: &[String],
    bitmaps: &HashMap<String, Bitmap, S>,
) -> Vec<Pt> {
    let images: Vec<&Bitmap> = pieces
        .iter()
        .filter_map(|n| {
            array(body, "pieces")
                .iter()
                .find(|p| text(p, "name") == Some(n.as_str()))
                .and_then(|p| text(p, "image"))
                .and_then(|i| bitmaps.get(i))
        })
        .collect();
    let Some(first) = images.first() else {
        return Vec::new();
    };
    let (w, h) = (first.width as usize, first.height as usize);
    let mut m = vec![0u8; w * h];
    for img in &images {
        if img.width as usize != w || img.height as usize != h {
            continue;
        }
        for (i, v) in geom::mask(img, 16, 2).into_iter().enumerate() {
            m[i] |= v;
        }
    }
    // Pieces that don't touch are joined by growing the mask until one blob remains.
    let mut grown = m.clone();
    for _ in 0..20 {
        if geom::largest_blob(&mut grown.clone(), w, h).1 <= 1 {
            break;
        }
        let mut next = grown.clone();
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if grown[i] == 0
                    && ((x > 0 && grown[i - 1] != 0)
                        || (x + 1 < w && grown[i + 1] != 0)
                        || (y > 0 && grown[i - w] != 0)
                        || (y + 1 < h && grown[i + w] != 0))
                {
                    next[i] = 1;
                }
            }
        }
        grown = next;
    }
    if geom::largest_blob(&mut grown, w, h).0 == 0 {
        return Vec::new();
    }
    let size = (w.max(h) as f64 / 128.0).max(2.0);
    geom::simplify(&geom::trace(&grown, w, h), size, f64::INFINITY)
        .into_iter()
        .map(|[x, y]| [x.round(), y.round()])
        .collect()
}

/// Joint names that read as something held (a weapon, a shield, a torch).
const HELD: &[&str] = &[
    "weapon", "sword", "gun", "shield", "staff", "bow", "spear", "axe", "blade", "wand", "club",
    "hammer", "torch", "lantern", "prop", "held",
];

/// The other side's name (`arm.l` ↔ `arm.r`, `wing.l2` ↔ `wing.r2`, `left_ear` ↔ `right_ear`),
/// or None when the name has no side.
fn mirror_name(name: &str) -> Option<String> {
    let parts: Vec<&str> = name.split('.').collect();
    for (i, p) in parts.iter().enumerate() {
        let (side, rest) = p.split_at(p.len().min(1));
        if (side == "l" || side == "r") && rest.chars().all(|c| c.is_ascii_digit()) {
            let mut out: Vec<String> = parts.iter().map(|s| (*s).to_owned()).collect();
            out[i] = format!("{}{rest}", if side == "l" { "r" } else { "l" });
            return Some(out.join("."));
        }
    }
    if name.contains("left") {
        return Some(name.replacen("left", "right", 1));
    }
    name.contains("right")
        .then(|| name.replacen("right", "left", 1))
}

/// Which side a name is on (`Some(true)` right, `Some(false)` left).
fn side_of(name: &str) -> Option<bool> {
    let other = mirror_name(name)?;
    Some(
        name.split('.')
            .any(|p| p.starts_with('r') && p[1..].chars().all(|c| c.is_ascii_digit()))
            || (name.contains("right") && other.contains("left")),
    )
}

/// A joint's drawn direction in canvas degrees (y down), the way the body is built: toward its
/// `tip`, else its first child, else its parent's direction; the first root points along x.
fn drawn_angle(body: &Value, name: &str) -> f64 {
    let joints = array(body, "joints");
    let mut seen = 0;
    let mut at_name = name.to_owned();
    while seen < 64 {
        seen += 1;
        let Some(j) = joints
            .iter()
            .find(|j| text(j, "name") == Some(at_name.as_str()))
        else {
            return 0.0;
        };
        let Some(at) = point(j.get("at")) else {
            return 0.0;
        };
        let target = point(j.get("tip")).or_else(|| {
            joints
                .iter()
                .find(|c| text(c, "parent") == Some(at_name.as_str()))
                .and_then(|c| point(c.get("at")))
        });
        if let Some(t) = target
            && (t[0] - at[0]).hypot(t[1] - at[1]) > 1e-3
        {
            return (t[1] - at[1]).atan2(t[0] - at[0]).to_degrees();
        }
        match text(j, "parent") {
            Some(p) => at_name = p.to_owned(),
            None => return 0.0,
        }
    }
    0.0
}

/// Whether `joint` hangs (at any depth) under `ancestor`.
fn under(body: &Value, joint: &str, ancestor: &str) -> bool {
    let mut at = joint;
    for _ in 0..64 {
        match parent_of(body, at) {
            Some(p) if p == ancestor => return true,
            Some(p) => at = p,
            None => return false,
        }
    }
    false
}

/// Follows worth adding, found from joint names: pupils that should follow one look joint,
/// wheels that turn together, a held item that isn't on a hand, left/right pairs that can copy
/// or mirror each other. Each with why.
#[must_use]
pub fn suggest_follows(body: &Value) -> Vec<(Value, String)> {
    let names = joint_names(body);
    let have: Vec<&str> = array(body, "follows")
        .iter()
        .filter_map(|f| text(f, "name"))
        .collect();
    let mut out = Vec::new();
    let pupils: Vec<&String> = names
        .iter()
        .filter(|n| n.contains("pupil") || n.contains("iris"))
        .collect();
    let look = names
        .iter()
        .find(|n| n.contains("look") || n.contains("gaze"));
    if pupils.len() >= 2 && !have.contains(&"pupils") {
        if let Some(look) = look {
            out.push((
                json!({ "name": "pupils", "joints": pupils, "target": look, "relative": true, "local": true,
                        "mix": { "x": 1, "y": 1 } }),
                format!(
                    "{} pupils move together when {look} is keyed",
                    pupils.len()
                ),
            ));
        } else {
            out.push((
                Value::Null,
                format!(
                    "{} pupils ({}): add a joint named eye.look on the head, then `mosim anim follow add pupils --joints … --target eye.look`",
                    pupils.len(),
                    pupils.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")
                ),
            ));
        }
    }
    let wheels: Vec<&String> = names.iter().filter(|n| n.contains("wheel")).collect();
    if let Some((first, rest)) = wheels.split_first()
        && !rest.is_empty()
        && !have.contains(&"wheels")
    {
        out.push((
            json!({ "name": "wheels", "joints": rest, "target": first, "local": true, "relative": true,
                    "mix": { "rotate": 1 } }),
            format!(
                "{} wheels turn with {first} (key one, the rest follow)",
                rest.len()
            ),
        ));
    }
    let own: Vec<&str> = array(body, "joints")
        .iter()
        .filter_map(|j| text(j, "name"))
        .collect();
    out.extend(held_items(body, &own, &have));
    out.extend(left_right_pairs(body, &own, &have, &pupils));
    out
}

/// A held item on its own joint (not under a hand) stays where it is drawn in the hand.
fn held_items(body: &Value, own: &[&str], have: &[&str]) -> Vec<(Value, String)> {
    let mut out = Vec::new();
    let hands: Vec<&str> = own
        .iter()
        .copied()
        .filter(|n| n.split('.').next() == Some("hand"))
        .collect();
    for prop in own.iter().copied().filter(|n| {
        let head = n.split('.').next().unwrap_or(n);
        HELD.iter().any(|h| head.contains(h))
            && n.rsplit('.').next() != Some("tip")
            && !hands.iter().any(|h| under(body, n, h))
    }) {
        let name = format!("hold.{prop}");
        if have.contains(&name.as_str()) {
            continue;
        }
        let Some(p_at) = joint_at(body, prop) else {
            continue;
        };
        let near = |h: &&str| {
            joint_at(body, h).map_or(f64::INFINITY, |a| (a[0] - p_at[0]).hypot(a[1] - p_at[1]))
        };
        let hand = match side_of(prop) {
            Some(right) => hands
                .iter()
                .find(|h| side_of(h) == Some(right))
                .or_else(|| hands.first()),
            None => hands.iter().min_by(|a, b| near(a).total_cmp(&near(b))),
        };
        let Some(&hand) = hand else {
            out.push((
                Value::Null,
                format!("{prop} looks held, but the body has no hand joint to hold it"),
            ));
            continue;
        };
        let Some(h_at) = joint_at(body, hand) else {
            continue;
        };
        // The item's drawn place and turn in the hand's drawn frame (rig space: y up).
        let ha = -drawn_angle(body, hand).to_radians();
        let (dx, dy) = (p_at[0] - h_at[0], h_at[1] - p_at[1]);
        let x = dx * ha.cos() + dy * ha.sin();
        let y = -dx * ha.sin() + dy * ha.cos();
        let rotate = drawn_angle(body, hand) - drawn_angle(body, prop);
        let round = |v: f64| (v * 100.0).round() / 100.0;
        out.push((
            json!({ "name": name, "joints": [prop], "target": hand,
                    "offset": { "x": round(x), "y": round(y), "rotate": round(rotate) },
                    "mix": { "rotate": 1, "x": 1, "y": 1 } }),
            format!("{prop} stays in {hand} as drawn (a move keys `{name}` to 0 to let go of it)"),
        ));
    }
    out
}

/// Left/right pairs: the left side copies the right's turns, or mirrors them when the two are
/// drawn as mirror images (a front view). Off at setup; a move keys the mix (`follows` in the
/// move) where both sides should move together (wings flapping, a far arm copying the near one),
/// so walks and runs keep moving each side on its own.
fn left_right_pairs(
    body: &Value,
    own: &[&str],
    have: &[&str],
    pupils: &[&String],
) -> Vec<(Value, String)> {
    let mut out = Vec::new();
    for left in own.iter().copied().filter(|n| side_of(n) == Some(false)) {
        let Some(right) = mirror_name(left) else {
            continue;
        };
        if !own.contains(&right.as_str()) || pupils.iter().any(|p| p.as_str() == left) {
            continue;
        }
        let name = format!("pair.{left}");
        if have.contains(&name.as_str()) {
            continue;
        }
        let (la, ra) = (drawn_angle(body, left), drawn_angle(body, &right));
        // Mirror images across a vertical line: one angle is 180° minus the other, and the two
        // stand apart side by side (in a side view the pair overlaps).
        let flip = (la + ra - 180.0).rem_euclid(360.0);
        let apart = match (joint_at(body, left), joint_at(body, &right)) {
            (Some(l), Some(r)) => {
                (l[0] - r[0]).abs() > 4.0 && (l[0] - r[0]).abs() > 2.0 * (l[1] - r[1]).abs()
            }
            _ => false,
        };
        let mirrored = apart && flip.min(360.0 - flip) < 20.0;
        out.push((
            json!({ "name": name, "joints": [left], "target": right, "local": true, "relative": true,
                    "mix": 0 }),
            format!(
                "{left} {} {right}'s turns in moves that key it (`\"follows\": {{ \"{name}\": [[0, {}]] }}`), off otherwise",
                if mirrored { "mirrors" } else { "copies" },
                if mirrored { "-1" } else { "1" }
            ),
        ));
    }
    out
}

// ── paths ─────────────────────────────────────────────────────────────────

/// A path along a long piece's middle line (the line a dangle would follow), with `count` new
/// joints `<name>.1…` laid along it when `joints` is empty. Returns the new body, or why not.
pub fn path_along(
    body: &Value,
    name: &str,
    piece: &str,
    img: &Bitmap,
    joints: &[String],
    count: usize,
) -> Result<Value, String> {
    let p = array(body, "pieces")
        .iter()
        .find(|p| text(p, "name") == Some(piece))
        .ok_or_else(|| format!("the body has no piece {piece}"))?;
    let joint = text(p, "joint").unwrap_or_default().to_owned();
    let from = joint_at(body, &joint).unwrap_or([0.0, 0.0]);
    let bx = geom::opaque_box(img, 8)
        .map(|b| b.map(f64::from))
        .ok_or_else(|| format!("{piece}'s picture is empty"))?;
    let line = super::dangles::dangle_line(img, bx, from);
    if line.len() < 3 {
        return Err(format!("{piece} is too small to run a line through"));
    }
    let mut out = body.clone();
    let along: Vec<String> = if joints.is_empty() {
        let n = count.clamp(1, 32);
        let names: Vec<String> = (1..=n).map(|i| format!("{name}.{i}")).collect();
        let spots = super::mesh::resample(&line, n);
        let list = out
            .get_mut("joints")
            .and_then(Value::as_array_mut)
            .ok_or("the body has no joints")?;
        list.retain(|j| !text(j, "name").is_some_and(|n| names.iter().any(|x| x == n)));
        for (k, n) in names.iter().enumerate() {
            let parent = if k == 0 {
                joint.clone()
            } else {
                names[k - 1].clone()
            };
            let mut j = json!({ "name": n, "parent": parent, "at": spots[k] });
            if k + 1 == names.len() {
                j["tip"] = json!(spots[k + 1]);
            }
            list.push(j);
        }
        names
    } else {
        joints.to_vec()
    };
    let points: Vec<Value> = line.iter().map(|p| json!(p)).collect();
    let item = json!({ "name": name, "joint": joint, "points": points, "joints": along });
    Ok(upsert(&out, "paths", item))
}

// ── mix times ─────────────────────────────────────────────────────────────

/// `mixes.json` (`{"run→idle": 0.2, "*→hit": 0.05}`) as (from, to, seconds), checked against
/// the character's move names. `→` or `>` separates the two; `*` is any move.
pub fn read_mixes(data: &Value, moves: &[String]) -> Result<Vec<(String, String, f64)>, String> {
    let obj = data
        .as_object()
        .ok_or("mixes.json is an object: {\"run→idle\": 0.2}")?;
    let mut out = Vec::new();
    for (key, v) in obj {
        if key == "$schema" {
            continue;
        }
        let (from, to) = key
            .split_once('→')
            .or_else(|| key.split_once('>'))
            .ok_or_else(|| format!("{key:?}: write \"from→to\" (or from>to)"))?;
        let (from, to) = (from.trim(), to.trim());
        for name in [from, to] {
            if name != "*" && !moves.iter().any(|m| m == name) {
                return Err(format!("{key:?}: there is no move {name:?}"));
            }
        }
        let secs = v
            .as_f64()
            .filter(|s| (0.0..=5.0).contains(s))
            .ok_or_else(|| format!("{key:?}: seconds from 0 to 5"))?;
        out.push((from.to_owned(), to.to_owned(), secs));
    }
    out.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    Ok(out)
}

// ── checks ────────────────────────────────────────────────────────────────

/// One body finding: (code, target, message).
pub type Finding = (String, String, String);

/// Checks the controls a body adds: names that exist, handle chains that are a joint's parents,
/// bend sides against limits, chains drawn straight, mask ranges, shapes on meshed pieces.
#[must_use]
#[allow(clippy::too_many_lines)] // one block per control
pub fn check_body(body: &Value) -> Vec<Finding> {
    let joints = joint_names(body);
    let has = |n: &str| joints.iter().any(|j| j == n);
    let pieces: Vec<&str> = array(body, "pieces")
        .iter()
        .filter_map(|p| text(p, "name"))
        .collect();
    let mut out: Vec<Finding> = Vec::new();
    let mut push = |code: &str, target: &str, msg: String| {
        out.push((code.to_owned(), target.to_owned(), msg));
    };
    for h in array(body, "handles") {
        let name = text(h, "name").unwrap_or_default();
        let Some(joint) = text(h, "joint") else {
            continue;
        };
        if !has(joint) {
            push(
                "fit.handle",
                name,
                format!("handle {name}: no joint {joint}"),
            );
            continue;
        }
        let chain: Vec<&str> = h
            .get("chain")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        if chain.len() > 2 {
            push(
                "fit.handle",
                name,
                format!(
                    "handle {name}: a chain is one or two joints, not {}",
                    chain.len()
                ),
            );
        }
        // The chain must be the joint's parents, nearest last: [upper, lower] → joint.
        let mut expect = parent_of(body, joint);
        let mut child = joint;
        for c in chain.iter().rev() {
            if !has(c) {
                push(
                    "fit.handle",
                    name,
                    format!("handle {name}: no joint {c} in its chain"),
                );
            } else if expect != Some(*c) {
                push(
                    "fit.handle",
                    name,
                    format!("handle {name}: {c} is not the parent of {child}"),
                );
                break;
            }
            expect = parent_of(body, c);
            child = c;
        }
        if let [upper, lower] = chain.as_slice()
            && let (Some(pu), Some(pl), Some(pe)) = (
                joint_at(body, upper),
                joint_at(body, lower),
                joint_at(body, joint),
            )
        {
            let a = geom::hypot(pl[0] - pu[0], pl[1] - pu[1]);
            let b = geom::hypot(pe[0] - pl[0], pe[1] - pl[1]);
            let d = geom::hypot(pe[0] - pu[0], pe[1] - pu[1]);
            if a > 0.0 && b > 0.0 && d >= (a + b) * 0.999 {
                push(
                    "fit.handle",
                    name,
                    format!(
                        "handle {name}: {upper} → {lower} → {joint} is drawn straight, so the bend side can't be read; move {lower} a little toward the side it bends"
                    ),
                );
            }
            // Canvas y runs down: a positive cross product on screen is a clockwise bend.
            let cross = (pl[0] - pu[0]) * (pe[1] - pl[1]) - (pl[1] - pu[1]) * (pe[0] - pl[0]);
            let bend = if cross <= 0.0 { 1.0 } else { -1.0 };
            let limit = array(body, "joints")
                .iter()
                .find(|j| text(j, "name") == Some(*lower))
                .and_then(|j| point(j.get("limit")));
            if let Some([lo, hi]) = limit
                && ((bend > 0.0 && hi <= 0.0) || (bend < 0.0 && lo >= 0.0))
            {
                push(
                    "fit.handle",
                    name,
                    format!(
                        "handle {name}: {lower} is drawn bending {} but its limit [{lo}, {hi}] only lets it turn the other way",
                        if bend > 0.0 {
                            "counter-clockwise"
                        } else {
                            "clockwise"
                        }
                    ),
                );
            }
        }
    }
    for f in array(body, "follows") {
        let name = text(f, "name").unwrap_or_default();
        let target = text(f, "target").unwrap_or_default();
        if !has(target) {
            push(
                "fit.follow",
                name,
                format!("follow {name}: no target joint {target}"),
            );
        }
        for j in array(f, "joints").iter().filter_map(Value::as_str) {
            if !has(j) {
                push("fit.follow", name, format!("follow {name}: no joint {j}"));
            } else if j == target {
                push(
                    "fit.follow",
                    name,
                    format!("follow {name}: {j} can't follow itself"),
                );
            }
        }
    }
    for p in array(body, "paths") {
        let name = text(p, "name").unwrap_or_default();
        for j in std::iter::once(text(p, "joint").unwrap_or_default())
            .chain(array(p, "joints").iter().filter_map(Value::as_str))
        {
            if !has(j) {
                push("fit.path", name, format!("path {name}: no joint {j}"));
            }
        }
        if pieces.contains(&name) {
            push(
                "fit.path",
                name,
                format!("{name}: a piece already has this name"),
            );
        }
    }
    for (key, code) in [
        ("points", "fit.point"),
        ("hitboxes", "fit.hitbox"),
        ("masks", "fit.mask"),
    ] {
        for p in array(body, key) {
            let name = text(p, "name").unwrap_or_default();
            let joint = text(p, "joint").unwrap_or_default();
            if !has(joint) {
                push(code, name, format!("{name}: no joint {joint}"));
            }
            if pieces.contains(&name) {
                push(code, name, format!("{name}: a piece already has this name"));
            }
        }
    }
    for m in array(body, "masks") {
        let name = text(m, "name").unwrap_or_default();
        let from = text(m, "from").unwrap_or_default();
        let end = text(m, "end").unwrap_or(from);
        let (fi, ei) = (
            pieces.iter().position(|p| *p == from),
            pieces.iter().position(|p| *p == end),
        );
        match (fi, ei) {
            (Some(f), Some(e)) if e < f => push(
                "fit.mask",
                name,
                format!("mask {name}: {end} is drawn before {from}, so nothing between is masked"),
            ),
            (None, _) => push("fit.mask", name, format!("mask {name}: no piece {from}")),
            (_, None) => push("fit.mask", name, format!("mask {name}: no piece {end}")),
            _ => {}
        }
    }
    for p in array(body, "pieces") {
        let name = text(p, "name").unwrap_or_default();
        let Some(shapes) = p.get("shapes").and_then(Value::as_object) else {
            continue;
        };
        if p.get("mesh").is_none() {
            push(
                "fit.shape",
                name,
                format!(
                    "{name} has shape keys but no mesh: give it `to` or `bones` so it is meshed"
                ),
            );
            continue;
        }
        for (s, shape) in shapes {
            if shape.get("offsets").is_none() {
                push(
                    "fit.shape",
                    &format!("{name}.{s}"),
                    format!("shape {name}.{s} changes nothing (describe a bulge, pull or squash)"),
                );
            }
            if let Some(j) = shape.pointer("/pull/joint").and_then(Value::as_str)
                && !has(j)
            {
                push(
                    "fit.shape",
                    &format!("{name}.{s}"),
                    format!("shape {name}.{s}: no joint {j} to pull toward"),
                );
            }
        }
    }
    out
}

/// A JSON object from pairs, skipping `None`.
#[must_use]
pub fn object(pairs: Vec<(&str, Option<Value>)>) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        if let Some(v) = v {
            m.insert(k.to_owned(), v);
        }
    }
    Value::Object(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body() -> Value {
        json!({
            "template": "humanoid",
            "joints": [
                { "name": "root", "at": [100, 200] },
                { "name": "arm", "parent": "root", "at": [100, 100] },
                { "name": "forearm", "parent": "arm", "at": [150, 110], "limit": [-150, 0] },
                { "name": "hand", "parent": "forearm", "at": [200, 100] },
                { "name": "pupil.l", "parent": "root", "at": [90, 50] },
                { "name": "pupil.r", "parent": "root", "at": [110, 50] },
                { "name": "eye.look", "parent": "root", "at": [100, 50] }
            ],
            "pieces": [
                { "name": "face", "image": "parts/face.png", "joint": "root",
                  "mesh": { "vertices": [0, 0, 10, 0, 10, 10, 0, 10], "triangles": [0, 1, 2, 0, 2, 3], "hull": 4, "weights": [] },
                  "shapes": { "puff": { "bulge": [5, 5, 10, 2] } } },
                { "name": "torso", "image": "parts/torso.png", "joint": "root" }
            ]
        })
    }

    #[test]
    fn a_bulge_pushes_vertices_out_from_its_centre() {
        let filled = fill_shapes(&body());
        let off: Vec<f64> = filled
            .pointer("/pieces/0/shapes/puff/offsets")
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .filter_map(Value::as_f64)
            .collect();
        assert_eq!(off.len(), 8);
        // The corner (0, 0) moves up-left, (10, 10) down-right, by the same amount.
        assert!(off[0] < 0.0 && off[1] < 0.0, "{off:?}");
        assert!((off[4] + off[0]).abs() < 1e-9 && (off[5] + off[1]).abs() < 1e-9);
    }

    #[test]
    fn checks_handles_follows_and_masks() {
        let mut b = body();
        b["handles"] = json!([
            { "name": "gun", "joint": "hand", "chain": ["arm", "forearm"] },
            { "name": "bad", "joint": "hand", "chain": ["root", "forearm"] }
        ]);
        b["follows"] = json!([{ "name": "f", "joints": ["nope"], "target": "eye.look" }]);
        b["masks"] = json!([{ "name": "m", "joint": "root", "polygon": [[0,0],[1,0],[1,1]], "from": "torso", "end": "face" }]);
        let found = check_body(&fill_shapes(&b));
        let msgs: Vec<&str> = found.iter().map(|f| f.2.as_str()).collect();
        assert!(
            msgs.iter()
                .any(|m| m.starts_with("handle gun: forearm is drawn bending counter-clockwise")),
            "{msgs:?}"
        );
        assert!(
            msgs.iter()
                .any(|m| m.starts_with("handle bad: root is not the parent")),
            "{msgs:?}"
        );
        assert!(msgs.contains(&"follow f: no joint nope"));
        assert!(
            msgs.iter()
                .any(|m| m.starts_with("mask m: face is drawn before torso"))
        );
    }
}
