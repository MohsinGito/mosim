//! A board as an agent takes it in (`mosim board status`): one picture of the whole board with a
//! number on each item, the items in reading order (top to bottom, then left to right) with
//! where each sits from the board's top-left corner, the overlaps between them as plain facts,
//! and what changed since this reader last looked.
//!
//! Only measured things: positions and sizes come from the board's files (an item without its
//! own size has its type's size, as the UI draws it), overlaps from those boxes. Nothing is
//! judged "near" or "related": the picture shows the rest.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};

use super::{Board, Item, ItemType, describe, item_hash, local_key};
use crate::error::Result;
use crate::show::file_url as url_of;

/// A mockup's width on the board (its design size, scaled); the UI's `MOCKUP_W`.
const MOCKUP_W: f64 = 220.0;
/// Positions are rounded to this, so the numbers stay short.
const ROUND: f64 = 10.0;
/// The picture's longest side, in pixels, and how much it may enlarge a small board.
const PICTURE_MAX: f64 = 1600.0;
const PICTURE_ZOOM: f64 = 1.5;
/// Room around the board's content in the picture, in pixels (the tags sit in it at the edges).
const PICTURE_PAD: f64 = 40.0;
/// A number tag's size, in pixels; it sits just outside its item's top-left corner.
const TAG: f64 = 24.0;

/// An item's box on the board, as the UI draws it.
#[must_use]
pub fn size_of(item: &Item) -> [f64; 2] {
    let size = item.size;
    match item.kind {
        ItemType::Mockup => {
            let [w, h] = size.unwrap_or([390.0, 844.0]);
            let width = (MOCKUP_W * item.scale.unwrap_or(1.0).clamp(0.2, 5.0)).round();
            [width, (width * h / w.max(1.0)).round() + 28.0]
        }
        ItemType::Note => size.unwrap_or([180.0, 120.0]),
        ItemType::Text | ItemType::Voice => size.unwrap_or([240.0, 48.0]),
        ItemType::Image => size.unwrap_or([220.0, 170.0]),
        ItemType::Sketch => size.unwrap_or([260.0, 180.0]),
        ItemType::Question => size.unwrap_or([250.0, 120.0]),
        ItemType::Group => size.unwrap_or([480.0, 320.0]),
        ItemType::Clip => size.unwrap_or([320.0, 200.0]),
        ItemType::Card => size.unwrap_or_else(|| {
            item.card
                .as_deref()
                .and_then(super::cards::kind)
                .map_or([360.0, 240.0], |k| k.size)
        }),
        ItemType::Storyboard | ItemType::Compare => super::views::size(item),
        ItemType::Arrow => [0.0, 0.0],
    }
}

/// A task's sub-plan: its `from:` items; a group among them brings everything whose middle lies
/// inside it; then the questions about those and the arrows between them. In board order (the
/// UI's `subPlan`, so the task panel shows what its agent reads).
#[must_use]
pub fn sub_plan<'a>(board: &'a Board, from: &[String]) -> Vec<&'a Item> {
    let mut ids: std::collections::BTreeSet<&str> = from
        .iter()
        .filter(|id| board.items.iter().any(|i| &i.id == *id))
        .map(String::as_str)
        .collect();
    if ids.is_empty() {
        return Vec::new();
    }
    let placed = place(board);
    let inside: Vec<&str> = placed
        .iter()
        .filter(|g| ids.contains(g.item.id.as_str()))
        .flat_map(|g| placed.iter().filter(|p| g.groups(p)))
        .map(|p| p.item.id.as_str())
        .collect();
    ids.extend(inside);
    for i in &board.items {
        if i.kind == ItemType::Question && i.about.as_deref().is_some_and(|a| ids.contains(a)) {
            ids.insert(i.id.as_str());
        }
    }
    for i in &board.items {
        if i.kind == ItemType::Arrow
            && i.from.as_deref().is_some_and(|a| ids.contains(a))
            && i.to.as_deref().is_some_and(|b| ids.contains(b))
        {
            ids.insert(i.id.as_str());
        }
    }
    board
        .items
        .iter()
        .filter(|i| ids.contains(i.id.as_str()))
        .collect()
}

/// An item with a place on the board, numbered in reading order.
struct Placed<'a> {
    n: usize,
    item: &'a Item,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Placed<'_> {
    fn contains(&self, o: &Placed<'_>) -> bool {
        o.x >= self.x
            && o.y >= self.y
            && o.x + o.w <= self.x + self.w
            && o.y + o.h <= self.y + self.h
    }

    fn overlaps(&self, o: &Placed<'_>) -> bool {
        self.x < o.x + o.w && o.x < self.x + self.w && self.y < o.y + o.h && o.y < self.y + self.h
    }

    fn is_group(&self) -> bool {
        self.item.kind == ItemType::Group
    }

    /// Whether `o` belongs to this group: its middle lies inside the group's box.
    fn groups(&self, o: &Placed<'_>) -> bool {
        let (cx, cy) = (o.x + o.w / 2.0, o.y + o.h / 2.0);
        self.is_group()
            && self.n != o.n
            && cx >= self.x
            && cx <= self.x + self.w
            && cy >= self.y
            && cy <= self.y + self.h
    }
}

/// Most characters of an item's words its short name keeps.
const SHORT: usize = 40;

