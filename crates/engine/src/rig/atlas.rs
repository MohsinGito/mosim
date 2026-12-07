//! Atlas packing (doc 19, engine split, control 16): the parts a rig draws, whitespace stripped, on one
//! page. Two ways to pack: `Shelf` (rows, the first packer's exact layout) and `MaxRects` (free
//! rectangles, best short side fit, the way atlas packers such as Spine's fill a page), with the
//! settings Spine's export files use (`docs/learning/…/examples/export/atlas-*.json`): padding,
//! edge padding, power-of-two and square pages, size limits, rotation and premultiplied alpha.

#![allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::geom;
use super::png::Bitmap;

/// Where one picture sits on the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub x: u32,
    pub y: u32,
    /// Size on the page before rotation (the opaque box).
    pub w: u32,
    pub h: u32,
    /// Opaque box offset inside the original picture, from its bottom-left (y up).
    pub off_x: u32,
    pub off_y: i64,
    pub orig_w: u32,
    pub orig_h: u32,
    /// Stored turned 90° clockwise on the page.
    pub rotate: bool,
}

impl Region {
    /// `[x, y, w, h, offX, offY, origW, origH]`, as the shipped rig keeps it.
    #[must_use]
    pub fn shipped(&self) -> Vec<i64> {
        vec![
            i64::from(self.x),
            i64::from(self.y),
            i64::from(self.w),
            i64::from(self.h),
            i64::from(self.off_x),
            self.off_y,
            i64::from(self.orig_w),
            i64::from(self.orig_h),
        ]
    }
}

/// How to fill the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Packing {
    /// Rows by height (the first packer's exact layout).
    #[default]
    Shelf,
    /// Free rectangles, best short side fit.
    MaxRects,
}

/// Packing settings.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub packing: Packing,
    /// Pixels between pictures.
    pub padding: u32,
    /// Also keep `padding` from the page edge (`MaxRects`; Shelf always does).
    pub edge_padding: bool,
    /// Largest page side.
    pub max_width: u32,
    pub max_height: u32,
    /// Smallest page side (`MaxRects`).
    pub min_width: u32,
    pub min_height: u32,
    /// Page sides are powers of two (`MaxRects`; Shelf's height always is).
    pub pot: bool,
    /// Square pages (`MaxRects`).
    pub square: bool,
    /// May turn a picture 90° to fit (`MaxRects`). The player must read turned regions.
    pub rotation: bool,
    /// Page colours multiplied by alpha.
    pub premultiply: bool,
    /// Packs each picture's opaque box (its clear margin comes back through the offsets); off
    /// keeps the whole canvas, for art whose canvas matters (9-slices).
    #[serde(default = "yes")]
    pub trim: bool,
}

fn yes() -> bool {
    true
}

impl Default for Options {
    /// The first packer: shelves, 2 px apart, up to 4096 wide, straight alpha.
    fn default() -> Self {
        Self {
            packing: Packing::Shelf,
            padding: 2,
            edge_padding: true,
            max_width: 4096,
            max_height: 4096,
            min_width: 64,
            min_height: 64,
            pot: true,
            square: false,
            rotation: false,
            premultiply: false,
            trim: true,
        }
    }
}

impl Options {
    /// Settings from one of Spine's atlas export files (`atlas-1.0.json`…): `MaxRects` with its
    /// padding, page limits, power-of-two, square, rotation and premultiplied alpha.
    #[must_use]
    pub fn spine(settings: &Value) -> Self {
        let num = |k: &str, d: u32| {
            settings
                .get(k)
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok())
                .unwrap_or(d)
        };
        let flag = |k: &str, d: bool| settings.get(k).and_then(Value::as_bool).unwrap_or(d);
        Self {
            packing: Packing::MaxRects,
            padding: num("paddingX", 2).max(num("paddingY", 2)),
            edge_padding: flag("edgePadding", true),
            max_width: num("maxWidth", 2048),
            max_height: num("maxHeight", 2048),
            min_width: num("minWidth", 16),
            min_height: num("minHeight", 16),
            pot: flag("pot", true),
            square: flag("square", false),
            rotation: flag("rotation", false),
            premultiply: flag("premultiplyAlpha", false),
            trim: true,
        }
    }
}

