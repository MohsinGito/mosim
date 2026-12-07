//! Meshes for bendy pieces (doc 19, engine split), the Rust home of `meshPart` and `remesh` from
//! `runtime/src/core/rig/fit.ts`: an outline mesh with points along the bones and a grid inside,
//! weighted by geodesic distance through the mesh, so a vertex only listens to bones it is
//! connected to. Hidden ends tuck under the pieces drawn over them ([`geom::pin`]).
//!
//! Bodies are edited as JSON so fields this file doesn't know survive.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::many_single_char_names
)]

use std::collections::HashMap;
use std::hash::BuildHasher;
use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::geom::{self, Pt, hypot, js_round};
use super::png::{self, Bitmap};

/// Where a joint's bone runs on the canvas.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Segment {
    pub joint: String,
    pub a: Pt,
    pub b: Pt,
}

/// A piece's mesh as `body.json` keeps it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BodyMesh {
    /// Canvas x, y per vertex.
    pub vertices: Vec<f64>,
    pub triangles: Vec<usize>,
    /// The first `hull` vertices are the outline.
    pub hull: usize,
    /// Per vertex: `[joint, weight]` pairs.
    pub weights: Vec<Vec<(String, f64)>>,
}

impl BodyMesh {
    /// As JSON, with whole numbers written without a fraction (as the TypeScript builder writes).
    #[must_use]
    pub fn to_json(&self) -> Value {
        json!({
            "vertices": self.vertices.iter().map(|&v| num(v)).collect::<Vec<_>>(),
            "triangles": self.triangles,
            "hull": self.hull,
            "weights": self.weights.iter().map(|w| {
                w.iter().map(|(j, v)| json!([j, num(*v)])).collect::<Vec<_>>()
            }).collect::<Vec<_>>(),
        })
    }
}

/// A float as JSON; whole numbers without `.0`, like `JSON.stringify`.
#[must_use]
pub fn num(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() < 9.0e15 {
        json!(v as i64)
    } else {
        json!(v)
    }
}

/// Rounds a point to 0.1 px.
fn tenth(p: Pt) -> Pt {
    [js_round(p[0] * 10.0) / 10.0, js_round(p[1] * 10.0) / 10.0]
}

/// Hidden-end pinning for [`mesh_part`]: outlines of the pieces drawn over this one, and the
/// joint they belong to.
#[derive(Debug, Clone, Default)]
pub struct Covers {
    pub outlines: Vec<Vec<Pt>>,
    pub anchor: Option<String>,
}

/// How finely to mesh and how many joints a vertex may listen to.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fit {
    /// Joints kept per vertex (before a hidden end adds its anchor), 1..=5.
    pub influences: usize,
    /// 1 is the default grid; 2 puts twice as many vertices across.
    pub density: f64,
}

impl Default for Fit {
    /// Two-joint pieces and dangles: three joints per vertex, the default grid.
    fn default() -> Self {
        Self {
            influences: 3,
            density: 1.0,
        }
    }
}

impl Fit {
    /// Pieces over a `bones` list: four joints per vertex.
    #[must_use]
    pub fn many(density: f64) -> Self {
        Self {
            influences: 4,
            density: if density > 0.0 { density.min(4.0) } else { 1.0 },
        }
    }
}

/// An outline mesh for a part with weights over `segments`, spread inside the shape.
#[must_use]
pub fn mesh_part(
    bitmap: &Bitmap,
    bx: [f64; 4],
    segments: &[Segment],
    covers: &Covers,
) -> Option<BodyMesh> {
    mesh_part_with(bitmap, bx, segments, covers, Fit::default())
}

