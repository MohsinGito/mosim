//! Prettify: lays a board out neatly without changing what it says, saved to its files
//! (`positions.json`, and each group's `size`). `mosim board place` runs it after placing, unless
//! the agent asks for its spots as they are.
//!
//! Each item stays in its group. Items linked by arrows become a flow, left to right in the
//! arrows' direction, ordered so lines cross as little as they can (a layered layout); an item
//! sitting right by one of them (its picture) comes along under it. Everything else keeps its
//! reading order (rows top to bottom, left to right). Rows get even gaps and line up on the left,
//! groups hug what they hold, and nothing overlaps.

use std::collections::{BTreeMap, HashMap};

use super::read::size_of;
use super::{Board, Item, ItemType};

/// The gap between items, across and down.
const GAP: f64 = 40.0;
/// The gap between a flow's columns: room for the arrows' words.
const COL_GAP: f64 = 160.0;
/// Room inside a group, around what it holds.
const PAD: f64 = 32.0;
/// Room for a group's name, drawn just above its box.
const TITLE: f64 = 44.0;
/// How close an unlinked item must sit to a linked one to come along with it.
const NEAR: f64 = 80.0;
/// Rounds of reordering a flow's columns to untangle its lines.
const SWEEPS: usize = 6;
/// The smallest a group is made.
const MIN_GROUP: [f64; 2] = [120.0, 80.0];
/// Where unplaced items go, as the UI puts them: a row above the highest placed item.
const LOOSE_GAP: f64 = 56.0;

/// A note as the UI draws it (`Items.tsx`): 16px words at 1.45, padded 16 across and 12/14 down,
/// as wide as its words up to 300 (at least 170) when it has no size of its own; its box hugs its
/// words. Measured from the words, so a note that says more than its `size` doesn't spill.
const NOTE_CHAR_W: f64 = 8.6;
const NOTE_LINE: f64 = 23.2;
const NOTE_PAD_X: f64 = 32.0;
const NOTE_PAD_Y: f64 = 26.0;
const NOTE_TITLE: f64 = 29.0;
const NOTE_BY: f64 = 26.0;
const NOTE_W: [f64; 2] = [170.0, 300.0];
const NOTE_MIN_H: f64 = 72.0;

fn count(n: usize) -> f64 {
    f64::from(u32::try_from(n).unwrap_or(u32::MAX))
}

/// A note's box as drawn.
fn note_size(item: &Item) -> [f64; 2] {
    let text = item.text.as_deref().unwrap_or_default();
    let longest = text.lines().map(|l| l.chars().count()).max().unwrap_or(0);
    let w = item.size.map_or_else(
        || (count(longest) * NOTE_CHAR_W + NOTE_PAD_X).clamp(NOTE_W[0], NOTE_W[1]),
        |s| s[0].max(NOTE_W[0]),
    );
    let per_line = ((w - NOTE_PAD_X) / NOTE_CHAR_W).floor().max(1.0);
    let lines: f64 = text
        .lines()
        .map(|l| (count(l.chars().count()) / per_line).ceil().max(1.0))
        .sum();
    let h = NOTE_PAD_Y
        + lines * NOTE_LINE
        + if item.title.is_some() {
            NOTE_TITLE
        } else {
            0.0
        }
        + if item.by.as_deref() == Some("agent") {
            NOTE_BY
        } else {
            0.0
        };
    [w, h.max(NOTE_MIN_H)]
}

#[derive(Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

struct Node {
    id: String,
    group: bool,
    /// As saved: what reading order is read from.
    saved: Rect,
    /// As drawn (words make notes taller): what's packed.
    w: f64,
    h: f64,
    parent: Option<usize>,
    kids: Vec<usize>,
    /// Each kid's place, from this node's top-left.
    at: Vec<(usize, f64, f64)>,
}

/// Something packed in rows: one node, or a flow of them, with where it sat as saved.
struct Unit {
    x: f64,
    y: f64,
    /// Its saved height (reading rows compare it).
    sh: f64,
    w: f64,
    h: f64,
    group: bool,
    parts: Vec<(usize, f64, f64)>,
}

struct Packed {
    at: Vec<(usize, f64, f64)>,
    w: f64,
    h: f64,
    first_has_group: bool,
}