/// A packed page and each picture's region, in the order given.
#[derive(Debug, Clone, PartialEq)]
pub struct Packed {
    pub page: Bitmap,
    pub regions: Vec<(String, Region)>,
}

/// The opaque box of a picture as a region of its own (whole picture when it is clear).
#[must_use]
pub fn box_region(img: &Bitmap) -> Region {
    let [x, y, w, h] = geom::opaque_box(img, 8).unwrap_or([0, 0, img.width, img.height]);
    Region {
        x,
        y,
        w: w.max(1),
        h: h.max(1),
        off_x: x,
        off_y: i64::from(img.height) - i64::from(y) - i64::from(h),
        orig_w: img.width,
        orig_h: img.height,
        rotate: false,
    }
}

/// The whole picture as a region, clear margin included.
fn whole_region(img: &Bitmap) -> Region {
    Region {
        x: 0,
        y: 0,
        w: img.width.max(1),
        h: img.height.max(1),
        off_x: 0,
        off_y: 0,
        orig_w: img.width,
        orig_h: img.height,
        rotate: false,
    }
}

/// Where each item goes: x, y and whether it is turned.
type Spots = Vec<(u32, u32, bool)>;

struct Item<'a> {
    name: &'a str,
    img: &'a Bitmap,
    src: Region,
}

/// Packs pictures (opaque boxes only) onto one page. `None` when `MaxRects` can't fit them under
/// the size limits.
#[must_use]
pub fn pack(images: &[(String, Bitmap)], options: &Options) -> Option<Packed> {
    let mut items: Vec<Item<'_>> = images
        .iter()
        .map(|(name, img)| Item {
            name,
            img,
            src: if options.trim {
                box_region(img)
            } else {
                whole_region(img)
            },
        })
        .collect();
    let (width, height, spots) = match options.packing {
        Packing::Shelf => shelf(&mut items, options),
        Packing::MaxRects => max_rects(&mut items, options)?,
    };
    let mut page = Bitmap::blank(width, height);
    let mut regions = Vec::with_capacity(items.len());
    for (item, (px, py, rotate)) in items.iter().zip(spots) {
        blit(&mut page, item.img, &item.src, px, py, rotate);
        regions.push((
            item.name.to_owned(),
            Region {
                x: px,
                y: py,
                rotate,
                ..item.src
            },
        ));
    }
    if options.premultiply {
        premultiply(&mut page);
    }
    // Back in the order given.
    let order: Vec<&str> = images.iter().map(|(n, _)| n.as_str()).collect();
    regions.sort_by_key(|(n, _)| order.iter().position(|o| o == n));
    Some(Packed { page, regions })
}