/// [`mesh_part`] with its density and joints per vertex.
#[must_use]
pub fn mesh_part_with(
    bitmap: &Bitmap,
    bx: [f64; 4],
    segments: &[Segment],
    covers: &Covers,
    fit: Fit,
) -> Option<BodyMesh> {
    let (bw, bh) = (bx[2], bx[3]);
    let size = bw.max(bh);
    let mut grid = 10f64.max(40f64.min(bw.min(bh) / 3.5).min(size / 6.0));
    if (fit.density - 1.0).abs() > f64::EPSILON {
        grid = (grid / fit.density).max(4.0);
    }
    let hull = geom::outline(bitmap, 1.5f64.max(size / 220.0), grid * 1.2, 2);
    if hull.len() < 3 {
        return None;
    }
    let pts = mesh_points(&hull, bx, segments, grid);
    let triangles = geom::triangulate_mesh(&pts, hull.len());
    if triangles.len() < 3 {
        return None;
    }

    // Geodesic distance from each bone over the mesh's edges.
    let n = pts.len();
    let edges = mesh_edges(&pts, &triangles);
    let dists: Vec<Vec<f64>> = segments
        .iter()
        .map(|s| geodesic(&pts, &edges, s, grid))
        .collect();
    let soft = grid * 0.6;
    let anchor_index = segments.len();
    let pinning = !covers.outlines.is_empty() && covers.anchor.is_some();
    let mut vertices = Vec::with_capacity(n * 2);
    let mut weights = Vec::with_capacity(n);
    for (v, &p) in pts.iter().enumerate() {
        vertices.extend([p[0], p[1]]);
        let mut raw: Vec<(usize, f64)> = (0..segments.len())
            .map(|k| {
                let d = dists[k][v];
                let w = if d.is_finite() {
                    let q = d * d + soft * soft;
                    1.0 / (q * q)
                } else {
                    0.0
                };
                (k, w)
            })
            .collect();
        raw.sort_by(|a, b| b.1.total_cmp(&a.1));
        raw.truncate(fit.influences.clamp(1, 5));
        let sum = nonzero(raw.iter().fold(0.0, |s, e| s + e.1));
        let raw: Vec<(usize, f64)> = raw
            .into_iter()
            .map(|(k, w)| (k, w / sum))
            .filter(|e| e.1 >= 0.02)
            .collect();
        let sum = nonzero(raw.iter().fold(0.0, |s, e| s + e.1));
        let mut named: Vec<(usize, f64)> = raw.into_iter().map(|(k, w)| (k, w / sum)).collect();
        if pinning {
            named = geom::pin(p, &named, anchor_index, &covers.outlines, grid);
        }
        weights.push(
            named
                .into_iter()
                .map(|(k, w)| {
                    let joint = if k == anchor_index {
                        covers.anchor.clone().unwrap_or_default()
                    } else {
                        segments[k].joint.clone()
                    };
                    (joint, js_round(w * 1e4) / 1e4)
                })
                .collect(),
        );
    }
    Some(BodyMesh {
        vertices,
        triangles,
        hull: hull.len(),
        weights,
    })
}

/// The outline (rounded) plus points inside: along the bones first, so bends have vertices
/// where they happen, then a grid. Points too near the edge or each other are skipped.
fn mesh_points(hull: &[Pt], bx: [f64; 4], segments: &[Segment], grid: f64) -> Vec<Pt> {
    let (bw, bh) = (bx[2], bx[3]);
    let mut pts: Vec<Pt> = hull.iter().copied().map(tenth).collect();
    let add = |pts: &mut Vec<Pt>, p: Pt| {
        if !(geom::point_in_poly(p, hull) && geom::poly_dist(p, hull) > grid * 0.35) {
            return;
        }
        if pts
            .iter()
            .any(|q| hypot(q[0] - p[0], q[1] - p[1]) < grid * 0.45)
        {
            return;
        }
        pts.push(tenth(p));
    };
    for s in segments {
        let len = hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
        let n = js_round(len / (grid * 0.7)).max(1.0);
        let mut k = 0.0;
        while k <= n {
            add(
                &mut pts,
                [
                    s.a[0] + ((s.b[0] - s.a[0]) * k) / n,
                    s.a[1] + ((s.b[1] - s.a[1]) * k) / n,
                ],
            );
            k += 1.0;
        }
    }
    let (x0, y0) = (bx[0], bx[1]);
    let mut y = y0 + grid / 2.0;
    while y < y0 + bh {
        let mut x = x0 + grid / 2.0;
        while x < x0 + bw {
            add(&mut pts, [x, y]);
            x += grid;
        }
        y += grid;
    }
    pts
}