struct Layout {
    nodes: Vec<Node>,
    by_id: HashMap<String, usize>,
    arrows: Vec<(String, String)>,
}

fn gap_between(a: Rect, b: Rect) -> f64 {
    let dx = (a.x - (b.x + b.w)).max(b.x - (a.x + a.w)).max(0.0);
    let dy = (a.y - (b.y + b.h)).max(b.y - (a.y + a.h)).max(0.0);
    dx.max(dy)
}

/// Units in reading order, as rows: a unit joins the row when its top is above the middle of the
/// row's shortest one; each row runs left to right.
fn reading_rows(mut units: Vec<Unit>) -> Vec<Vec<Unit>> {
    units.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x)));
    let mut rows: Vec<Vec<Unit>> = Vec::new();
    let (mut top, mut min_h) = (0.0, 0.0);
    for u in units {
        match rows.last_mut() {
            Some(row) if u.y < top + min_h / 2.0 => {
                min_h = f64::min(min_h, u.sh);
                row.push(u);
            }
            _ => {
                top = u.y;
                min_h = u.sh;
                rows.push(vec![u]);
            }
        }
    }
    for row in &mut rows {
        row.sort_by(|a, b| a.x.total_cmp(&b.x));
    }
    rows
}

/// Packs units in rows from (0, 0).
fn pack(units: Vec<Unit>) -> Packed {
    let rows = reading_rows(units);
    let first_has_group = rows.first().is_some_and(|r| r.iter().any(|u| u.group));
    let mut at = Vec::new();
    let (mut y, mut w) = (0.0_f64, 0.0_f64);
    for (i, row) in rows.iter().enumerate() {
        // A row holding a group leaves room above for its name (the first row: its container does).
        if i > 0 {
            y += GAP
                + if row.iter().any(|u| u.group) {
                    TITLE
                } else {
                    0.0
                };
        }
        let (mut x, mut h) = (0.0_f64, 0.0_f64);
        for u in row {
            at.extend(u.parts.iter().map(|&(n, dx, dy)| (n, x + dx, y + dy)));
            x += u.w + GAP;
            h = h.max(u.h);
        }
        w = w.max(x - GAP);
        y += h;
    }
    Packed {
        at,
        w,
        h: y,
        first_has_group,
    }
}

/// The arrows with loops broken: an arrow back to a node still being walked (from the starts, in
/// reading order) is read the other way round, so the rest never loop.
fn forward_edges(reading: &[usize], edges: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let mut out: HashMap<usize, Vec<usize>> = HashMap::new();
    for &(a, b) in edges {
        out.entry(a).or_default().push(b);
    }
    let mut state: HashMap<usize, u8> = HashMap::new();
    let mut forward: Vec<(usize, usize)> = Vec::new();
    let into: Vec<usize> = edges.iter().map(|e| e.1).collect();
    let starts = reading
        .iter()
        .filter(|n| !into.contains(n))
        .chain(reading.iter());
    for &s in starts {
        if state.contains_key(&s) {
            continue;
        }
        // Walked without recursion: (node, next out-edge to look at).
        let mut stack = vec![(s, 0)];
        state.insert(s, 1);
        while let Some(top) = stack.last_mut() {
            let n = top.0;
            let next = out.get(&n).and_then(|o| o.get(top.1)).copied();
            top.1 += 1;
            match next {
                None => {
                    state.insert(n, 2);
                    stack.pop();
                }
                Some(m) if state.get(&m) == Some(&1) => forward.push((m, n)),
                Some(m) => {
                    forward.push((n, m));
                    if let std::collections::hash_map::Entry::Vacant(e) = state.entry(m) {
                        e.insert(1);
                        stack.push((m, 0));
                    }
                }
            }
        }
    }
    forward
}

