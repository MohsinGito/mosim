//! Outline, triangulation and pinning geometry for bendy pieces (doc 19, engine split), the Rust
//! home of `runtime/src/core/rig/geom.ts`. Results match the TypeScript version exactly (same
//! steps, same float order; `hypot` rounds like JavaScript's) so meshes don't change when the
//! builder moves.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::cast_possible_wrap,
    clippy::many_single_char_names,
    clippy::similar_names
)]

use super::png::Bitmap;

/// A point in canvas pixels.
pub type Pt = [f64; 2];

/// `Math.hypot(x, y)` as JavaScript engines compute it (scaled, compensated sum), so lengths
/// round exactly like the TypeScript builder's.
#[must_use]
pub fn hypot(x: f64, y: f64) -> f64 {
    let (ax, ay) = (x.abs(), y.abs());
    if ax.is_infinite() || ay.is_infinite() {
        return f64::INFINITY;
    }
    if ax.is_nan() || ay.is_nan() {
        return f64::NAN;
    }
    let max = ax.max(ay);
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut comp = 0.0;
    for v in [ax, ay] {
        let n = v / max;
        let summand = n * n - comp;
        let pre = sum + summand;
        comp = (pre - sum) - summand;
        sum = pre;
    }
    sum.sqrt() * max
}

/// Mask of alpha > threshold, grown by `grow` px (4-neighbour) so the outline keeps the soft edge.
#[must_use]
pub fn mask(img: &Bitmap, threshold: u8, grow: u32) -> Vec<u8> {
    let (w, h) = (img.width as usize, img.height as usize);
    let mut m: Vec<u8> = (0..w * h)
        .map(|i| u8::from(img.alpha(i) > threshold))
        .collect();
    for _ in 0..grow {
        let mut n = m.clone();
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if m[i] != 0 {
                    continue;
                }
                if (x > 0 && m[i - 1] != 0)
                    || (x < w - 1 && m[i + 1] != 0)
                    || (y > 0 && m[i - w] != 0)
                    || (y < h - 1 && m[i + w] != 0)
                {
                    n[i] = 1;
                }
            }
        }
        m = n;
    }
    m
}

/// Keeps only the largest 4-connected blob in `m`; returns its pixel count and how many blobs of
/// 30+ pixels there were.
pub fn largest_blob(m: &mut [u8], w: usize, h: usize) -> (usize, usize) {
    let mut label = vec![0u32; w * h];
    let (mut best, mut best_id, mut id, mut big) = (0usize, 0u32, 0u32, 0usize);
    let mut stack: Vec<usize> = Vec::new();
    for s in 0..w * h {
        if m[s] == 0 || label[s] != 0 {
            continue;
        }
        id += 1;
        let mut n = 0;
        stack.push(s);
        label[s] = id;
        while let Some(i) = stack.pop() {
            n += 1;
            let (x, y) = (i % w, i / w);
            let near = [
                (x > 0).then(|| i - 1),
                (x < w - 1).then(|| i + 1),
                (y > 0).then(|| i - w),
                (y < h - 1).then(|| i + w),
            ];
            for j in near.into_iter().flatten() {
                if m[j] != 0 && label[j] == 0 {
                    label[j] = id;
                    stack.push(j);
                }
            }
        }
        if n >= 30 {
            big += 1;
        }
        if n > best {
            best = n;
            best_id = id;
        }
    }
    for (v, l) in m.iter_mut().zip(&label) {
        if *l != best_id {
            *v = 0;
        }
    }
    (best, big)
}

/// Moore neighbours, clockwise on screen from the right.
const DIRS: [(i64, i64); 8] = [
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
    (0, -1),
    (1, -1),
];