/// Each vertex's neighbours over the triangles' edges, with their lengths.
fn mesh_edges(pts: &[Pt], triangles: &[usize]) -> Vec<Vec<(usize, f64)>> {
    let mut edges: Vec<Vec<(usize, f64)>> = vec![Vec::new(); pts.len()];
    let mut link = |a: usize, b: usize| {
        let d = hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1]);
        for (from, to) in [(a, b), (b, a)] {
            if let Some(e) = edges[from].iter_mut().find(|e| e.0 == to) {
                e.1 = d;
            } else {
                edges[from].push((to, d));
            }
        }
    };
    for t in triangles.chunks_exact(3) {
        link(t[0], t[1]);
        link(t[1], t[2]);
        link(t[2], t[0]);
    }
    edges
}

/// Distance from a bone to every vertex through the mesh: the vertices nearest the bone are
/// seeds, then Dijkstra over the edges (dense; meshes are small).
fn geodesic(pts: &[Pt], edges: &[Vec<(usize, f64)>], s: &Segment, grid: f64) -> Vec<f64> {
    let n = pts.len();
    let mut dist = vec![f64::INFINITY; n];
    let mut sorted: Vec<(f64, usize)> = pts
        .iter()
        .enumerate()
        .map(|(i, &p)| (geom::seg_dist(p, s.a, s.b), i))
        .collect();
    sorted.sort_by(|x, y| x.0.total_cmp(&y.0));
    let seed_limit = grid * 0.75;
    let mut seeds = 0;
    for (d, i) in sorted {
        if d <= seed_limit || seeds < 2 {
            dist[i] = d;
            seeds += 1;
        } else {
            break;
        }
    }
    let mut done = vec![false; n];
    for _ in 0..n {
        let mut u = None;
        let mut best = f64::INFINITY;
        for i in 0..n {
            if !done[i] && dist[i] < best {
                best = dist[i];
                u = Some(i);
            }
        }
        let Some(u) = u else { break };
        done[u] = true;
        for &(v, w) in &edges[u] {
            let nd = best + w;
            if nd < dist[v] {
                dist[v] = nd;
            }
        }
    }
    dist
}

/// `x || 1`.
fn nonzero(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() { 1.0 } else { x }
}

// ── bodies ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
struct Joint {
    name: String,
    #[serde(default)]
    parent: Option<String>,
    at: Pt,
    #[serde(default)]
    tip: Option<Pt>,
}

#[derive(Debug, Clone, Deserialize)]
struct Dangle {
    name: String,
    parent: String,
    points: Vec<Pt>,
    #[serde(default)]
    joints: Option<usize>,
    #[serde(default)]
    pieces: Option<Vec<String>>,
    /// Existing joints it moves instead of making its own (imported rigs).
    #[serde(default)]
    bones: Option<Vec<String>>,
}