/// A flow's columns: each node at the longest way in (the forward arrows never loop), each
/// column's order the middle of where its neighbours sit, swept both ways.
fn columns(reading: &[usize], forward: &[(usize, usize)]) -> Vec<Vec<usize>> {
    let mut depth: HashMap<usize, usize> = reading.iter().map(|&n| (n, 0)).collect();
    for _ in 0..reading.len() {
        let mut moved = false;
        for &(a, b) in forward {
            let d = depth[&a] + 1;
            if a != b && depth[&b] < d {
                depth.insert(b, d);
                moved = true;
            }
        }
        if !moved {
            break;
        }
    }
    let mut cols: Vec<Vec<usize>> = Vec::new();
    for &n in reading {
        let d = depth[&n];
        if cols.len() <= d {
            cols.resize_with(d + 1, Vec::new);
        }
        cols[d].push(n);
    }
    // Order in each column: the middle of where its neighbours sit, swept both ways.
    let mut near: HashMap<usize, Vec<usize>> = HashMap::new();
    for &(a, b) in forward {
        near.entry(a).or_default().push(b);
        near.entry(b).or_default().push(a);
    }
    let mut index: HashMap<usize, f64> = HashMap::new();
    let reindex = |cols: &[Vec<usize>], index: &mut HashMap<usize, f64>| {
        for c in cols {
            for (i, &n) in c.iter().enumerate() {
                index.insert(n, count(i));
            }
        }
    };
    reindex(&cols, &mut index);
    for s in 0..SWEEPS {
        let down = s % 2 == 0;
        let order: Vec<usize> = if down {
            (0..cols.len()).collect()
        } else {
            (0..cols.len()).rev().collect()
        };
        for ci in order {
            let key: HashMap<usize, f64> = cols[ci]
                .iter()
                .map(|&n| {
                    let ns: Vec<f64> = near
                        .get(&n)
                        .into_iter()
                        .flatten()
                        .filter(|m| depth[*m] != ci && (depth[*m] < ci) == down)
                        .map(|m| index[m])
                        .collect();
                    let k = if ns.is_empty() {
                        index[&n]
                    } else {
                        ns.iter().sum::<f64>() / count(ns.len())
                    };
                    (n, k)
                })
                .collect();
            cols[ci].sort_by(|a, b| key[a].total_cmp(&key[b]));
            reindex(&cols, &mut index);
        }
    }
    cols
}

/// The flow `n` is in (joined sets, by their first member).
fn find(root: &mut HashMap<usize, usize>, n: usize) -> usize {
    let r = root.get(&n).copied().unwrap_or(n);
    if r == n {
        return n;
    }
    let top = find(root, r);
    root.insert(n, top);
    top
}

impl Layout {
    fn unit_of(&self, n: usize) -> Unit {
        let node = &self.nodes[n];
        Unit {
            x: node.saved.x,
            y: node.saved.y,
            sh: node.saved.h,
            w: node.w,
            h: node.h,
            group: node.group,
            parts: vec![(n, 0.0, 0.0)],
        }
    }