/// Outer boundary (pixel centres, clockwise on screen) by Moore-neighbour tracing.
#[must_use]
pub fn trace(m: &[u8], w: usize, h: usize) -> Vec<Pt> {
    let on = |x: i64, y: i64| {
        x >= 0
            && y >= 0
            && (x as usize) < w
            && (y as usize) < h
            && m[y as usize * w + x as usize] == 1
    };
    let Some(start) = m.iter().take(w * h).position(|&v| v != 0) else {
        return Vec::new();
    };
    let (sx, sy) = ((start % w) as i64, (start / w) as i64);
    let mut out = vec![[sx as f64, sy as f64]];
    let (mut x, mut y, mut back) = (sx, sy, 4usize);
    for _ in 0..w * h * 4 {
        let mut moved = false;
        for k in 1..=8 {
            let d = (back + k) % 8;
            let (dx, dy) = DIRS[d];
            if on(x + dx, y + dy) {
                x += dx;
                y += dy;
                back = (d + 4) % 8;
                moved = true;
                break;
            }
        }
        if !moved || (x == sx && y == sy) {
            break;
        }
        out.push([x as f64, y as f64]);
    }
    out
}

/// Distance from `p` to the segment a–b.
#[must_use]
pub fn seg_dist(p: Pt, a: Pt, b: Pt) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let l = dx * dx + dy * dy;
    let t = if l == 0.0 {
        0.0
    } else {
        (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l).clamp(0.0, 1.0)
    };
    hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

fn rdp(pts: &[Pt], eps: f64) -> Vec<Pt> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let (a, b) = (pts[0], pts[pts.len() - 1]);
    let (mut idx, mut max) = (0, 0.0);
    for (i, &p) in pts.iter().enumerate().take(pts.len() - 1).skip(1) {
        let d = seg_dist(p, a, b);
        if d > max {
            max = d;
            idx = i;
        }
    }
    if max <= eps {
        return vec![a, b];
    }
    let mut left = rdp(&pts[..=idx], eps);
    left.pop();
    left.extend(rdp(&pts[idx..], eps));
    left
}

/// Closed outline simplified to ~eps px, then long edges split so none is longer than `max_edge`.
#[must_use]
pub fn simplify(lp: &[Pt], eps: f64, max_edge: f64) -> Vec<Pt> {
    if lp.len() < 4 {
        return lp.to_vec();
    }
    let first = lp[0];
    let (mut far, mut fd) = (0, 0.0);
    for (i, p) in lp.iter().enumerate().skip(1) {
        let d = hypot(p[0] - first[0], p[1] - first[1]);
        if d > fd {
            fd = d;
            far = i;
        }
    }
    let mut s = rdp(&lp[..=far], eps);
    s.pop();
    let mut back: Vec<Pt> = lp[far..].to_vec();
    back.push(first);
    let mut tail = rdp(&back, eps);
    tail.pop();
    s.extend(tail);
    let mut out = Vec::new();
    for i in 0..s.len() {
        let a = s[i];
        let b = s[(i + 1) % s.len()];
        let n = (hypot(b[0] - a[0], b[1] - a[1]) / max_edge).ceil().max(1.0) as usize;
        for k in 0..n {
            let (kf, nf) = (k as f64, n as f64);
            out.push([
                a[0] + ((b[0] - a[0]) * kf) / nf,
                a[1] + ((b[1] - a[1]) * kf) / nf,
            ]);
        }
    }
    out
}