/// A few words that name an item, so a line about it reads without looking it up: its title, else
/// the start of its words.
fn short_name(item: &Item) -> Option<String> {
    let words = item
        .title
        .as_deref()
        .filter(|t| !t.trim().is_empty())
        .or(item.text.as_deref())?;
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.is_empty() {
        return None;
    }
    Some(if words.chars().count() > SHORT {
        format!(
            "{}…",
            words.chars().take(SHORT).collect::<String>().trim_end()
        )
    } else {
        words
    })
}

/// What an item says, apart from where it sits and how big it is (a resize isn't an edit).
fn content_hash(dir: &Path, item: &Item) -> String {
    let mut clean = item.clone();
    clean.size = None;
    clean.scale = None;
    item_hash(dir, &clean)
}

/// What a reader saw of one item the last time it read the board.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Seen {
    hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    at: Option<[f64; 2]>,
}

/// What changed for one reader since it last read the board.
#[derive(Debug, Default)]
struct Since {
    first: bool,
    new: Vec<String>,
    edited: Vec<String>,
    moved: Vec<String>,
    removed: Vec<String>,
}

/// Past this many items, `board status` lists each frame as one line instead of every item in it
/// (the picture still shows them all); `--frame` reads one frame in full.
const BIG: usize = 40;

/// Reads board `board` (key `key`, in folder `dir`) for `reader` (a session id; one record of
/// what it saw per reader): draws its picture (`picture` off skips it) and returns the text an
/// agent reads. Records what the reader has now seen. With `frame` (a group's id or name), reads
/// only what lies in that frame, with a picture of just it, and records nothing.
pub fn read(
    project: &mosim_project::Project,
    dir: &Path,
    board: &Board,
    key: &str,
    reader: &str,
    picture: bool,
    frame: Option<&str>,
) -> Result<String> {
    let local = project.local_dir().join("board").join(local_key(board));
    let all = place(board);
    let group = match frame {
        None => None,
        Some(f) => Some(find_frame(&all, f).ok_or_else(|| {
            let names: Vec<String> = all
                .iter()
                .filter(|p| p.is_group())
                .map(|p| format!("`{}`", p.item.id))
                .collect();
            crate::error::Error::Invalid(if names.is_empty() {
                format!("there's no frame {f:?}: the board has no frames")
            } else {
                format!("there's no frame {f:?} (frames: {})", names.join(", "))
            })
        })?),
    };
    let placed: Vec<&Placed<'_>> = match group {
        Some(g) => all.iter().filter(|p| p.n == g.n || g.groups(p)).collect(),
        None => all.iter().collect(),
    };
    let since = since(dir, board, &local, reader, group.is_none())?;
    let cards = card_words(project, board);
    let views: BTreeMap<String, Vec<String>> = board
        .items
        .iter()
        .filter(|i| matches!(i.kind, ItemType::Storyboard | ItemType::Compare))
        .map(|i| (i.id.clone(), super::views::words(board, dir, i)))
        .collect();
    let shot = if picture && !placed.is_empty() {
        let name = group.map_or_else(|| "board".to_owned(), |g| format!("frame-{}", g.item.id));
        Some(
            draw(dir, &placed, board, &cards, &local, &name)
                .map(|p| fsutil::relative_slash(project.root(), &p).unwrap_or_default()),
        )
    } else {
        None
    };
    let words = Words {
        cards: &cards,
        views: &views,
    };
    Ok(match group {
        Some(g) => frame_text(board, key, g, &all, &placed, &since, &words, shot),
        None => text(board, key, &all, &since, &words, shot),
    })
}

/// What Mosim adds to items' lines: each card's content, and each storyboard's panels or
/// compare's options.
struct Words<'a> {
    cards: &'a BTreeMap<String, String>,
    views: &'a BTreeMap<String, Vec<String>>,
}

/// The frame named `f`: a group's id, else its title (any case).
fn find_frame<'a, 'b>(placed: &'a [Placed<'b>], f: &str) -> Option<&'a Placed<'b>> {
    let groups = || placed.iter().filter(|p| p.is_group());
    groups().find(|p| p.item.id == f).or_else(|| {
        groups().find(|p| {
            p.item
                .title
                .as_deref()
                .is_some_and(|t| t.trim().eq_ignore_ascii_case(f.trim()))
        })
    })
}

/// Each card's content in words, by item id, read from what it shows just now.
fn card_words(project: &mosim_project::Project, board: &Board) -> BTreeMap<String, String> {
    let cards: Vec<&Item> = board
        .items
        .iter()
        .filter(|i| i.kind == ItemType::Card)
        .collect();
    if cards.is_empty() {
        return BTreeMap::new();
    }
    let index = mosim_index::Index::open(project).ok();
    cards
        .into_iter()
        .map(|i| {
            let view = super::cards::view(
                project,
                index.as_ref(),
                i.card.as_deref().unwrap_or_default(),
                i.of.as_deref().unwrap_or_default(),
                i.beside.as_deref(),
            );
            (i.id.clone(), super::cards::words(&view))
        })
        .collect()
}

/// Most characters of a changed item's words the change note quotes.
const CHANGE_WORDS: usize = 600;