    fn reading(&self, list: &mut [usize]) {
        list.sort_by(|&a, &b| {
            let (a, b) = (self.nodes[a].saved, self.nodes[b].saved);
            a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x))
        });
    }

    /// A flow as one unit: columns by arrow depth (loops broken where they turn back), each
    /// column's order swept to sit by its neighbours, columns centred on each other. Each node's
    /// companions stack under it.
    fn flow_unit(
        &self,
        members: &[usize],
        edges: &[(usize, usize)],
        extra: &HashMap<usize, Vec<usize>>,
    ) -> Unit {
        let mut reading = members.to_vec();
        self.reading(&mut reading);
        let forward = forward_edges(&reading, edges);
        let cols = columns(&reading, &forward);
        // Places: each cell is a node with its companions under it.
        let cell = |n: usize| {
            let more = extra.get(&n).map_or(&[][..], Vec::as_slice);
            let w = more
                .iter()
                .fold(self.nodes[n].w, |w, &m| w.max(self.nodes[m].w));
            let h = more
                .iter()
                .fold(self.nodes[n].h, |h, &m| h + GAP + self.nodes[m].h);
            (w, h, more)
        };
        let col_w: Vec<f64> = cols
            .iter()
            .map(|c| c.iter().fold(0.0, |w, &n| f64::max(w, cell(n).0)))
            .collect();
        let col_h: Vec<f64> = cols
            .iter()
            .map(|c| c.iter().map(|&n| cell(n).1).sum::<f64>() + GAP * count(c.len() - 1))
            .collect();
        let h = col_h.iter().copied().fold(0.0, f64::max);
        let mut parts = Vec::new();
        let mut x = 0.0;
        for (ci, c) in cols.iter().enumerate() {
            let cw = col_w[ci];
            let mut y = ((h - col_h[ci]) / 2.0).round();
            for &n in c {
                let (_, ch, more) = cell(n);
                parts.push((n, x + ((cw - self.nodes[n].w) / 2.0).round(), y));
                let mut my = y + self.nodes[n].h;
                for &m in more {
                    my += GAP;
                    parts.push((m, x + ((cw - self.nodes[m].w) / 2.0).round(), my));
                    my += self.nodes[m].h;
                }
                y += ch + GAP;
            }
            x += cw + COL_GAP;
        }
        let saved = parts.iter().map(|p| self.nodes[p.0].saved);
        let (sx, sy, sh) = saved.fold((f64::MAX, f64::MAX, f64::MAX), |(x, y, h), r| {
            (x.min(r.x), y.min(r.y), h.min(r.h))
        });
        Unit {
            x: sx,
            y: sy,
            sh,
            w: x - COL_GAP,
            h,
            group: false,
            parts,
        }
    }

    /// Lays out a container's kids: each set of items linked by arrows as a flow (with the
    /// unlinked items right by them), the rest as they are; then all of it in reading rows.
    fn arrange(&self, kids: &[usize]) -> Packed {
        // An arrow's end, as the kid of this container it's in (a group's own arrows don't count).
        let lift = |id: &str| {
            let mut n = self.by_id.get(id).copied();
            while let Some(i) = n {
                if kids.contains(&i) {
                    break;
                }
                n = self.nodes[i].parent;
            }
            n.filter(|&i| !self.nodes[i].group)
        };
        let edges: Vec<(usize, usize)> = self
            .arrows
            .iter()
            .filter_map(|(f, t)| Some((lift(f)?, lift(t)?)))
            .filter(|(a, b)| a != b)
            .collect();
        // Flows: the items linked together.
        let mut root: HashMap<usize, usize> = HashMap::new();
        for &(a, b) in &edges {
            let (ra, rb) = (find(&mut root, a), find(&mut root, b));
            if ra != rb {
                root.insert(ra, rb);
            }
        }
        let mut linked: Vec<usize> = edges.iter().flat_map(|&(a, b)| [a, b]).collect();
        linked.sort_unstable();
        linked.dedup();
        // Unlinked items sitting right by a linked one go with it: the one just left of it in its
        // row first (a picture follows its screen, as it's read), else the nearest.
        let mut extra: HashMap<usize, Vec<usize>> = HashMap::new();
        let mut rest = Vec::new();
        for &n in kids {
            if linked.contains(&n) {
                continue;
            }
            let r = self.nodes[n].saved;
            let left_of = |m: usize| {
                let s = self.nodes[m].saved;
                s.x + s.w <= r.x + 1.0 && s.y < r.y + r.h && r.y < s.y + s.h
            };
            let mut best = None;
            if !self.nodes[n].group {
                for row_first in [true, false] {
                    let mut best_gap = NEAR;
                    for &m in &linked {
                        let g = gap_between(r, self.nodes[m].saved);
                        if (!row_first || left_of(m)) && g <= best_gap {
                            best = Some(m);
                            best_gap = g;
                        }
                    }
                    if best.is_some() {
                        break;
                    }
                }
            }
            match best {
                Some(m) => extra.entry(m).or_default().push(n),
                None => rest.push(n),
            }
        }
        for list in extra.values_mut() {
            self.reading(list);
        }
        let mut flows: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for &n in &linked {
            flows.entry(find(&mut root, n)).or_default().push(n);
        }
        let mut units: Vec<Unit> = flows
            .values()
            .map(|members| {
                let own: Vec<(usize, usize)> = edges
                    .iter()
                    .filter(|e| members.contains(&e.0))
                    .copied()
                    .collect();
                self.flow_unit(members, &own, &extra)
            })
            .collect();
        units.extend(rest.iter().map(|&n| self.unit_of(n)));
        pack(units)
    }

    /// Sizes a node from its kids, bottom up: a group hugs what it holds.
    fn measure(&mut self, n: usize) {
        for k in self.nodes[n].kids.clone() {
            self.measure(k);
        }
        if !self.nodes[n].group || self.nodes[n].kids.is_empty() {
            return;
        }
        let p = self.arrange(&self.nodes[n].kids);
        let top = PAD + if p.first_has_group { TITLE } else { 0.0 };
        let node = &mut self.nodes[n];
        node.at =
            p.at.iter()
                .map(|&(k, x, y)| (k, x + PAD, y + top))
                .collect();
        node.w = MIN_GROUP[0].max(p.w + PAD * 2.0);
        node.h = MIN_GROUP[1].max(p.h + top + PAD);
    }

    fn place(&self, n: usize, x: f64, y: f64, out: &mut BTreeMap<String, Spot>) {
        let node = &self.nodes[n];
        out.insert(
            node.id.clone(),
            Spot {
                at: [x.round(), y.round()],
                size: node.group.then(|| [node.w.round(), node.h.round()]),
            },
        );
        for &(k, kx, ky) in &node.at {
            self.place(k, x + kx, y + ky, out);
        }
    }
}

