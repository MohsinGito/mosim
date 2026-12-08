//! Storyboards and compares: items an agent fills with a short list, and Mosim lays out and draws.
//! The agent says what each panel or option is; where it sits, how big it is and how it looks are
//! Mosim's, the same in every game. Sizes here match the UI's (`board/views.ts`).

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{Board, Item, ItemType};

/// One panel of a storyboard: a moment the player lives through.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields, rename = "BoardPanel")]
pub struct Panel {
    /// A few words for the moment ("Boss blocks the bridge").
    #[serde(default)]
    pub title: String,
    /// Its picture: a board item's id (a mockup, picture or drawing on this board), or a file in
    /// the board folder (`media/boss.png`, `mockups/dodge.html`). Unset or not found: a grey box
    /// with the panel's words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    /// What the player does: `tap`, `swipe`, `hold`, `drag`, `choose`, `wait` (these get an icon),
    /// or a few words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub does: Option<String>,
    /// What they see and hear, in a line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sees: Option<String>,
    /// How long it lasts, in seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secs: Option<f64>,
    /// How it feels, 0 (calm) to 5 (most intense): the feeling line under the panels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feel: Option<f64>,
    /// The user's verdict on this panel: `this` (yes, like this) or `not`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark: Option<String>,
}

/// One option of a compare.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields, rename = "BoardOption")]
pub struct Choice {
    /// Its name; the user's pick is this (the item's `answer`).
    #[serde(default)]
    pub title: String,
    /// Its picture, as a panel's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    /// Two or three short lines under it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub lines: Vec<String>,
    /// Its score on each of the compare's `measures` (by name), 0 to 10.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[ts(optional, as = "Option<BTreeMap<String, f64>>")]
    pub scores: BTreeMap<String, f64>,
    /// The measures whose score the user set (they dragged it on the map): theirs, not a guess.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub theirs: Vec<String>,
}

/// One thing a compare's options are scored on (cost, fun, risk…), 0 to 10.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields, rename = "BoardMeasure")]
pub struct Measure {
    /// Its name, as the options' `scores` name it ("Cost").
    #[serde(default)]
    pub name: String,
    /// Words for its two ends ("small", "big"), shown on the map's axis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub high: Option<String>,
    /// Which end is better, `high` or `low`: the map shades the corner where both are better.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub better: Option<String>,
}

/// A storyboard's or compare's pictures are drawn at this screen size unless the item's `size`
/// says another (like a mockup's): the game's portrait phone.
pub const SCREEN: [f64; 2] = [390.0, 844.0];
/// The box a picture fits in.
const PIC_W: f64 = 260.0;
const PIC_H: f64 = 300.0;
/// The narrowest a panel or option is.
const PANEL_MIN_W: f64 = 200.0;
const OPTION_MIN_W: f64 = 240.0;
/// Room around and between panels, and the title row on top.
pub const PAD: f64 = 16.0;
pub const GAP: f64 = 12.0;
pub const HEAD: f64 = 44.0;
/// A panel's words under its picture (number and title, what the player does, sees, how long).
const PANEL_TEXT: f64 = 132.0;
/// The feeling line under the panels.
const FEEL: f64 = 64.0;
/// An option's words and its pick button.
const OPTION_TEXT: f64 = 150.0;
/// A compare's scores under its options: the map and the table of every score.
pub const SCORES: f64 = 320.0;
/// The narrowest a compare with scores is inside: the map, and room for the table beside it.
const SCORES_MIN_W: f64 = 600.0;

/// The picture box of a storyboard or compare: its screen fitted in [`PIC_W`]×[`PIC_H`].
#[must_use]
pub fn picture_box(item: &Item) -> [f64; 2] {
    let [sw, sh] = item.size.unwrap_or(SCREEN);
    let k = (PIC_W / sw.max(1.0)).min(PIC_H / sh.max(1.0));
    [(sw * k).round(), (sh * k).round()]
}