/// Whether `p` is inside the polygon (even-odd).
#[must_use]
pub fn point_in_poly(p: Pt, poly: &[Pt]) -> bool {
    let mut inside = false;
    let n = poly.len();
    let mut j = n.wrapping_sub(1);
    for i in 0..n {
        let [xi, yi] = poly[i];
        let [xj, yj] = poly[j];
        if (yi > p[1]) != (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Distance from `p` to the polygon's edge.
#[must_use]
pub fn poly_dist(p: Pt, poly: &[Pt]) -> f64 {
    let n = poly.len();
    (0..n).fold(f64::INFINITY, |d, i| {
        d.min(seg_dist(p, poly[i], poly[(i + 1) % n]))
    })
}

/// Outline of a part in canvas px (simplified), or empty when the part is empty. Parts in pieces
/// (two eyes) are grown until they join, so one outline covers them all.
#[must_use]
pub fn outline(img: &Bitmap, eps: f64, max_edge: f64, grow: u32) -> Vec<Pt> {
    let (w, h) = (img.width as usize, img.height as usize);
    let mut m = mask(img, 4, grow);
    let mut g = grow + 3;
    while g <= grow + 60 {
        if largest_blob(&mut m.clone(), w, h).1 <= 1 {
            break;
        }
        m = mask(img, 4, g);
        g += 3;
    }
    if largest_blob(&mut m, w, h).0 == 0 {
        return Vec::new();
    }
    simplify(&trace(&m, w, h), eps, max_edge)
}

fn cross(p: &[f64], a: usize, b: usize, c: usize) -> f64 {
    (p[b * 2] - p[a * 2]) * (p[c * 2 + 1] - p[a * 2 + 1])
        - (p[b * 2 + 1] - p[a * 2 + 1]) * (p[c * 2] - p[a * 2])
}

/// Ear-clipping triangulation of a simple polygon (x,y pairs). Returns vertex index triples.
#[must_use]
pub fn ear_clip(poly: &[f64]) -> Vec<usize> {
    let n = poly.len() / 2;
    let mut idx: Vec<usize> = (0..n).collect();
    let mut area = 0.0;
    for i in 0..n {
        let j = (i + 1) % n;
        area += poly[i * 2] * poly[j * 2 + 1] - poly[j * 2] * poly[i * 2 + 1];
    }
    if area < 0.0 {
        idx.reverse();
    }
    let mut out = Vec::new();
    let mut guard = 0;
    while idx.len() > 3 && guard < 10_000 {
        guard += 1;
        let mut cut = false;
        let len = idx.len();
        for i in 0..len {
            let a = idx[(i + len - 1) % len];
            let b = idx[i];
            let c = idx[(i + 1) % len];
            if cross(poly, a, b, c) <= 0.0 {
                continue;
            }
            let inside = idx.iter().any(|&p| {
                p != a
                    && p != b
                    && p != c
                    && cross(poly, a, b, p) >= 0.0
                    && cross(poly, b, c, p) >= 0.0
                    && cross(poly, c, a, p) >= 0.0
            });
            if inside {
                continue;
            }
            out.extend([a, b, c]);
            idx.remove(i);
            cut = true;
            break;
        }
        if !cut {
            break;
        }
    }
    if idx.len() == 3 {
        out.extend([idx[0], idx[1], idx[2]]);
    }
    out
}

type Tri = [usize; 3];

fn orient(a: Pt, b: Pt, c: Pt) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn in_circle(a: Pt, b: Pt, c: Pt, d: Pt) -> bool {
    let (ax, ay) = (a[0] - d[0], a[1] - d[1]);
    let (bx, by) = (b[0] - d[0], b[1] - d[1]);
    let (cx, cy) = (c[0] - d[0], c[1] - d[1]);
    let det = (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay)
        + (cx * cx + cy * cy) * (ax * by - bx * ay);
    if orient(a, b, c) > 0.0 {
        det > 1e-9
    } else {
        det < -1e-9
    }
}

fn ccw(pts: &[Pt], t: Tri) -> Tri {
    if orient(pts[t[0]], pts[t[1]], pts[t[2]]) < 0.0 {
        [t[0], t[2], t[1]]
    } else {
        t
    }
}

fn contains(pts: &[Pt], t: Tri, p: Pt) -> bool {
    let (a, b, c) = (pts[t[0]], pts[t[1]], pts[t[2]]);
    orient(a, b, p) >= -1e-9 && orient(b, c, p) >= -1e-9 && orient(c, a, p) >= -1e-9
}

/// Hull (indices `0..hull`) ear-clipped, then interior points inserted with Delaunay flips. Hull
/// edges are never flipped, so every triangle stays inside the outline.
#[must_use]
pub fn triangulate_mesh(pts: &[Pt], hull: usize) -> Vec<usize> {
    let flat: Vec<f64> = pts[..hull.min(pts.len())]
        .iter()
        .flatten()
        .copied()
        .collect();
    let ear = ear_clip(&flat);
    let mut tris: Vec<Tri> = ear
        .chunks_exact(3)
        .map(|t| ccw(pts, [t[0], t[1], t[2]]))
        .collect();
    let all: Vec<(usize, usize)> = tris
        .iter()
        .flat_map(|t| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])])
        .collect();
    legalize(pts, hull, &mut tris, all);
    for p in hull..pts.len() {
        let Some(i) = tris.iter().position(|&t| contains(pts, t, pts[p])) else {
            continue;
        };
        let [a, b, c] = tris[i];
        tris.splice(
            i..=i,
            [
                ccw(pts, [a, b, p]),
                ccw(pts, [b, c, p]),
                ccw(pts, [c, a, p]),
            ],
        );
        legalize(pts, hull, &mut tris, vec![(a, b), (b, c), (c, a)]);
    }
    tris.into_iter()
        .filter(|t| orient(pts[t[0]], pts[t[1]], pts[t[2]]).abs() > 1e-6)
        .flatten()
        .collect()
}