/// A short note of what changed on a board (folder `dir`, under project `root` whose Mosim-only
/// folder is `local_dir`) since `reader` last read it, for the agent's next
/// message: the user's new items with their words, edits, new links by the names of their ends,
/// then how many moved and which went.
/// Records what the reader has now seen. None when it never read the board (its first
/// `mosim board status` shows it all) or nothing changed. Its own new items (`by: agent`) aren't
/// named: it made them.
pub fn changes(
    root: &Path,
    local_dir: &Path,
    dir: &Path,
    key: &str,
    reader: &str,
) -> Result<Option<String>> {
    let board = super::load(root, dir);
    let local = local_dir.join("board").join(local_key(&board));
    if !local
        .join(format!("seen-{}.json", safe_name(reader)))
        .is_file()
    {
        return Ok(None);
    }
    let since = since(dir, &board, &local, reader, true)?;
    let find = |id: &String| board.items.iter().find(|i| &i.id == id);
    let name = |id: &str| {
        let item = board.items.iter().find(|i| i.id == id);
        match item.and_then(short_name) {
            Some(n) => format!("`{id}` ({n})"),
            None => format!("`{id}`"),
        }
    };
    let mut parts: Vec<String> = Vec::new();
    // Its own new items it knows; an edit may be the user's, even on its item. Arrows last, by the
    // names of their ends.
    let new = since
        .new
        .iter()
        .filter_map(find)
        .filter(|i| i.by.as_deref() != Some("agent"));
    let edited = since.edited.iter().filter_map(find);
    let mut links = Vec::new();
    for (what, item) in new.map(|i| ("new", i)).chain(edited.map(|i| ("edited", i))) {
        if item.kind == ItemType::Arrow {
            if let (Some(f), Some(t)) = (&item.from, &item.to) {
                let how = [item.relation.as_deref(), item.label.as_deref()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" · ");
                let how = if how.is_empty() {
                    String::new()
                } else {
                    format!(" ({how})")
                };
                links.push(format!("{what} arrow {} → {}{how}", name(f), name(t)));
            }
            continue;
        }
        let kind = serde_json::to_value(item.kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default();
        let mut line = format!("{what} {kind} `{}`", item.id);
        let words = [item.title.as_deref(), item.text.as_deref()]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
        let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
        if !words.is_empty() {
            // The user's own words whole; what it wrote, enough to know which.
            let max = if item.by.as_deref() == Some("agent") {
                SHORT
            } else {
                CHANGE_WORDS
            };
            let cut: String = words.chars().take(max).collect();
            let more = if words.chars().count() > max {
                "…"
            } else {
                ""
            };
            let _ = write!(line, " \"{cut}{more}\"");
        }
        if let Some(a) = &item.about {
            let _ = write!(line, " about {}", name(a));
        }
        parts.push(line);
    }
    parts.extend(links);
    if !since.moved.is_empty() {
        parts.push(format!("{} moved", since.moved.len()));
    }
    if !since.removed.is_empty() {
        let ids: Vec<String> = since.removed.iter().map(|id| format!("`{id}`")).collect();
        parts.push(format!("removed {}", ids.join(", ")));
    }
    if parts.is_empty() {
        return Ok(None);
    }
    Ok(Some(format!(
        "The board `{key}` changed since you last read it (`mosim board status {key}`): {}.",
        parts.join("; ")
    )))
}

/// The items with a place, in reading order (top to bottom, then left to right), numbered from 1.
fn place(board: &Board) -> Vec<Placed<'_>> {
    let mut placed: Vec<Placed<'_>> = board
        .items
        .iter()
        .filter(|i| i.kind != ItemType::Arrow)
        .filter_map(|item| {
            let [x, y] = item.at?;
            let [w, h] = size_of(item);
            Some(Placed {
                n: 0,
                item,
                x,
                y,
                w,
                h,
            })
        })
        .collect();
    placed.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x)));
    for (i, p) in placed.iter_mut().enumerate() {
        p.n = i + 1;
    }
    placed
}

/// Compares the board with what `reader` saw last time, then records what it sees now.
fn since(dir: &Path, board: &Board, local: &Path, reader: &str, record: bool) -> Result<Since> {
    let file = local.join(format!("seen-{}.json", safe_name(reader)));
    let before: Option<BTreeMap<String, Seen>> = fsutil::read_json(&file).ok();
    let now: BTreeMap<String, Seen> = board
        .items
        .iter()
        .map(|i| {
            (
                i.id.clone(),
                Seen {
                    hash: content_hash(dir, i),
                    at: i.at,
                },
            )
        })
        .collect();
    let mut out = Since {
        first: before.is_none(),
        ..Since::default()
    };
    if let Some(before) = &before {
        for (id, seen) in &now {
            match before.get(id) {
                None => out.new.push(id.clone()),
                Some(old) => {
                    if old.hash != seen.hash {
                        out.edited.push(id.clone());
                    }
                    if old.at.is_some() && seen.at.is_some() && old.at != seen.at {
                        out.moved.push(id.clone());
                    }
                }
            }
        }
        out.removed = before
            .keys()
            .filter(|id| !now.contains_key(*id))
            .cloned()
            .collect();
    }
    if record {
        fsutil::write_json(&file, &now)?;
    }
    Ok(out)
}

/// A reader's name as a file name part.
fn safe_name(reader: &str) -> String {
    let name: String = reader
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if name.is_empty() {
        "agent".to_owned()
    } else {
        name
    }
}

fn round(v: f64) -> f64 {
    (v / ROUND).round() * ROUND
}