/// One panel's or option's width.
#[must_use]
pub fn cell_width(item: &Item) -> f64 {
    let min = if item.kind == ItemType::Compare {
        OPTION_MIN_W
    } else {
        PANEL_MIN_W
    };
    picture_box(item)[0].max(min)
}

/// Whether a compare shows pictures (one of its options has one).
fn has_pictures(item: &Item) -> bool {
    item.options.iter().any(|o| o.picture.is_some())
}

/// A storyboard's or compare's box on the board.
#[must_use]
pub fn size(item: &Item) -> [f64; 2] {
    let count = match item.kind {
        ItemType::Compare => item.options.len(),
        _ => item.panels.len(),
    }
    .max(1);
    let n = f64::from(u32::try_from(count).unwrap_or(u32::MAX));
    let mut w = 2.0 * PAD + n * cell_width(item) + (n - 1.0) * GAP;
    if item.kind == ItemType::Compare && !item.measures.is_empty() {
        w = w.max(2.0 * PAD + SCORES_MIN_W);
    }
    let ph = picture_box(item)[1];
    let h = match item.kind {
        ItemType::Compare => {
            HEAD + if has_pictures(item) { ph } else { 0.0 }
                + OPTION_TEXT
                + if item.measures.is_empty() {
                    0.0
                } else {
                    GAP + SCORES
                }
                + PAD
        }
        _ => HEAD + ph + PANEL_TEXT + FEEL + PAD,
    };
    [w, h]
}

/// The board file a panel's or option's picture is (`mockups/dodge.html`), when it's there: the
/// `src` of the item it names, else the file it names.
#[must_use]
pub fn picture_src(board: &Board, dir: &Path, picture: &str) -> Option<String> {
    if let Some(src) = board
        .items
        .iter()
        .find(|i| i.id == picture)
        .and_then(|i| i.src.clone())
    {
        return Some(src);
    }
    fsutil::join_inside(dir, picture)
        .ok()
        .filter(|p| p.is_file())
        .map(|_| picture.to_owned())
}