fn legalize(pts: &[Pt], hull: usize, tris: &mut [Tri], mut stack: Vec<(usize, usize)>) {
    let is_hull_edge = |a: usize, b: usize| {
        a < hull && b < hull && (a.abs_diff(b) == 1 || a.abs_diff(b) == hull - 1)
    };
    let mut guard = 0;
    while guard < 100_000 {
        let Some((a, b)) = stack.pop() else { break };
        guard += 1;
        if is_hull_edge(a, b) {
            continue;
        }
        let ts: Vec<usize> = (0..tris.len())
            .filter(|&i| tris[i].contains(&a) && tris[i].contains(&b))
            .collect();
        let [i1, i2] = ts[..] else { continue };
        let (t1, t2) = (tris[i1], tris[i2]);
        let c = t1.into_iter().find(|&v| v != a && v != b).unwrap_or(0);
        let d = t2.into_iter().find(|&v| v != a && v != b).unwrap_or(0);
        if !in_circle(pts[a], pts[b], pts[c], pts[d]) {
            continue;
        }
        // Only flip when the quad is convex.
        if orient(pts[c], pts[d], pts[a]) * orient(pts[c], pts[d], pts[b]) >= 0.0 {
            continue;
        }
        tris[i1] = ccw(pts, [c, d, a]);
        tris[i2] = ccw(pts, [c, d, b]);
        stack.extend([(a, c), (c, b), (b, d), (d, a)]);
    }
}

/// Glues the hidden end of a limb to the body it tucks under, so a swing bends below the body
/// edge instead of sliding the cap out. `covers`: outlines of the pieces drawn over it. Fades out
/// `band` px past their edge. Weights are `(joint, weight)`.
#[must_use]
pub fn pin(
    p: Pt,
    w: &[(usize, f64)],
    anchor: usize,
    covers: &[Vec<Pt>],
    band: f64,
) -> Vec<(usize, f64)> {
    let mut depth = f64::NEG_INFINITY;
    for c in covers {
        let d = poly_dist(p, c);
        depth = depth.max(if point_in_poly(p, c) { d } else { -d });
    }
    let s = ((depth + band) / (band * 1.5)).clamp(0.0, 1.0);
    let k = s * s * (3.0 - 2.0 * s);
    if k < 0.02 {
        return w.to_vec();
    }
    // Insertion order kept, like a JavaScript Map.
    let mut out: Vec<(usize, f64)> = Vec::new();
    for &(i, v) in w {
        let v = v * (1.0 - k);
        if let Some(e) = out.iter_mut().find(|e| e.0 == i) {
            e.1 = v;
        } else {
            out.push((i, v));
        }
    }
    if let Some(e) = out.iter_mut().find(|e| e.0 == anchor) {
        e.1 += k;
    } else {
        out.push((anchor, k));
    }
    let mut top: Vec<(usize, f64)> = out.into_iter().filter(|e| e.1 >= 0.02).collect();
    top.sort_by(|a, b| b.1.total_cmp(&a.1));
    top.truncate(4);
    let sum: f64 = top.iter().map(|e| e.1).fold(0.0, |t, v| t + v);
    top.into_iter()
        .map(|(i, v)| (i, js_round((v / sum) * 1e4) / 1e4))
        .collect()
}