fn list<T: serde::de::DeserializeOwned>(body: &Value, key: &str) -> Vec<T> {
    body.get(key)
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| serde_json::from_value(v.clone()).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// A dangle's joint names: `<name>.1`, `<name>.2`…
fn dangle_joint_names(d: &Dangle) -> Vec<String> {
    if let Some(bones) = d.bones.as_ref().filter(|b| !b.is_empty()) {
        return bones.clone();
    }
    (1..=d.joints.unwrap_or(3))
        .map(|i| format!("{}.{i}", d.name))
        .collect()
}

/// `n + 1` points evenly spaced along a polyline.
#[must_use]
pub fn resample(points: &[Pt], n: usize) -> Vec<Pt> {
    let mut lengths = vec![0.0];
    for i in 1..points.len() {
        let (a, b) = (points[i - 1], points[i]);
        lengths.push(lengths[i - 1] + hypot(b[0] - a[0], b[1] - a[1]));
    }
    let total = *lengths.last().unwrap_or(&0.0);
    let origin = [0.0, 0.0];
    (0..=n)
        .map(|k| {
            let d = (total * k as f64) / n as f64;
            let mut i = 1;
            while i < lengths.len().saturating_sub(1) && lengths[i] < d {
                i += 1;
            }
            let a = points.get(i - 1).copied().unwrap_or(origin);
            let b = points.get(i).copied().unwrap_or(a);
            let l0 = lengths.get(i - 1).copied().unwrap_or(0.0);
            let span = lengths.get(i).copied().unwrap_or(l0) - l0;
            let t = if span > 0.0 { (d - l0) / span } else { 0.0 };
            [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
        })
        .collect()
}

/// Every joint, the dangles' too, by name (in body order; later names win like a `Map`).
fn joint_map(body: &Value) -> Vec<Joint> {
    let mut out: Vec<Joint> = Vec::new();
    let mut put = |j: Joint| {
        if let Some(e) = out.iter_mut().find(|e| e.name == j.name) {
            *e = j;
        } else {
            out.push(j);
        }
    };
    for j in list::<Joint>(body, "joints") {
        put(j);
    }
    for d in list::<Dangle>(body, "dangles") {
        if d.points.len() < 2 || d.bones.as_ref().is_some_and(|b| !b.is_empty()) {
            continue;
        }
        let names = dangle_joint_names(&d);
        let pts = resample(&d.points, names.len());
        for (k, name) in names.iter().enumerate() {
            put(Joint {
                name: name.clone(),
                parent: Some(if k == 0 {
                    d.parent.clone()
                } else {
                    names[k - 1].clone()
                }),
                at: pts.get(k).copied().unwrap_or([0.0, 0.0]),
                tip: Some(pts.get(k + 1).copied().unwrap_or([0.0, 0.0])),
            });
        }
    }
    out
}

/// Where a joint's bone runs on the canvas: from its dot to its tip or first child.
fn bone_of(map: &[Joint], name: &str) -> Option<Segment> {
    let j = map.iter().find(|j| j.name == name)?;
    let child = map
        .iter()
        .find(|c| c.parent.as_deref() == Some(name) && !c.name.contains("_d."));
    let end = j.tip.or(child.map(|c| c.at)).unwrap_or(j.at);
    Some(Segment {
        joint: name.to_owned(),
        a: j.at,
        b: end,
    })
}

/// A piece's `bones` list (two or more joints), else empty.
#[must_use]
pub fn bones_of(piece: &Value) -> Vec<String> {
    let list: Vec<String> = piece
        .get("bones")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    if list.len() >= 2 { list } else { Vec::new() }
}

/// Segments a bendy piece bends over: its `bones`, its dangle's chain, or its joint and `to`.
#[must_use]
pub fn segments_for(body: &Value, piece: &Value) -> Vec<Segment> {
    let map = joint_map(body);
    let bones = bones_of(piece);
    if !bones.is_empty() {
        return bones.iter().filter_map(|b| bone_of(&map, b)).collect();
    }
    let name = text(piece, "name").unwrap_or_default();
    let dangles = list::<Dangle>(body, "dangles");
    if let Some(d) = dangles.iter().find(|d| {
        d.pieces
            .as_ref()
            .is_some_and(|p| p.iter().any(|p| p == name))
    }) {
        let mut out: Vec<Segment> = bone_of(&map, &d.parent).into_iter().collect();
        out.extend(
            dangle_joint_names(d)
                .iter()
                .filter_map(|n| bone_of(&map, n)),
        );
        return out;
    }
    let mut out: Vec<Segment> = text(piece, "joint")
        .and_then(|j| bone_of(&map, j))
        .into_iter()
        .collect();
    if let Some(to) = text(piece, "to").filter(|t| !t.is_empty()) {
        out.extend(bone_of(&map, to));
    }
    out
}

/// Whether a piece bends (two joints, a `bones` list, or rides a dangle).
#[must_use]
pub fn is_bendy(body: &Value, piece: &Value) -> bool {
    let name = text(piece, "name").unwrap_or_default();
    !bones_of(piece).is_empty()
        || text(piece, "to").is_some_and(|t| !t.is_empty())
        || list::<Dangle>(body, "dangles").iter().any(|d| {
            d.pieces
                .as_ref()
                .is_some_and(|p| p.iter().any(|p| p == name))
        })
}

/// Recomputes meshes and weights for bendy pieces (after joints move). Painted weights are kept;
/// rigid pieces drop any mesh. `bitmaps`: pictures by the piece's `image` path.
#[must_use]
pub fn remesh<S: BuildHasher>(body: &Value, bitmaps: &HashMap<String, Bitmap, S>) -> Value {
    let pieces: Vec<Value> = body
        .get("pieces")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let joints = list::<Joint>(body, "joints");
    let mut outlines: HashMap<String, Vec<Pt>> = HashMap::new();
    let mut outline_of = |p: &Value| -> Vec<Pt> {
        let name = text(p, "name").unwrap_or_default().to_owned();
        outlines
            .entry(name)
            .or_insert_with(|| {
                text(p, "image")
                    .and_then(|i| bitmaps.get(i))
                    .map(|b| geom::outline(b, 3.0, 1e9, 2))
                    .unwrap_or_default()
            })
            .clone()
    };
    let mut out = Vec::with_capacity(pieces.len());
    for (index, piece) in pieces.iter().enumerate() {
        let Some(obj) = piece.as_object() else {
            out.push(piece.clone());
            continue;
        };
        if !is_bendy(body, piece) {
            let mut rest = obj.clone();
            rest.shift_remove("mesh");
            out.push(Value::Object(rest));
            continue;
        }
        let painted = piece
            .pointer("/mesh/painted")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let bitmap = text(piece, "image").and_then(|i| bitmaps.get(i));
        let bx = piece
            .get("box")
            .and_then(|b| serde_json::from_value::<[f64; 4]>(b.clone()).ok())
            .or_else(|| {
                bitmap
                    .and_then(|b| geom::opaque_box(b, 8))
                    .map(|b| b.map(f64::from))
            });
        let (Some(bitmap), Some(bx), false) = (bitmap, bx, painted) else {
            out.push(piece.clone());
            continue;
        };
        let segments = segments_for(body, piece);
        // The parent joint's pieces drawn over this one cover its hidden end.
        let anchor = text(piece, "joint")
            .and_then(|j| joints.iter().find(|x| x.name == j))
            .and_then(|j| j.parent.clone());
        let mut covers = Covers::default();
        if let Some(anchor) = &anchor {
            covers.outlines = pieces[index + 1..]
                .iter()
                .filter(|p| text(p, "joint") == Some(anchor) || text(p, "to") == Some(anchor))
                .map(&mut outline_of)
                .filter(|o| o.len() > 2)
                .collect();
        }
        let tucks = !text(piece, "to").is_some_and(|t| t.contains("_d."));
        if covers.outlines.is_empty() || !tucks {
            covers = Covers::default();
        } else {
            covers.anchor = anchor;
        }
        let fit = if bones_of(piece).is_empty() {
            Fit::default()
        } else {
            Fit::many(piece.get("density").and_then(Value::as_f64).unwrap_or(1.0))
        };
        match mesh_part_with(bitmap, bx, &segments, &covers, fit) {
            Some(mesh) => {
                let mut next: Map<String, Value> = obj.clone();
                if !next.contains_key("box") {
                    next.insert("box".into(), json!(bx.map(num)));
                }
                next.insert("mesh".into(), mesh.to_json());
                out.push(Value::Object(next));
            }
            None => out.push(piece.clone()),
        }
    }
    let mut next = body.as_object().cloned().unwrap_or_default();
    next.insert("pieces".into(), Value::Array(out));
    Value::Object(next)
}

/// Pictures a body's pieces use, read from the character folder (paths outside it are skipped;
/// a missing part just gets no mesh).
#[must_use]
pub fn piece_bitmaps(dir: &Path, body: &Value) -> HashMap<String, Bitmap> {
    let mut out = HashMap::new();
    for p in body
        .get("pieces")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(image) = text(p, "image") else {
            continue;
        };
        let rel = Path::new(image);
        if out.contains_key(image)
            || rel.is_absolute()
            || rel.components().any(|c| matches!(c, Component::ParentDir))
        {
            continue;
        }
        if let Ok(img) = png::read(&dir.join(rel)) {
            out.insert(image.to_owned(), img);
        }
    }
    out
}

/// [`remesh`] with the pictures from a character folder.
#[must_use]
pub fn remesh_dir(dir: &Path, body: &Value) -> Value {
    remesh(body, &piece_bitmaps(dir, body))
}

/// Bendy pieces with no mesh (they would ship stiff).
#[must_use]
pub fn unmeshed(body: &Value) -> Vec<String> {
    body.get("pieces")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|p| is_bendy(body, p) && p.get("mesh").is_none())
        .filter_map(|p| text(p, "name").map(str::to_owned))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capsule(w: u32, h: u32, a: Pt, b: Pt, r: f64) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for y in 0..h {
            for x in 0..w {
                let p = [f64::from(x), f64::from(y)];
                if geom::seg_dist(p, a, b) <= r {
                    img.data[((y * w + x) * 4 + 3) as usize] = 255;
                }
            }
        }
        img
    }

    #[test]
    fn an_arm_bends_over_both_bones() {
        let img = capsule(200, 60, [20.0, 30.0], [180.0, 30.0], 18.0);
        let bx = geom::opaque_box(&img, 8).unwrap().map(f64::from);
        let segs = [
            Segment {
                joint: "arm".into(),
                a: [20.0, 30.0],
                b: [100.0, 30.0],
            },
            Segment {
                joint: "forearm".into(),
                a: [100.0, 30.0],
                b: [180.0, 30.0],
            },
        ];
        let mesh = mesh_part(&img, bx, &segs, &Covers::default()).unwrap();
        assert_eq!(mesh.vertices.len() / 2, mesh.weights.len());
        assert!(mesh.hull >= 3 && mesh.triangles.len() >= 3);
        for w in &mesh.weights {
            let sum: f64 = w.iter().map(|e| e.1).sum();
            assert!((sum - 1.0).abs() < 1e-3, "{w:?}");
        }
        // The far end listens to the forearm only.
        let far = (0..mesh.weights.len())
            .max_by(|&a, &b| mesh.vertices[a * 2].total_cmp(&mesh.vertices[b * 2]))
            .unwrap();
        assert_eq!(mesh.weights[far][0].0, "forearm");
        assert!(mesh.weights[far][0].1 > 0.9);
    }

    #[test]
    fn a_wing_over_three_bones_bends_over_all_of_them() {
        let img = capsule(320, 60, [20.0, 30.0], [300.0, 30.0], 18.0);
        let body = json!({
            "template": "flyer",
            "joints": [
                { "name": "wing.l", "at": [20, 30] },
                { "name": "wing.l2", "parent": "wing.l", "at": [110, 30] },
                { "name": "wing.l3", "parent": "wing.l2", "at": [200, 30], "tip": [300, 30] }
            ],
            "pieces": [
                { "name": "wing", "image": "wing.png", "joint": "wing.l", "bones": ["wing.l", "wing.l2", "wing.l3"] }
            ]
        });
        assert_eq!(unmeshed(&body), vec!["wing".to_owned()]);
        let bitmaps = HashMap::from([("wing.png".to_owned(), img.clone())]);
        let out = remesh(&body, &bitmaps);
        assert_eq!(unmeshed(&out), Vec::<String>::new());
        let mesh: Vec<Vec<(String, f64)>> =
            serde_json::from_value(out["pieces"][0]["mesh"]["weights"].clone()).unwrap();
        for j in ["wing.l", "wing.l2", "wing.l3"] {
            assert!(
                mesh.iter()
                    .any(|w| w.iter().any(|(n, x)| n == j && *x > 0.5)),
                "{j}"
            );
        }
        assert!(mesh.iter().all(|w| w.len() <= 4));
        // Denser asks for more vertices.
        let mut dense = body.clone();
        dense["pieces"][0]["density"] = json!(2);
        let more = remesh(&dense, &bitmaps);
        let count = |b: &Value| b["pieces"][0]["mesh"]["vertices"].as_array().unwrap().len();
        assert!(count(&more) > count(&out));
    }
}