/// A storyboard's or compare's content in words, one line per panel or option (for an agent).
#[must_use]
pub fn words(board: &Board, dir: &Path, item: &Item) -> Vec<String> {
    let shows_pictures = item.kind == ItemType::Storyboard || has_pictures(item);
    let picture = |p: &Option<String>| match p {
        None if !shows_pictures => String::new(),
        None => " · no picture (a grey box with its words)".to_owned(),
        Some(p) => match picture_src(board, dir, p) {
            Some(src) if src == *p => format!(" · picture `{src}`"),
            Some(src) => format!(" · picture `{p}` (`{src}`)"),
            None => format!(" · picture `{p}` NOT FOUND (a grey box shows)"),
        },
    };
    match item.kind {
        ItemType::Storyboard => item
            .panels
            .iter()
            .enumerate()
            .map(|(i, p)| panel_line(i + 1, p) + &picture(&p.picture))
            .collect(),
        ItemType::Compare => item
            .options
            .iter()
            .enumerate()
            .map(|(i, o)| {
                let mut line = if item.measures.is_empty() {
                    format!("\"{}\"", o.title)
                } else {
                    format!("{} \"{}\"", letter(i), o.title)
                };
                if !o.lines.is_empty() {
                    let _ = write!(line, ": {}", o.lines.join(" / "));
                }
                if item.answer.as_deref() == Some(o.title.as_str()) {
                    line.push_str(" · PICKED by the user");
                }
                let scores: Vec<String> = item
                    .measures
                    .iter()
                    .filter_map(|m| {
                        let v = o.scores.get(&m.name)?;
                        let theirs = if o.theirs.contains(&m.name) {
                            " (the user's)"
                        } else {
                            ""
                        };
                        Some(format!("{} {v}{theirs}", m.name))
                    })
                    .collect();
                if !scores.is_empty() {
                    let _ = write!(line, " · {}", scores.join(", "));
                }
                line + &picture(&o.picture)
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// A panel as a line: `3. "Dodge" · player: swipe · sees: … · 1s · feel 5`.
#[must_use]
pub fn panel_line(n: usize, p: &Panel) -> String {
    let mut line = format!("{n}. \"{}\"", p.title);
    if let Some(d) = p.does.as_deref().filter(|d| !d.trim().is_empty()) {
        let _ = write!(line, " · player: {d}");
    }
    if let Some(s) = p.sees.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = write!(line, " · sees: {s}");
    }
    if let Some(s) = p.secs {
        let _ = write!(line, " · {s}s");
    }
    if let Some(f) = p.feel {
        let _ = write!(line, " · feel {f}");
    }
    match p.mark.as_deref() {
        Some("this") => line.push_str(" · marked YES (keep it like this)"),
        Some("not") => line.push_str(" · marked NOT LIKE THIS"),
        _ => {}
    }
    line
}

/// The two measures a compare's map shows, across and up: its `axes`, else its first two.
#[must_use]
pub fn axes(item: &Item) -> [Option<&str>; 2] {
    let known = |n: &str| item.measures.iter().any(|m| m.name == n);
    let chosen = item.axes.as_ref().filter(|[x, y]| known(x) && known(y));
    match chosen {
        Some([x, y]) => [Some(x.as_str()), Some(y.as_str())],
        None => [
            item.measures.first().map(|m| m.name.as_str()),
            item.measures.get(1).map(|m| m.name.as_str()),
        ],
    }
}

/// A short summary after the item's name: how many panels and how long, or what was picked.
#[must_use]
pub fn summary(item: &Item) -> Option<String> {
    match item.kind {
        ItemType::Storyboard => {
            let secs: f64 = item.panels.iter().filter_map(|p| p.secs).sum();
            let mut s = format!("{} panels", item.panels.len());
            if secs > 0.0 {
                let _ = write!(s, ", {secs}s");
            }
            Some(s)
        }
        ItemType::Compare => {
            let mut s = match &item.answer {
                Some(a) => format!("{} options, the user picked \"{a}\"", item.options.len()),
                None => format!("{} options, not picked yet", item.options.len()),
            };
            if !item.measures.is_empty() {
                let measures: Vec<String> = item
                    .measures
                    .iter()
                    .map(|m| {
                        let ends = match (&m.low, &m.high) {
                            (Some(l), Some(h)) => format!(" {l} → {h}"),
                            _ => String::new(),
                        };
                        let better = match m.better.as_deref() {
                            Some("low") => ", lower is better",
                            Some("high") => ", higher is better",
                            _ => "",
                        };
                        format!("{}{ends}{better}", m.name)
                    })
                    .collect();
                let _ = write!(s, " · scored 0-10 on: {}", measures.join("; "));
                let [x, y] = axes(item);
                if let (Some(x), Some(y)) = (x, y) {
                    let _ = write!(s, " · the map shows {x} (across) by {y} (up)");
                }
            }
            Some(s)
        }
        _ => None,
    }
}

/// A storyboard or compare drawn for the status picture (plain: an agent sees what's where).
/// `file_url` turns a board file into a URL the picture loads.
#[must_use]
pub fn html(
    board: &Board,
    dir: &Path,
    item: &Item,
    pos: &str,
    file_url: &dyn Fn(&str) -> Option<String>,
) -> String {
    let [pw, ph] = picture_box(item);
    let cw = cell_width(item);
    let [sw, sh] = item.size.unwrap_or(SCREEN);
    let pic = |p: &Option<String>, fallback: &str| -> String {
        let src = p.as_deref().and_then(|p| picture_src(board, dir, p));
        let url = src.as_deref().and_then(file_url);
        let inner = match (src, url) {
            (Some(src), Some(url)) if src.to_ascii_lowercase().ends_with(".html") => format!(
                "<iframe sandbox='allow-scripts' src='{}' style='position:absolute;left:0;top:0;border:0;width:{sw}px;height:{sh}px;transform:scale({});transform-origin:0 0'></iframe>",
                esc(&url),
                pw / sw.max(1.0)
            ),
            (Some(_), Some(url)) => format!(
                "<img src='{}' style='width:100%;height:100%;object-fit:contain'>",
                esc(&url)
            ),
            _ => format!(
                "<div style='padding:10px;color:#71717a;font-size:13px;text-align:center'>{}</div>",
                esc(fallback)
            ),
        };
        format!(
            "<div style='position:relative;width:{pw}px;height:{ph}px;margin:0 auto;overflow:hidden;background:#e4e4e7;border-radius:6px;display:flex;align-items:center;justify-content:center'>{inner}</div>"
        )
    };
    let mut cells = String::new();
    let title = esc(item.title.as_deref().unwrap_or_default());
    match item.kind {
        ItemType::Storyboard => {
            for (i, p) in item.panels.iter().enumerate() {
                let fallback = p.sees.as_deref().unwrap_or(&p.title);
                let _ = write!(
                    cells,
                    "<div style='width:{cw}px;flex:none'>{}<div style='font-size:13px;margin-top:6px'><b>{}.</b> {}</div>\
                     <div style='font-size:12px;color:#52525b'>{}{}</div></div>",
                    pic(&p.picture, fallback),
                    i + 1,
                    esc(&p.title),
                    esc(p.does.as_deref().unwrap_or_default()),
                    p.sees
                        .as_deref()
                        .map(|s| format!(" · {}", esc(s)))
                        .unwrap_or_default()
                );
            }
        }
        _ => {
            for (i, o) in item.options.iter().enumerate() {
                let picked = item.answer.as_deref() == Some(o.title.as_str());
                let border = if picked { "#6366f1" } else { "#d4d4d8" };
                let picture = if has_pictures(item) {
                    pic(&o.picture, &o.title)
                } else {
                    String::new()
                };
                let _ = write!(
                    cells,
                    "<div style='width:{cw}px;flex:none;border:2px solid {border};border-radius:8px;padding:6px'>{picture}\
                     <div style='font-size:14px;font-weight:600;margin-top:6px'>{}{}</div><div style='font-size:12px;color:#52525b'>{}</div></div>",
                    if item.measures.is_empty() {
                        esc(&o.title)
                    } else {
                        format!("{} · {}", letter(i), esc(&o.title))
                    },
                    if picked { " ✓" } else { "" },
                    o.lines
                        .iter()
                        .map(|l| esc(l))
                        .collect::<Vec<_>>()
                        .join("<br>")
                );
            }
        }
    }
    let table = score_table(item);
    format!(
        "<div class='i card' style='{pos};padding:{PAD}px'><div style='height:{}px;font-weight:600'>{title}</div>\
         <div style='display:flex;gap:{GAP}px'>{cells}</div>{table}</div>",
        HEAD - PAD
    )
}

/// Copies the files a storyboard's or compare's pictures use from board `from` into board `to`
/// (same paths), and points each picture at its file: a copy on another board shows the same
/// pictures. Pictures that name an item become that item's file.
pub fn copy_pictures(from_board: &Board, from: &Path, to: &Path, item: &mut Item) {
    let fix = |picture: &mut Option<String>| {
        let Some(src) = picture
            .as_deref()
            .and_then(|p| picture_src(from_board, from, p))
        else {
            return;
        };
        if let (Ok(a), Ok(b)) = (
            fsutil::join_inside(from, &src),
            fsutil::join_inside(to, &src),
        ) {
            if a != b && !b.exists() {
                if let Ok(bytes) = std::fs::read(&a) {
                    let _ = fsutil::write_atomic(&b, &bytes);
                }
            }
        }
        *picture = Some(src);
    };
    for p in &mut item.panels {
        fix(&mut p.picture);
    }
    for o in &mut item.options {
        fix(&mut o.picture);
    }
}

/// A compare's scores for the status picture: a row per measure, a column per option.
fn score_table(item: &Item) -> String {
    if item.kind != ItemType::Compare || item.measures.is_empty() {
        return String::new();
    }
    let mut out = format!(
        "<table style='margin-top:{GAP}px;font-size:13px;border-collapse:collapse'><tr><th></th>"
    );
    for i in 0..item.options.len() {
        let _ = write!(out, "<th style='padding:2px 8px'>{}</th>", letter(i));
    }
    out.push_str("</tr>");
    for m in &item.measures {
        let _ = write!(out, "<tr><td style='padding:2px 8px'>{}</td>", esc(&m.name));
        for o in &item.options {
            let v = o
                .scores
                .get(&m.name)
                .map(ToString::to_string)
                .unwrap_or_default();
            let _ = write!(
                out,
                "<td style='padding:2px 8px;text-align:center'>{v}</td>"
            );
        }
        out.push_str("</tr>");
    }
    out.push_str("</table>");
    out
}

/// An option's letter on the map and in the table (A, B, …).
#[must_use]
pub fn letter(i: usize) -> String {
    char::from_u32(u32::try_from(i).unwrap_or(25).min(25) + u32::from(b'A'))
        .unwrap_or('?')
        .to_string()
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\'', "&#39;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn story(n: usize) -> Item {
        Item {
            kind: ItemType::Storyboard,
            panels: (0..n)
                .map(|i| Panel {
                    title: format!("p{i}"),
                    ..Panel::default()
                })
                .collect(),
            ..Item::default()
        }
    }

    #[test]
    fn sizes_follow_the_panels_and_the_screen() {
        // A portrait phone: pictures 139×300, panels at their narrowest.
        assert_eq!(picture_box(&story(1)), [139.0, 300.0]);
        assert_eq!(
            size(&story(3)),
            [2.0 * PAD + 3.0 * 200.0 + 2.0 * GAP, 556.0]
        );
        // A wide screen: pictures as wide as the box.
        let wide = Item {
            size: Some([1280.0, 720.0]),
            ..story(2)
        };
        assert_eq!(picture_box(&wide), [260.0, 146.0]);
        assert_eq!(size(&wide)[0], 2.0 * PAD + 2.0 * 260.0 + GAP);
    }

    #[test]
    fn words_name_pictures_and_picks() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("media")).unwrap();
        std::fs::write(tmp.path().join("media/a.png"), b"x").unwrap();
        let mut item = story(2);
        item.panels[0].picture = Some("media/a.png".into());
        item.panels[0].does = Some("tap".into());
        item.panels[1].picture = Some("gone".into());
        let board = Board::default();
        let lines = words(&board, tmp.path(), &item);
        assert_eq!(lines[0], "1. \"p0\" · player: tap · picture `media/a.png`");
        assert!(lines[1].contains("NOT FOUND"), "{lines:?}");

        let pick = Item {
            kind: ItemType::Compare,
            answer: Some("B".into()),
            options: vec![
                Choice {
                    title: "A".into(),
                    ..Choice::default()
                },
                Choice {
                    title: "B".into(),
                    lines: vec!["calm".into()],
                    ..Choice::default()
                },
            ],
            ..Item::default()
        };
        let lines = words(&board, tmp.path(), &pick);
        assert!(lines[1].starts_with("\"B\": calm · PICKED"), "{lines:?}");
        assert_eq!(summary(&pick).unwrap(), "2 options, the user picked \"B\"");

        // Scored: each option's scores, the user's marked, and what the map shows.
        let mut scored = pick.clone();
        scored.measures = vec![
            Measure {
                name: "Cost".into(),
                better: Some("low".into()),
                ..Measure::default()
            },
            Measure {
                name: "Fun".into(),
                ..Measure::default()
            },
        ];
        scored.options[0].scores = [("Cost".to_owned(), 2.0), ("Fun".to_owned(), 7.0)].into();
        scored.options[0].theirs = vec!["Fun".into()];
        let lines = words(&board, tmp.path(), &scored);
        assert_eq!(lines[0], "A \"A\" · Cost 2, Fun 7 (the user's)");
        let said = summary(&scored).unwrap();
        assert!(
            said.ends_with(
                "scored 0-10 on: Cost, lower is better; Fun · the map shows Cost (across) by Fun (up)"
            ),
            "{said}"
        );
        assert_eq!(size(&scored)[0], 2.0 * PAD + SCORES_MIN_W);
    }
}