/// `Math.round`: halves go up.
#[must_use]
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// Opaque bounds of an image (alpha > threshold): x, y, w, h, or `None` when empty.
#[must_use]
pub fn opaque_box(img: &Bitmap, threshold: u8) -> Option<[u32; 4]> {
    let (mut x0, mut y0, mut x1, mut y1) = (img.width, img.height, 0u32, 0u32);
    let mut any = false;
    for y in 0..img.height {
        for x in 0..img.width {
            if img.alpha((y * img.width + x) as usize) > threshold {
                any = true;
                x0 = x0.min(x);
                x1 = x1.max(x);
                y0 = y0.min(y);
                y1 = y1.max(y);
            }
        }
    }
    any.then(|| [x0, y0, x1 - x0 + 1, y1 - y0 + 1])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn disc(w: u32, h: u32, cx: f64, cy: f64, r: f64) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for y in 0..h {
            for x in 0..w {
                if hypot(f64::from(x) - cx, f64::from(y) - cy) <= r {
                    img.data[((y * w + x) * 4 + 3) as usize] = 255;
                }
            }
        }
        img
    }

    #[test]
    fn outlines_and_meshes_a_disc() {
        let img = disc(40, 30, 20.0, 15.0, 10.0);
        assert_eq!(opaque_box(&img, 8), Some([10, 5, 21, 21]));
        let hull = outline(&img, 1.5, 6.0, 2);
        assert!(hull.len() >= 8, "{}", hull.len());
        assert!(point_in_poly([20.0, 15.0], &hull));
        assert!(!point_in_poly([1.0, 1.0], &hull));
        let mut pts = hull.clone();
        pts.push([20.0, 15.0]);
        pts.push([16.0, 15.0]);
        let tris = triangulate_mesh(&pts, hull.len());
        assert_eq!(tris.len() % 3, 0);
        // Every point is used and the triangles cover the hull's area.
        for i in 0..pts.len() {
            assert!(tris.contains(&i), "point {i} unused");
        }
        let area = |t: &[usize]| orient(pts[t[0]], pts[t[1]], pts[t[2]]).abs() / 2.0;
        let total: f64 = tris.chunks_exact(3).map(area).sum();
        let mut hull_area = 0.0;
        for i in 0..hull.len() {
            let (a, b) = (hull[i], hull[(i + 1) % hull.len()]);
            hull_area += a[0] * b[1] - b[0] * a[1];
        }
        assert!((total - hull_area.abs() / 2.0).abs() < 1e-6);
    }

    #[test]
    fn pin_moves_weight_to_the_anchor_under_a_cover() {
        let cover = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let w = pin(
            [5.0, 5.0],
            &[(1, 1.0)],
            0,
            std::slice::from_ref(&cover),
            4.0,
        );
        assert_eq!(w, vec![(0, 1.0)]);
        let far = pin([50.0, 50.0], &[(1, 1.0)], 0, &[cover], 4.0);
        assert_eq!(far, vec![(1, 1.0)]);
    }
}