/// Shelves: tallest first, rows 2 px apart, a page about 1.3× the parts' area wide (a power of
/// two up to the limit, or the widest part), as tall as needed in powers of two.
fn shelf(items: &mut [Item<'_>], o: &Options) -> (u32, u32, Spots) {
    let pad = o.padding;
    items.sort_by(|a, b| b.src.h.cmp(&a.src.h).then(b.src.w.cmp(&a.src.w)));
    let area: f64 = items
        .iter()
        .map(|b| f64::from(b.src.w + pad) * f64::from(b.src.h + pad))
        .sum();
    let mut width = 64u32;
    while width < o.max_width && f64::from(width) * f64::from(width) < area * 1.3 {
        width *= 2;
    }
    width = items
        .iter()
        .map(|b| b.src.w + pad * 2)
        .fold(width, u32::max);
    let (mut x, mut y, mut row) = (pad, pad, 0);
    let mut spots = Vec::with_capacity(items.len());
    for b in items.iter() {
        if x + b.src.w + pad > width {
            x = pad;
            y += row + pad;
            row = 0;
        }
        spots.push((x, y, false));
        x += b.src.w + pad;
        row = row.max(b.src.h);
    }
    let mut height = 64u32;
    while height < y + row + pad {
        height *= 2;
    }
    (width, height, spots)
}

#[derive(Debug, Clone, Copy)]
struct Rect {
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}

impl Rect {
    fn contains(&self, o: &Rect) -> bool {
        o.x >= self.x
            && o.y >= self.y
            && o.x + o.w <= self.x + self.w
            && o.y + o.h <= self.y + self.h
    }
}

/// Places every item on a `w × h` page (padding included in each item), or `None`.
fn fill(items: &[Item<'_>], w: u32, h: u32, o: &Options) -> Option<Spots> {
    let edge = if o.edge_padding { o.padding } else { 0 };
    // Each item takes its size plus padding on the right and bottom; the page loses the
    // right/bottom padding back so the last item may touch the edge padding.
    let inner_w = (w + o.padding).checked_sub(edge * 2)?;
    let inner_h = (h + o.padding).checked_sub(edge * 2)?;
    let mut free = vec![Rect {
        x: 0,
        y: 0,
        w: inner_w,
        h: inner_h,
    }];
    let mut spots = vec![(0, 0, false); items.len()];
    // Biggest first; the original order breaks ties.
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by_key(|&i| {
        let r = &items[i].src;
        (
            std::cmp::Reverse(r.w.max(r.h)),
            std::cmp::Reverse(r.w * r.h),
        )
    });
    for i in order {
        let r = &items[i].src;
        let mut best: Option<(u32, u32, Rect, bool)> = None;
        for f in &free {
            for turn in [false, true] {
                if turn && (!o.rotation || r.w == r.h) {
                    continue;
                }
                let (iw, ih) = if turn { (r.h, r.w) } else { (r.w, r.h) };
                let (iw, ih) = (iw + o.padding, ih + o.padding);
                if iw > f.w || ih > f.h {
                    continue;
                }
                let short = (f.w - iw).min(f.h - ih);
                let long = (f.w - iw).max(f.h - ih);
                if best.is_none_or(|(s, l, _, _)| (short, long) < (s, l)) {
                    best = Some((
                        short,
                        long,
                        Rect {
                            x: f.x,
                            y: f.y,
                            w: iw,
                            h: ih,
                        },
                        turn,
                    ));
                }
            }
        }
        let (_, _, used, turn) = best?;
        spots[i] = (used.x + edge, used.y + edge, turn);
        // Split every free rectangle the placed one overlaps.
        let mut next = Vec::with_capacity(free.len() + 4);
        for f in free {
            let overlaps = used.x < f.x + f.w
                && used.x + used.w > f.x
                && used.y < f.y + f.h
                && used.y + used.h > f.y;
            if !overlaps {
                next.push(f);
                continue;
            }
            if used.x > f.x {
                next.push(Rect {
                    w: used.x - f.x,
                    ..f
                });
            }
            if used.x + used.w < f.x + f.w {
                next.push(Rect {
                    x: used.x + used.w,
                    w: f.x + f.w - (used.x + used.w),
                    ..f
                });
            }
            if used.y > f.y {
                next.push(Rect {
                    h: used.y - f.y,
                    ..f
                });
            }
            if used.y + used.h < f.y + f.h {
                next.push(Rect {
                    y: used.y + used.h,
                    h: f.y + f.h - (used.y + used.h),
                    ..f
                });
            }
        }
        // Drop rectangles inside others.
        let mut kept: Vec<Rect> = Vec::with_capacity(next.len());
        for (a, ra) in next.iter().enumerate() {
            let inside = next
                .iter()
                .enumerate()
                .any(|(b, rb)| a != b && rb.contains(ra) && !(ra.contains(rb) && b > a));
            if !inside {
                kept.push(*ra);
            }
        }
        free = kept;
    }
    Some(spots)
}

/// `MaxRects`: the smallest page (powers of two when `pot`) that holds everything.
fn max_rects(items: &mut [Item<'_>], o: &Options) -> Option<(u32, u32, Spots)> {
    let grow = |v: u32| if o.pot { v.next_power_of_two() } else { v };
    let edge = if o.edge_padding { o.padding * 2 } else { 0 };
    // The narrowest each side can be: the widest (tallest) part, or its short side when parts
    // may turn.
    let need = |side: fn(&Region) -> u32| {
        items
            .iter()
            .map(|i| {
                if o.rotation {
                    i.src.w.min(i.src.h)
                } else {
                    side(&i.src)
                }
            })
            .max()
            .unwrap_or(1)
    };
    let widest = need(|r| r.w);
    let tallest = need(|r| r.h);
    let area: u64 = items
        .iter()
        .map(|i| u64::from(i.src.w + o.padding) * u64::from(i.src.h + o.padding))
        .sum();
    let mut w = grow((widest + edge).max(o.min_width));
    let mut h = grow((tallest + edge).max(o.min_height));
    // Grow the shorter side until the area could fit, then try, growing on failure.
    loop {
        if o.square {
            let s = w.max(h);
            (w, h) = (s, s);
        }
        if w > o.max_width || h > o.max_height {
            return None;
        }
        if u64::from(w) * u64::from(h) >= area
            && let Some(spots) = fill(items, w, h, o)
        {
            return Some((w, h, spots));
        }
        let step = |v: u32| {
            if o.pot {
                v * 2
            } else {
                v + v.div_ceil(8).max(1)
            }
        };
        if (w <= h && step(w) <= o.max_width) || step(h) > o.max_height {
            w = step(w);
        } else {
            h = step(h);
        }
    }
}

/// Copies a picture's opaque box onto the page at `(px, py)`, turned 90° clockwise if asked.
fn blit(page: &mut Bitmap, img: &Bitmap, r: &Region, px: u32, py: u32, rotate: bool) {
    let (pw, ph) = (page.width as usize, page.height as usize);
    let iw = img.width as usize;
    for row in 0..r.h as usize {
        for col in 0..r.w as usize {
            let (sx, sy) = (r.x as usize + col, r.y as usize + row);
            if sx >= iw || sy >= img.height as usize {
                continue;
            }
            let (dx, dy) = if rotate {
                (px as usize + (r.h as usize - 1 - row), py as usize + col)
            } else {
                (px as usize + col, py as usize + row)
            };
            if dx >= pw || dy >= ph {
                continue;
            }
            let s = (sy * iw + sx) * 4;
            let d = (dy * pw + dx) * 4;
            page.data[d..d + 4].copy_from_slice(&img.data[s..s + 4]);
        }
    }
}

fn premultiply(page: &mut Bitmap) {
    for px in page.data.chunks_exact_mut(4) {
        let a = u32::from(px[3]);
        for c in &mut px[..3] {
            *c = ((u32::from(*c) * a + 127) / 255) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, inset: u32) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for y in inset..h - inset {
            for x in inset..w - inset {
                let o = ((y * w + x) * 4) as usize;
                img.data[o..o + 4].copy_from_slice(&[200, 100, 50, 255]);
            }
        }
        img
    }

    fn overlaps(a: &Region, b: &Region) -> bool {
        let size = |r: &Region| if r.rotate { (r.h, r.w) } else { (r.w, r.h) };
        let (aw, ah) = size(a);
        let (bw, bh) = size(b);
        a.x < b.x + bw && a.x + aw > b.x && a.y < b.y + bh && a.y + ah > b.y
    }

    fn many() -> Vec<(String, Bitmap)> {
        (0..30)
            .map(|i| {
                (
                    format!("p{i}"),
                    solid(20 + (i * 37) % 90, 15 + (i * 53) % 120, 3),
                )
            })
            .collect()
    }

    #[test]
    fn max_rects_packs_without_overlap_and_smaller_than_shelves() {
        let images = many();
        let shelf = pack(&images, &Options::default()).unwrap();
        for rotation in [false, true] {
            let o = Options {
                packing: Packing::MaxRects,
                rotation,
                ..Options::default()
            };
            let packed = pack(&images, &o).unwrap();
            assert_eq!(packed.regions.len(), images.len());
            for (i, (_, a)) in packed.regions.iter().enumerate() {
                let (w, h) = if a.rotate { (a.h, a.w) } else { (a.w, a.h) };
                assert!(a.x >= 2 && a.y >= 2, "edge padding");
                assert!(a.x + w + 2 <= packed.page.width && a.y + h + 2 <= packed.page.height);
                for (_, b) in &packed.regions[i + 1..] {
                    assert!(!overlaps(a, b), "{a:?} {b:?}");
                }
            }
            let area = |p: &Packed| u64::from(p.page.width) * u64::from(p.page.height);
            assert!(area(&packed) <= area(&shelf), "{rotation}");
        }
    }
}