/// The text an agent reads.
#[allow(clippy::too_many_lines)]
fn text(
    board: &Board,
    key: &str,
    all: &[Placed<'_>],
    since: &Since,
    words: &Words<'_>,
    shot: Option<Result<String>>,
) -> String {
    let placed: Vec<&Placed<'_>> = all.iter().collect();
    let mut out = String::new();
    if board.items.is_empty() {
        let _ = writeln!(out, "The board `{}/` is empty.", board.dir);
        out.push_str(&super::plan_and_problems(board));
        return out;
    }
    let _ = writeln!(out, "Board `{}/`: {} items.", board.dir, board.items.len());
    match shot {
        Some(Ok(path)) => {
            let _ = writeln!(
                out,
                "Picture of the whole board, each item tagged with its number below: `{path}`"
            );
        }
        Some(Err(e)) => {
            let _ = writeln!(out, "No picture of the board this time: {e}");
        }
        None => {}
    }
    let tag = |id: &str| tag_of(board, &placed, id);

    // The frames, as a map of the board.
    let frames: Vec<&&Placed<'_>> = placed.iter().filter(|p| p.is_group()).collect();
    let big = placed.iter().filter(|p| !p.is_group()).count() > BIG;
    if !frames.is_empty() {
        let _ = writeln!(
            out,
            "\nFrames (`mosim board status {key} --frame <id>` reads one in full, with a sharp picture of it):"
        );
        for g in &frames {
            let inside: Vec<&&Placed<'_>> = placed.iter().filter(|p| g.groups(p)).collect();
            let changed = inside
                .iter()
                .filter(|p| since.new.contains(&p.item.id) || since.edited.contains(&p.item.id))
                .count();
            let n = inside.len();
            let _ = write!(
                out,
                "- {} · {n} {}",
                tag(&g.item.id),
                if n == 1 { "item" } else { "items" }
            );
            if changed > 0 && !since.first {
                let _ = write!(out, ", {changed} new or edited");
            }
            out.push('\n');
        }
    }

    // What changed for this reader.
    out.push('\n');
    if since.first {
        out.push_str("First look: everything below is new to you.\n");
    } else if since.new.is_empty()
        && since.edited.is_empty()
        && since.moved.is_empty()
        && since.removed.is_empty()
    {
        out.push_str("Nothing changed since you last looked.\n");
    } else {
        out.push_str("Since you last looked:\n");
        for (what, ids) in [
            ("new", &since.new),
            ("edited", &since.edited),
            ("moved", &since.moved),
            ("removed", &since.removed),
        ] {
            if !ids.is_empty() {
                let list: Vec<String> = ids.iter().map(|id| tag(id)).collect();
                let _ = writeln!(out, "- {what}: {}", list.join(", "));
            }
        }
    }

    // A big board: what's in frames is read a frame at a time.
    let listed: Vec<&Placed<'_>> = if big {
        placed
            .iter()
            .copied()
            .filter(|p| p.is_group() || !frames.iter().any(|g| g.groups(p)))
            .collect()
    } else {
        placed.clone()
    };
    if big && listed.len() < placed.len() {
        let _ = writeln!(
            out,
            "\nA big board: below are the frames and what's outside them; what's inside a frame is \
             in its own reading (`--frame <id>`)."
        );
    }
    write_items(&mut out, board, &listed, &placed, since, words);

    let loose: Vec<&Item> = board
        .items
        .iter()
        .filter(|i| i.kind != ItemType::Arrow && i.at.is_none())
        .collect();
    if !loose.is_empty() {
        out.push_str("\nNot placed yet (Mosim puts these along the top of the board):\n");
        for item in loose {
            out.push_str(&describe(board, item));
            if let Some(w) = words.cards.get(&item.id) {
                let _ = write!(out, ": {w}");
            }
            out.push('\n');
            write_view_lines(&mut out, words, &item.id);
        }
    }

    let shown: Vec<&str> = listed.iter().map(|p| p.item.id.as_str()).collect();
    write_arrows(&mut out, board, &placed, |a| {
        !big || [&a.from, &a.to]
            .iter()
            .any(|e| e.as_deref().is_some_and(|e| shown.contains(&e)))
    });

    out.push_str(&super::plan_and_problems(board));
    out
}