/// Where an item goes, and a group's new size.
#[derive(Debug, Clone, PartialEq)]
pub struct Spot {
    pub at: [f64; 2],
    pub size: Option<[f64; 2]>,
}

/// Every item's new place (arrows have none), tidied.
#[must_use]
pub fn tidy(board: &Board) -> BTreeMap<String, Spot> {
    let shown: Vec<&Item> = board
        .items
        .iter()
        .filter(|i| i.kind != ItemType::Arrow)
        .collect();
    // Unplaced items sit as the UI shows them: a row above the highest placed one.
    let top = shown
        .iter()
        .filter_map(|i| i.at.map(|a| a[1]))
        .reduce(f64::min)
        .unwrap_or(0.0);
    let mut loose_x = 0.0;
    let mut nodes: Vec<Node> = Vec::new();
    for item in &shown {
        let [w, h] = size_of(item);
        let [x, y] = item.at.unwrap_or_else(|| {
            let at = [loose_x, top - LOOSE_GAP - h];
            loose_x += w + LOOSE_GAP;
            at
        });
        let [dw, dh] = if item.kind == ItemType::Note {
            note_size(item)
        } else {
            [w, h]
        };
        nodes.push(Node {
            id: item.id.clone(),
            group: item.kind == ItemType::Group,
            saved: Rect { x, y, w, h },
            w: dw,
            h: dh,
            parent: None,
            kids: Vec::new(),
            at: Vec::new(),
        });
    }
    // Each item's group: the smallest bigger group its middle lies in (the board's own rule).
    let area = |n: &Node| n.saved.w * n.saved.h;
    let mut roots = Vec::new();
    for i in 0..nodes.len() {
        let r = nodes[i].saved;
        let (cx, cy) = (r.x + r.w / 2.0, r.y + r.h / 2.0);
        let mut parent: Option<usize> = None;
        for (g, gn) in nodes.iter().enumerate() {
            let b = gn.saved;
            if g == i || !gn.group || area(gn) <= area(&nodes[i]) {
                continue;
            }
            if cx < b.x || cx > b.x + b.w || cy < b.y || cy > b.y + b.h {
                continue;
            }
            if parent.is_none_or(|p| area(gn) < area(&nodes[p])) {
                parent = Some(g);
            }
        }
        nodes[i].parent = parent;
        match parent {
            Some(p) => nodes[p].kids.push(i),
            None => roots.push(i),
        }
    }
    let by_id = nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.clone(), i))
        .collect();
    let arrows = board
        .items
        .iter()
        .filter(|i| i.kind == ItemType::Arrow)
        .filter_map(|i| Some((i.from.clone()?, i.to.clone()?)))
        .collect();
    let mut layout = Layout {
        nodes,
        by_id,
        arrows,
    };
    for &r in &roots {
        layout.measure(r);
    }
    let mut out = BTreeMap::new();
    if roots.is_empty() {
        return out;
    }
    // The board starts where its placed items did: an unplaced item's spot above them only gives
    // it its turn in reading order (counting it moved the whole board up on every tidy).
    let corner = |f: fn(&Rect) -> f64| {
        roots
            .iter()
            .filter(|&&r| shown[r].at.is_some())
            .map(|&r| f(&layout.nodes[r].saved))
            .reduce(f64::min)
            .unwrap_or(0.0)
    };
    let (x0, y0) = (corner(|r| r.x), corner(|r| r.y));
    for (r, x, y) in layout.arrange(&roots).at {
        layout.place(r, x0 + x, y0 + y, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, kind: &str, at: [f64; 2], size: [f64; 2]) -> Item {
        let mut i: Item = serde_json::from_value(serde_json::json!({
            "id": id, "type": kind, "size": size, "at": at
        }))
        .unwrap();
        i.at = Some(at);
        i
    }

    fn arrow(from: &str, to: &str) -> Item {
        serde_json::from_value(serde_json::json!({
            "id": format!("{from}-{to}"), "type": "arrow", "from": from, "to": to
        }))
        .unwrap()
    }

    fn boxes(board: &Board) -> BTreeMap<String, Rect> {
        let spots = tidy(board);
        board
            .items
            .iter()
            .filter_map(|i| {
                let s = spots.get(&i.id)?;
                let [w, h] = s.size.unwrap_or(if i.kind == ItemType::Note {
                    note_size(i)
                } else {
                    size_of(i)
                });
                Some((
                    i.id.clone(),
                    Rect {
                        x: s.at[0],
                        y: s.at[1],
                        w,
                        h,
                    },
                ))
            })
            .collect()
    }

    fn overlap(a: Rect, b: Rect) -> bool {
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
    }

    #[test]
    fn groups_keep_their_items_in_reading_order_without_overlaps() {
        let mut long = item("a", "note", [40.0, 40.0], [180.0, 80.0]);
        long.text = Some("a note with far more words than its box was made for ".repeat(4));
        let board = Board {
            items: vec![
                item("g", "group", [0.0, 0.0], [600.0, 400.0]),
                long,
                item("b", "note", [40.0, 130.0], [180.0, 80.0]),
                item("c", "note", [260.0, 40.0], [180.0, 80.0]),
                item("d", "note", [900.0, 60.0], [180.0, 80.0]),
            ],
            ..Board::default()
        };
        let at = boxes(&board);
        let (group, long, below, beside, outside) = (at["g"], at["a"], at["b"], at["c"], at["d"]);
        for (x, y) in [
            (long, below),
            (long, beside),
            (below, beside),
            (group, outside),
        ] {
            assert!(!overlap(x, y));
        }
        for n in [long, below, beside] {
            assert!(
                n.x >= group.x
                    && n.y >= group.y
                    && n.x + n.w <= group.x + group.w
                    && n.y + n.h <= group.y + group.h
            );
        }
        assert!((long.y - beside.y).abs() < 1.0 && long.x < beside.x);
        assert!(below.y > long.y + long.h);
        assert!(outside.x > group.x + group.w);
    }

    #[test]
    fn unplaced_items_do_not_move_the_board() {
        let mut new = item("new", "image", [0.0, 0.0], [300.0, 900.0]);
        new.at = None;
        let board = Board {
            items: vec![item("a", "note", [100.0, 200.0], [180.0, 80.0]), new],
            ..Board::default()
        };
        let top = boxes(&board).values().map(|r| r.y).fold(f64::MAX, f64::min);
        assert!((top - 200.0).abs() < 1.0, "board top moved to {top}");
    }

    #[test]
    fn linked_items_run_left_to_right_with_their_pictures() {
        let board = Board {
            items: vec![
                item("s1", "image", [0.0, 0.0], [220.0, 300.0]),
                item("p1", "image", [240.0, 0.0], [200.0, 150.0]),
                item("s2", "image", [500.0, 0.0], [220.0, 300.0]),
                item("s3", "image", [0.0, 400.0], [220.0, 300.0]),
                item("s4", "image", [500.0, 400.0], [220.0, 300.0]),
                arrow("s1", "s3"),
                arrow("s3", "s2"),
                arrow("s2", "s4"),
                arrow("s4", "s1"),
            ],
            ..Board::default()
        };
        let b = boxes(&board);
        assert!(b["s1"].x < b["s3"].x && b["s3"].x < b["s2"].x && b["s2"].x < b["s4"].x);
        assert!(b["p1"].y > b["s1"].y + b["s1"].h && (b["p1"].x - b["s1"].x).abs() < 30.0);
        let all: Vec<Rect> = b.values().copied().collect();
        for (i, x) in all.iter().enumerate() {
            for y in &all[i + 1..] {
                assert!(!overlap(*x, *y));
            }
        }
    }
}