/// One frame as an agent reads it (`board status <key> --frame <id>`): what lies in it, in
/// reading order, measured from the frame's corner, and the arrows between them.
#[allow(clippy::too_many_arguments)]
fn frame_text(
    board: &Board,
    key: &str,
    g: &Placed<'_>,
    all: &[Placed<'_>],
    placed: &[&Placed<'_>],
    since: &Since,
    words: &Words<'_>,
    shot: Option<Result<String>>,
) -> String {
    let all: Vec<&Placed<'_>> = all.iter().collect();
    let mut out = String::new();
    let _ = writeln!(
        out,
        "Frame {} on board `{}/`: {} items (the whole board: `mosim board status {key}`).",
        tag_of(board, &all, &g.item.id),
        board.dir,
        placed.len() - 1
    );
    match shot {
        Some(Ok(path)) => {
            let _ = writeln!(
                out,
                "Picture of just this frame, each item tagged with its number below: `{path}`"
            );
        }
        Some(Err(e)) => {
            let _ = writeln!(out, "No picture of the frame this time: {e}");
        }
        None => {}
    }
    let changed: Vec<String> = placed
        .iter()
        .filter(|p| since.new.contains(&p.item.id) || since.edited.contains(&p.item.id))
        .map(|p| tag_of(board, &all, &p.item.id))
        .collect();
    if !since.first && !changed.is_empty() {
        let _ = writeln!(
            out,
            "\nNew or edited since you last read the board: {}",
            changed.join(", ")
        );
    }
    write_items(&mut out, board, placed, &all, since, words);
    let ids: Vec<&str> = placed.iter().map(|p| p.item.id.as_str()).collect();
    write_arrows(&mut out, board, &all, |a| {
        [&a.from, &a.to]
            .iter()
            .all(|e| e.as_deref().is_some_and(|e| ids.contains(&e)))
    });
    out
}

/// A storyboard's panels or a compare's options, under its line.
fn write_view_lines(out: &mut String, words: &Words<'_>, id: &str) {
    for line in words.views.get(id).into_iter().flatten() {
        let _ = writeln!(out, "     {line}");
    }
}

/// The arrows `keep` keeps, by the numbers and names of their ends.
fn write_arrows(
    out: &mut String,
    board: &Board,
    placed: &[&Placed<'_>],
    keep: impl Fn(&Item) -> bool,
) {
    let arrows: Vec<&Item> = board
        .items
        .iter()
        .filter(|i| i.kind == ItemType::Arrow && keep(i))
        .collect();
    if arrows.is_empty() {
        return;
    }
    out.push_str(
        "\nArrows (how things relate: the kind of link the user picked and their own words in \
         quotes; a bare arrow is just \"this, then that\"):\n",
    );
    for a in arrows {
        let (Some(f), Some(t)) = (&a.from, &a.to) else {
            continue;
        };
        let _ = write!(out, "- {} →", tag_of(board, placed, f));
        if let Some(r) = a.relation.as_deref().filter(|r| !r.trim().is_empty()) {
            let _ = write!(out, " {} →", r.trim());
        }
        if let Some(l) = a.label.as_deref().filter(|l| !l.trim().is_empty()) {
            let _ = write!(out, " \"{}\" →", l.trim());
        }
        let _ = write!(out, " {}", tag_of(board, placed, t));
        if a.by.as_deref() == Some("user") {
            out.push_str(" (user)");
        }
        let _ = writeln!(out, " · arrow `{}`", a.id);
    }
}

/// How a line names an item: its number on the picture, its id, and a few of its words.
fn tag_of(board: &Board, placed: &[&Placed<'_>], id: &str) -> String {
    let mut out = match placed.iter().find(|p| p.item.id == id) {
        Some(p) => format!("[{}] `{id}`", p.n),
        None => format!("`{id}`"),
    };
    if let Some(name) = board.items.iter().find(|i| i.id == id).and_then(short_name) {
        let _ = write!(out, " \"{name}\"");
    }
    out
}

/// The items, in reading order: each with where it sits, what changed, and what it overlaps.
fn write_items(
    out: &mut String,
    board: &Board,
    placed: &[&Placed<'_>],
    all: &[&Placed<'_>],
    since: &Since,
    words: &Words<'_>,
) {
    if !placed.is_empty() {
        // Measured from the whole board's corner, as `board place` takes them.
        let (ox, oy) = all
            .iter()
            .fold((f64::INFINITY, f64::INFINITY), |(x, y), p| {
                (x.min(p.x), y.min(p.y))
            });
        out.push_str(
            "\nItems, top to bottom then left to right. `at x,y` is the item's top-left corner \
             from the board's top-left (x to the right, y down); `size` is its width×height.\n",
        );
        for p in placed {
            let line = describe(board, p.item);
            let line = line.strip_prefix("- ").unwrap_or(&line);
            let _ = write!(
                out,
                "{}. {line} · at {},{} size {}×{}",
                p.n,
                round(p.x - ox),
                round(p.y - oy),
                round(p.w),
                round(p.h)
            );
            let id = &p.item.id;
            if let Some(w) = words.cards.get(id) {
                let _ = write!(out, " · {w}");
            }
            for (what, ids) in [
                ("new", &since.new),
                ("edited", &since.edited),
                ("moved", &since.moved),
            ] {
                if ids.contains(id) {
                    let _ = write!(out, " · {what}");
                }
            }
            out.push('\n');
            let mut facts: Vec<String> = Vec::new();
            if p.is_group() {
                let members: Vec<String> = all
                    .iter()
                    .filter(|o| p.groups(o))
                    .map(|o| format!("[{}]", o.n))
                    .collect();
                facts.push(if members.is_empty() {
                    "an empty group".to_owned()
                } else {
                    format!("group holding {}", members.join(", "))
                });
            }
            for g in all.iter().filter(|g| g.groups(p)) {
                facts.push(format!("in group [{}]", g.n));
            }
            for o in all
                .iter()
                .filter(|o| o.n != p.n && !o.is_group() && !p.is_group())
            {
                if o.contains(p) && !p.contains(o) {
                    facts.push(format!("lies within [{}]", o.n));
                } else if p.contains(o) && !o.contains(p) {
                    facts.push(format!("holds [{}]", o.n));
                } else if p.overlaps(o) {
                    facts.push(format!("overlaps [{}]", o.n));
                }
            }
            if !facts.is_empty() {
                let _ = writeln!(out, "   {}", facts.join(", "));
            }
            write_view_lines(out, words, id);
        }
    }
}

/// Draws the board to `<local>/board.png` with headless Chrome: every placed item where it sits,
/// the arrows, and each item's number in a tag on its corner.
#[allow(clippy::too_many_lines)]
fn draw(
    dir: &Path,
    placed: &[&Placed<'_>],
    board: &Board,
    cards: &BTreeMap<String, String>,
    local: &Path,
    name: &str,
) -> Result<PathBuf> {
    let (x0, y0, x1, y1) = placed.iter().fold(
        (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ),
        |(a, b, c, d), p| (a.min(p.x), b.min(p.y), c.max(p.x + p.w), d.max(p.y + p.h)),
    );
    let (ox, oy) = (x0, y0);
    let (bw, bh) = ((x1 - x0).max(1.0), (y1 - y0).max(1.0));
    let zoom = ((PICTURE_MAX - 2.0 * PICTURE_PAD) / bw.max(bh)).min(PICTURE_ZOOM);
    let (pw, ph) = (
        (bw * zoom + 2.0 * PICTURE_PAD).ceil(),
        (bh * zoom + 2.0 * PICTURE_PAD).ceil(),
    );

    let mut html = String::new();
    let _ = write!(
        html,
        "<!doctype html><meta charset=utf-8><style>\
         *{{box-sizing:border-box}}\
         body{{margin:0;background:#f4f4f5;font:14px/1.35 -apple-system,Helvetica,Arial,sans-serif;color:#18181b;overflow:hidden}}\
         #b{{position:absolute;left:{PICTURE_PAD}px;top:{PICTURE_PAD}px;width:{bw}px;height:{bh}px;transform:scale({zoom});transform-origin:0 0}}\
         .i{{position:absolute;overflow:hidden;border-radius:6px}}\
         .i img{{width:100%;height:100%;object-fit:contain;display:block}}\
         .note{{padding:10px;box-shadow:0 1px 3px #0003;white-space:pre-wrap}}\
         .text{{white-space:pre-wrap;font-size:16px}}\
         .card{{background:#fff;border:1px solid #d4d4d8;padding:8px;white-space:pre-wrap}}\
         .pic{{background:#fff;border:1px solid #d4d4d8}}\
         .tag{{position:absolute;min-width:{t}px;height:{t}px;padding:0 {tp}px;border-radius:{t}px;background:#e11d48;color:#fff;\
         font:bold {tf}px/{t}px Helvetica,Arial,sans-serif;text-align:center;z-index:9}}\
         svg{{position:absolute;left:0;top:0;overflow:visible}}\
         </style><div id=b>",
        t = TAG / zoom,
        tp = 5.0 / zoom,
        tf = 14.0 / zoom,
    );
    // Groups first, so the items they hold draw over them.
    let order = placed
        .iter()
        .filter(|p| p.is_group())
        .chain(placed.iter().filter(|p| !p.is_group()));
    for p in order {
        let (left, top) = (p.x - ox, p.y - oy);
        html.push_str(&item_html(
            board,
            dir,
            p.item,
            cards.get(&p.item.id).map(String::as_str),
            [left, top, p.w, p.h],
        ));
        let _ = write!(
            html,
            "<div class=tag style='left:{}px;top:{}px'>{}</div>",
            left - (TAG + 2.0) / zoom,
            top - (TAG + 2.0) / zoom,
            p.n
        );
    }
    // Arrows between items, side to side like the UI draws them.
    let _ = write!(
        html,
        "<svg width=1 height=1><defs><marker id=a viewBox='0 0 10 10' refX=8 refY=5 markerWidth=7 markerHeight=7 orient=auto>\
         <path d='M0 0 L10 5 L0 10 z' fill='#52525b'/></marker></defs>"
    );
    for a in board.items.iter().filter(|i| i.kind == ItemType::Arrow) {
        let find = |id: &Option<String>| {
            id.as_deref()
                .and_then(|id| placed.iter().find(|p| p.item.id == id))
        };
        let (Some(f), Some(t)) = (find(&a.from), find(&a.to)) else {
            continue;
        };
        let [x1, y1, x2, y2] = edge_between(f, t);
        let (x1, y1, x2, y2) = (x1 - ox, y1 - oy, x2 - ox, y2 - oy);
        let mx = f64::midpoint(x1, x2);
        let _ = write!(
            html,
            "<path d='M {x1} {y1} C {mx} {y1}, {mx} {y2}, {x2} {y2}' fill=none stroke='#52525b' stroke-width=2 marker-end='url(#a)'/>"
        );
        let words: Vec<&str> = [a.relation.as_deref(), a.label.as_deref()]
            .into_iter()
            .flatten()
            .map(str::trim)
            .filter(|w| !w.is_empty())
            .collect();
        if !words.is_empty() {
            let l = words.join(" · ");
            let my = f64::midpoint(y1, y2);
            let _ = write!(
                html,
                "<text x='{mx}' y='{}' text-anchor=middle font-size=13 fill='#18181b' stroke='#f4f4f5' stroke-width=4 paint-order=stroke>{}</text>",
                my - 6.0,
                escape(&l)
            );
        }
    }
    html.push_str("</svg></div>");

    let page = local.join(format!("{name}.html"));
    let out = local.join(format!("{name}.png"));
    fsutil::write_atomic(&page, html.as_bytes())?;
    crate::show::draw_file(&page, [pw, ph], &out)?;
    Ok(out)
}

/// One item drawn where it sits; `[left, top, width, height]` in the picture's board units.
#[allow(clippy::too_many_lines)]
fn item_html(
    board: &Board,
    dir: &Path,
    item: &Item,
    card: Option<&str>,
    [left, top, width, height]: [f64; 4],
) -> String {
    let mut out = String::new();
    let pos = format!("left:{left}px;top:{top}px;width:{width}px;height:{height}px");
    let file_url = |src: &str| fsutil::join_inside(dir, src).ok().map(|p| url_of(&p));
    let words = escape(item.text.as_deref().unwrap_or_default());
    let title = escape(item.title.as_deref().unwrap_or_default());
    match item.kind {
        ItemType::Note => {
            let bg = match item.color.as_deref() {
                Some("pink") => "#fbcfe8",
                Some("blue") => "#bfdbfe",
                Some("green") => "#bbf7d0",
                _ => "#fde68a",
            };
            let _ = write!(
                out,
                "<div class='i note' style='{pos};height:auto;min-height:{height}px;overflow:visible;background:{bg}'>{words}</div>"
            );
        }
        ItemType::Text => {
            let _ = write!(
                out,
                "<div class='i text' style='{pos};height:auto;overflow:visible'>{words}</div>"
            );
        }
        ItemType::Image | ItemType::Sketch => {
            let src = item.src.as_deref().and_then(file_url).unwrap_or_default();
            let frame = if item.kind == ItemType::Image {
                "pic"
            } else {
                ""
            };
            let _ = write!(
                out,
                "<div class='i {frame}' style='{pos}'><img src='{}'></div>",
                escape(&src)
            );
        }
        ItemType::Mockup => {
            let src = item.src.as_deref().unwrap_or_default();
            let url = file_url(src).unwrap_or_default();
            let inner = if src.to_ascii_lowercase().ends_with(".html") {
                let [dw, dh] = item.size.unwrap_or([390.0, 844.0]);
                let s = width / dw.max(1.0);
                format!(
                    "<iframe sandbox='allow-scripts' src='{}' style='border:0;width:{dw}px;height:{dh}px;transform:scale({s});transform-origin:0 0'></iframe>",
                    escape(&url)
                )
            } else {
                format!("<img src='{}'>", escape(&url))
            };
            let _ = write!(
                out,
                "<div class='i pic' style='{pos}'><div style='height:28px;padding:4px 8px;font-size:12px'>{title}</div>{inner}</div>"
            );
        }
        ItemType::Voice => {
            let _ = write!(
                out,
                "<div class='i card' style='{pos};height:auto;min-height:{height}px'>🎤 {words}</div>"
            );
        }
        ItemType::Clip => {
            let _ = write!(
                out,
                "<div class='i card' style='{pos}'>▶ clip {title}<br><small>{}</small></div>",
                escape(item.src.as_deref().unwrap_or_default())
            );
        }
        ItemType::Card => {
            let name = item
                .card
                .as_deref()
                .and_then(super::cards::kind)
                .map_or("Card", |k| k.label);
            let _ = write!(
                out,
                "<div class='i card' style='{pos}'><b>{name}</b> · {}<br><small>{}</small></div>",
                escape(item.of.as_deref().unwrap_or_default()),
                escape(card.unwrap_or_default())
            );
        }
        ItemType::Question => {
            let answers = item
                .answers
                .iter()
                .map(|a| escape(a))
                .collect::<Vec<_>>()
                .join(" · ");
            let _ = write!(
                out,
                "<div class='i card' style='{pos};height:auto;min-height:{height}px'>? {words}<br><small>{answers}</small></div>"
            );
        }
        ItemType::Group => {
            let _ = write!(
                out,
                "<div class='i' style='{pos};overflow:visible;border:2px dashed #a1a1aa;background:#e4e4e71a'>\
                 <div style='position:absolute;left:0;bottom:100%;padding:2px 4px;font-size:20px;font-weight:700;color:#18181b;white-space:nowrap'>{title}</div></div>"
            );
        }
        ItemType::Storyboard | ItemType::Compare => {
            out.push_str(&super::views::html(board, dir, item, &pos, &file_url));
        }
        ItemType::Arrow => {}
    }
    out
}

/// Where an arrow runs: from the side of one item facing the other (the UI's `edgeBetween`).
fn edge_between(a: &Placed<'_>, b: &Placed<'_>) -> [f64; 4] {
    let (acx, acy) = (a.x + a.w / 2.0, a.y + a.h / 2.0);
    let (bcx, bcy) = (b.x + b.w / 2.0, b.y + b.h / 2.0);
    let (dx, dy) = (bcx - acx, bcy - acy);
    if dx.abs() * (a.h + b.h) > dy.abs() * (a.w + b.w) {
        let s = dx.signum();
        [acx + s * a.w / 2.0, acy, bcx - s * b.w / 2.0, bcy]
    } else {
        let s = dy.signum();
        [acx, acy + s * a.h / 2.0, bcx, bcy - s * b.h / 2.0]
    }
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\'', "&#39;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::{load, move_item, write_item};

    static NO_CARDS: BTreeMap<String, String> = BTreeMap::new();
    static NO_VIEWS: BTreeMap<String, Vec<String>> = BTreeMap::new();
    static NO_WORDS: Words<'static> = Words {
        cards: &NO_CARDS,
        views: &NO_VIEWS,
    };

    fn item(id: &str, kind: ItemType, text: Option<&str>, size: Option<[f64; 2]>) -> Item {
        Item {
            id: id.into(),
            kind,
            title: None,
            text: text.map(Into::into),
            src: None,
            by: Some("user".into()),
            about: None,
            answers: Vec::new(),
            answer: None,
            picked: BTreeMap::new(),
            from: None,
            to: None,
            relation: None,
            label: None,
            color: None,
            size,
            scale: None,
            ..Item::default()
        }
    }

    #[test]
    fn reads_in_order_with_overlaps_and_what_changed() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(".mosim/boards/s1");
        let local = tmp.path().join("local");
        write_item(
            &dir,
            &item("pic", ItemType::Image, None, Some([200.0, 300.0])),
        )
        .unwrap();
        write_item(&dir, &item("idea", ItemType::Note, Some("Shop here"), None)).unwrap();
        move_item(&dir, "pic", Some([5000.0, 7000.0])).unwrap();
        // The note sits on the picture, below its top.
        move_item(&dir, "idea", Some([5010.0, 7100.0])).unwrap();

        let board = load(tmp.path(), &dir);
        let placed = place(&board);
        let first = since(&dir, &board, &local, "s1", true).unwrap();
        let out = text(&board, "s1", &placed, &first, &NO_WORDS, None);
        assert!(out.contains("First look"), "{out}");
        assert!(
            out.contains("1. `pic` image (user) · at 0,0 size 200×300"),
            "{out}"
        );
        assert!(
            out.contains("2. `idea` note (user): Shop here · at 10,100 size 180×120"),
            "{out}"
        );
        assert!(out.contains("   holds [2]"), "{out}");
        assert!(out.contains("   lies within [1]"), "{out}");
        assert!(!out.contains("tasks"), "{out}");

        // Unchanged, then edited and moved.
        let again = since(&dir, &board, &local, "s1", true).unwrap();
        assert!(
            text(&board, "s1", &placed, &again, &NO_WORDS, None)
                .contains("Nothing changed since you last looked")
        );
        write_item(
            &dir,
            &item("idea", ItemType::Note, Some("Shop up here"), None),
        )
        .unwrap();
        move_item(&dir, "pic", Some([4000.0, 7000.0])).unwrap();
        write_item(&dir, &item("new", ItemType::Text, Some("hi"), None)).unwrap();
        let board = load(tmp.path(), &dir);
        let placed = place(&board);
        let later = since(&dir, &board, &local, "s1", true).unwrap();
        let out = text(&board, "s1", &placed, &later, &NO_WORDS, None);
        assert!(out.contains("- new: `new`"), "{out}");
        assert!(out.contains("- edited: [2] `idea`"), "{out}");
        assert!(out.contains("- moved: [1] `pic`"), "{out}");
        assert!(out.contains("Not placed yet"), "{out}");
        // Each reader keeps its own record.
        assert!(since(&dir, &board, &local, "s2", true).unwrap().first);
    }

    #[test]
    fn big_boards_read_a_frame_at_a_time() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(".mosim/boards/s1");
        let local = tmp.path().join("local");
        let mut frame = item("fights", ItemType::Group, None, Some([2000.0, 2000.0]));
        frame.title = Some("Fights".into());
        write_item(&dir, &frame).unwrap();
        move_item(&dir, "fights", Some([0.0, 0.0])).unwrap();
        for n in 0..BIG {
            let id = format!("idea-{n}");
            write_item(&dir, &item(&id, ItemType::Note, Some("an idea"), None)).unwrap();
            let (col, row) = (u32::try_from(n % 8).unwrap(), u32::try_from(n / 8).unwrap());
            let at = [f64::from(col) * 200.0 + 10.0, f64::from(row) * 150.0 + 10.0];
            move_item(&dir, &id, Some(at)).unwrap();
        }
        write_item(&dir, &item("aside", ItemType::Note, Some("outside"), None)).unwrap();
        move_item(&dir, "aside", Some([2500.0, 0.0])).unwrap();
        write_item(&dir, &item("more", ItemType::Note, Some("one more"), None)).unwrap();
        move_item(&dir, "more", Some([1800.0, 1800.0])).unwrap();

        let board = load(tmp.path(), &dir);
        let all = place(&board);
        let first = since(&dir, &board, &local, "s1", true).unwrap();
        let out = text(&board, "s1", &all, &first, &NO_WORDS, None);
        assert!(out.contains("`fights` \"Fights\" · 41 items"), "{out}");
        assert!(out.contains("A big board"), "{out}");
        assert!(out.contains("`aside` note"), "{out}");
        assert!(!out.contains("`idea-3` note"), "{out}");

        // One frame, found by its name, in full; nothing recorded as seen.
        let g = find_frame(&all, "fights").unwrap();
        let inside: Vec<&Placed<'_>> = all.iter().filter(|p| p.n == g.n || g.groups(p)).collect();
        let later = since(&dir, &board, &local, "s1", false).unwrap();
        let out = frame_text(&board, "s1", g, &all, &inside, &later, &NO_WORDS, None);
        assert!(out.contains("41 items"), "{out}");
        assert!(out.contains("`idea-3` note"), "{out}");
        assert!(!out.contains("`aside`"), "{out}");
    }
}
