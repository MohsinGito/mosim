//! Short text views of a rigged character for agents (doc 19, A4): `mosim anim body` and
//! `mosim anim moves`, and the animation brief's target block. Read from the files alone (no
//! node), a few lines each, so an agent pulls what it needs instead of reading the JSON.

use std::fmt::Write as _;

use mosim_project::{Project, fsutil};
use serde_json::Value;

use crate::error::{Error, Result};

type Pt = (f64, f64);

fn pt(v: Option<&Value>) -> Option<Pt> {
    let a = v?.as_array()?;
    Some((a.first()?.as_f64()?, a.get(1)?.as_f64()?))
}

fn dist(a: Pt, b: Pt) -> f64 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

fn num(v: f64) -> String {
    if (v - v.round()).abs() < 0.05 {
        format!("{v:.0}")
    } else {
        format!("{v:.1}")
    }
}

fn read(project: &Project, id: &str, rel: &str) -> Result<Value> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(Error::Invalid(format!(
            "{id:?} is not a valid character id"
        )));
    }
    let path = project.meta_dir().join("characters").join(id).join(rel);
    fsutil::read_json(&path).map_err(|_| Error::NotFound(format!("{id}/{rel}")))
}

fn arr(v: &Value, key: &str) -> Vec<Value> {
    v.get(key)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn s<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// Template, height, joints with lengths, handles with reach, pieces and looks, dangles,
/// outfits and stance, about ten lines.
#[allow(clippy::too_many_lines)]
pub fn body(project: &Project, id: &str) -> Result<String> {
    let body = read(project, id, "body.json")?;
    let template_id = s(&body, "template").unwrap_or("humanoid").to_owned();
    let template = crate::anim::library()
        .templates
        .into_iter()
        .find(|t| s(t, "id") == Some(template_id.as_str()))
        .unwrap_or(Value::Null);
    let joints = arr(&body, "joints");
    let at = |name: &str| {
        joints
            .iter()
            .find(|j| s(j, "name") == Some(name))
            .and_then(|j| pt(j.get("at")))
    };
    let mut out = String::new();
    let origin = pt(body.get("origin")).unwrap_or((512.0, 960.0));
    let top = joints
        .iter()
        .flat_map(|j| [pt(j.get("at")), pt(j.get("tip"))])
        .flatten()
        .map(|p| origin.1 - p.1)
        .fold(0.0_f64, f64::max);
    let canvas = pt(body.get("canvas")).unwrap_or((1024.0, 1024.0));
    let _ = writeln!(
        out,
        "{id} · {template_id} · {} px tall · canvas {}×{} · y up, art pixels, (0,0) at the feet",
        num(top),
        num(canvas.0),
        num(canvas.1)
    );
    // Joints: name and length (to its tip, else its first child).
    let mut list = Vec::new();
    for j in &joints {
        let Some(name) = s(j, "name") else { continue };
        let Some(p) = pt(j.get("at")) else { continue };
        let end = pt(j.get("tip")).or_else(|| {
            joints
                .iter()
                .find(|c| s(c, "parent") == Some(name))
                .and_then(|c| pt(c.get("at")))
        });
        list.push(match end {
            Some(e) if dist(p, e) > 0.5 => format!("{name} {}", num(dist(p, e))),
            _ => name.to_owned(),
        });
    }
    let _ = writeln!(out, "joints ({}): {}", list.len(), list.join(", "));
    // Handles with reach.
    let mut handles = Vec::new();
    for h in arr(&template, "handles") {
        let Some(name) = s(&h, "name") else { continue };
        let joint = s(&h, "joint").unwrap_or(name);
        if at(joint).is_none() {
            continue;
        }
        let chain: Vec<String> = arr(&h, "chain")
            .iter()
            .filter_map(|c| c.as_str().map(str::to_owned))
            .collect();
        let mut tags = Vec::new();
        if !chain.is_empty() {
            let mut pts: Vec<Pt> = chain.iter().filter_map(|c| at(c)).collect();
            if let Some(end) = at(joint) {
                pts.push(end);
            }
            let reach: f64 = pts.windows(2).map(|w| dist(w[0], w[1])).sum();
            tags.push(format!("reach {}", num(reach)));
        }
        if let Some(space) = s(&h, "in") {
            tags.push(format!("in {space}"));
        }
        if h.get("pin").and_then(Value::as_bool) == Some(true) {
            tags.push("pinned".into());
        }
        if h.get("body").and_then(Value::as_bool) == Some(true) {
            tags.push("turn/x/y".into());
        }
        if h.get("tip").and_then(Value::as_bool) == Some(true) {
            tags.push("tip".into());
        }
        handles.push(if tags.is_empty() {
            name.to_owned()
        } else {
            format!("{name} ({})", tags.join(", "))
        });
    }
    if !handles.is_empty() {
        let _ = writeln!(out, "handles: {}", handles.join(" · "));
    }
    let pieces = arr(&body, "pieces");
    if pieces.is_empty() {
        out.push_str("pieces: none yet (add parts, then fit)\n");
    } else {
        let list: Vec<String> = pieces
            .iter()
            .filter_map(|p| {
                let name = s(p, "name")?;
                let joint = s(p, "joint").unwrap_or("?");
                let mut t = match s(p, "to") {
                    Some(to) => format!("{name} ({joint}→{to}"),
                    None => format!("{name} ({joint}"),
                };
                let looks: Vec<&str> = p
                    .get("looks")
                    .and_then(Value::as_object)
                    .map(|o| o.keys().map(String::as_str).collect())
                    .unwrap_or_default();
                if !looks.is_empty() {
                    let _ = write!(t, "; looks {}", looks.join(", "));
                }
                if p.get("hidden").and_then(Value::as_bool) == Some(true) {
                    t.push_str("; hidden");
                }
                if let Some(o) = s(p, "outfit") {
                    let _ = write!(t, "; only with {o}");
                }
                if p.get("tint").is_some() {
                    t.push_str("; tint mask");
                }
                t.push(')');
                Some(t)
            })
            .collect();
        let _ = writeln!(out, "pieces ({}): {}", list.len(), list.join(", "));
    }
    let dangles: Vec<String> = arr(&body, "dangles")
        .iter()
        .filter_map(|d| {
            let name = s(d, "name")?;
            let n = d.get("joints").and_then(Value::as_u64).unwrap_or(3);
            Some(format!(
                "{name} ({name}.1–{name}.{n} on {}, {})",
                s(d, "parent").unwrap_or("?"),
                s(d, "preset").unwrap_or("hair")
            ))
        })
        .collect();
    if !dangles.is_empty() {
        let _ = writeln!(
            out,
            "dangles (move by themselves, never key them): {}",
            dangles.join(", ")
        );
    }
    let outfits: Vec<String> = arr(&body, "outfits")
        .iter()
        .filter_map(outfit_text)
        .collect();
    if !outfits.is_empty() {
        let _ = writeln!(
            out,
            "outfits (worn together, later ones win): {}",
            outfits.join("; ")
        );
    }
    if let Some(stance) = body.get("stance").and_then(Value::as_object)
        && !stance.is_empty()
    {
        let parts: Vec<String> = stance
            .iter()
            .map(|(k, v)| {
                let mut bits = Vec::new();
                if let Some(r) = v.get("rotate").and_then(Value::as_f64) {
                    bits.push(format!("{}°", num(r)));
                }
                for axis in ["x", "y"] {
                    if let Some(d) = v.get(axis).and_then(Value::as_f64) {
                        bits.push(format!("{axis} {}", num(d)));
                    }
                }
                format!("{k} {}", bits.join(" "))
            })
            .collect();
        let _ = writeln!(out, "stance: {}", parts.join(", "));
    }
    Ok(out)
}

/// `knight: redraws torso, hand_f (fist); masks torso; tints torso #3355cc; dangles cape`.
fn outfit_text(o: &Value) -> Option<String> {
    let name = s(o, "name")?;
    let keys = |k: &str| -> Vec<String> {
        o.get(k)
            .and_then(Value::as_object)
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default()
    };
    let mut bits = Vec::new();
    let looks = keys("looks");
    if !looks.is_empty() {
        bits.push(format!("redraws {}", looks.join(", ")));
    }
    let masks = keys("masks");
    if !masks.is_empty() {
        bits.push(format!("masks {}", masks.join(", ")));
    }
    if let Some(t) = o.get("tints").and_then(Value::as_object)
        && !t.is_empty()
    {
        let list: Vec<String> = t
            .iter()
            .map(|(k, v)| format!("{k} {}", v.as_str().unwrap_or("?")))
            .collect();
        bits.push(format!("tints {}", list.join(", ")));
    }
    let dangles: Vec<String> = arr(o, "dangles")
        .iter()
        .filter_map(|d| d.as_str().map(str::to_owned))
        .collect();
    if !dangles.is_empty() {
        bits.push(format!("dangles {}", dangles.join(", ")));
    }
    Some(if bits.is_empty() {
        name.to_owned()
    } else {
        format!("{name}: {}", bits.join("; "))
    })
}

fn spacing(p: &Value) -> Option<String> {
    match p.get("spacing")? {
        Value::String(s) => Some(s.clone()),
        Value::Array(_) => Some("curve".into()),
        _ => None,
    }
}

/// A move's poses in one line: `0 ready · 6 anticipation smooth (hand.r, chest) · …`.
fn poses_line(m: &Value) -> String {
    let mut poses = arr(m, "poses");
    poses.sort_by(|a, b| {
        let at = |p: &Value| p.get("at").and_then(Value::as_f64).unwrap_or(0.0);
        at(a).total_cmp(&at(b))
    });
    poses
        .iter()
        .map(|p| {
            let at = p.get("at").and_then(Value::as_f64).unwrap_or(0.0);
            let mut t = format!("{} {}", num(at), s(p, "role").unwrap_or("pose"));
            if let Some(sp) = spacing(p) {
                let _ = write!(t, " {sp}");
            }
            let goals: Vec<&str> = p
                .as_object()
                .map(|o| {
                    o.keys()
                        .filter(|k| {
                            !matches!(k.as_str(), "at" | "role" | "spacing" | "label" | "note")
                        })
                        .map(String::as_str)
                        .collect()
                })
                .unwrap_or_default();
            if !goals.is_empty() {
                let _ = write!(t, " ({})", goals.join(", "));
            }
            t
        })
        .collect::<Vec<_>>()
        .join(" · ")
}

fn beat_text(b: &Value) -> String {
    let at = b.get("at").and_then(Value::as_f64).unwrap_or(0.0);
    let mut t = num(at);
    for key in ["moment", "sound", "fx", "signal", "flash"] {
        if let Some(v) = s(b, key) {
            let _ = write!(t, " {key} {v}");
        }
    }
    if let Some(c) = b.get("camera").and_then(Value::as_f64) {
        let _ = write!(t, " camera {}", num(c));
    }
    if let Some(on) = s(b, "on") {
        let _ = write!(t, " on {on}");
    }
    if let Some(f) = b.get("for").and_then(Value::as_f64) {
        let _ = write!(t, " for {}", num(f));
    }
    t
}

/// One move, two or three lines.
#[must_use]
pub fn move_text(name: &str, m: &Value) -> String {
    let fps = m.get("fps").and_then(Value::as_f64).unwrap_or(30.0);
    let len = m.get("length").and_then(Value::as_f64).unwrap_or(0.0);
    let mut out = format!(
        "{name} · {} · {} f ({:.2} s)",
        s(m, "kind").unwrap_or("?"),
        num(len),
        len / fps.max(1.0)
    );
    if let Some(feel) = m.get("feel").and_then(Value::as_object)
        && !feel.is_empty()
    {
        let f: Vec<String> = feel
            .iter()
            .filter_map(|(k, v)| v.as_f64().map(|v| format!("{k} {v}")))
            .collect();
        let _ = write!(out, " · feel {}", f.join(", "));
    }
    let _ = write!(out, "\n  poses: {}", poses_line(m));
    let beats: Vec<String> = arr(m, "beats").iter().map(beat_text).collect();
    if !beats.is_empty() {
        let _ = write!(out, "\n  beats: {}", beats.join(" · "));
    }
    if m.get("additive").and_then(Value::as_bool) == Some(true) {
        out.push_str("\n  additive: plays on top of another move");
    }
    if let Some(o) = m.get("offsets").and_then(Value::as_object)
        && !o.is_empty()
    {
        let list: Vec<String> = o
            .iter()
            .map(|(k, v)| format!("{k} {}", num(v.as_f64().unwrap_or(0.0))))
            .collect();
        let _ = write!(out, "\n  offsets: {}", list.join(", "));
    }
    if let Some(c) = m.get("curves") {
        let line = curves_text(c);
        if !line.is_empty() {
            let _ = write!(out, "\n  curves: {line}");
        }
    }
    for layer in arr(m, "layers") {
        let mut line = format!(
            "{} ×{}",
            s(&layer, "name").unwrap_or("layer"),
            num(layer.get("weight").and_then(Value::as_f64).unwrap_or(1.0))
        );
        if layer.get("mute").and_then(Value::as_bool) == Some(true) {
            line.push_str(" (muted)");
        }
        let _ = write!(
            out,
            "\n  layer {line}: {}",
            curves_text(layer.get("curves").unwrap_or(&Value::Null))
        );
    }
    keys_text(m, &mut out);
    out.push('\n');
    out
}

/// Colour and draw-order keys, one line each.
fn keys_text(m: &Value, out: &mut String) {
    if let Some(c) = m.get("colors").and_then(Value::as_object)
        && !c.is_empty()
    {
        let list: Vec<String> = c
            .iter()
            .map(|(piece, keys)| {
                let ks: Vec<String> = keys
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .map(|k| {
                                format!(
                                    "{} {}",
                                    num(k.get(0).and_then(Value::as_f64).unwrap_or(0.0)),
                                    k.get(1).and_then(Value::as_str).unwrap_or("?")
                                )
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                format!("{piece} [{}]", ks.join(", "))
            })
            .collect();
        let _ = write!(out, "\n  colors: {}", list.join(" · "));
    }
    let order: Vec<String> = arr(m, "order")
        .iter()
        .map(|k| {
            let at = num(k.get("at").and_then(Value::as_f64).unwrap_or(0.0));
            let list = |key: &str| -> Vec<String> {
                arr(k, key)
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            };
            let mut bits = Vec::new();
            let front = list("front");
            if !front.is_empty() {
                bits.push(format!("front {}", front.join(" ")));
            }
            let back = list("back");
            if !back.is_empty() {
                bits.push(format!("back {}", back.join(" ")));
            }
            if let Some(a) = k.get("above").and_then(Value::as_object) {
                for (p, t) in a {
                    bits.push(format!("{p} above {}", t.as_str().unwrap_or("?")));
                }
            }
            if bits.is_empty() {
                format!("{at} body order")
            } else {
                format!("{at} {}", bits.join(", "))
            }
        })
        .collect();
    if !order.is_empty() {
        let _ = write!(out, "\n  order: {}", order.join(" · "));
    }
}

/// `elbow.r rotate 4 keys (3–9), chest x 2 keys (0–2)`.
fn curves_text(c: &Value) -> String {
    let Some(joints) = c.as_object() else {
        return String::new();
    };
    let mut out = Vec::new();
    for (joint, chans) in joints {
        let Some(chans) = chans.as_object() else {
            continue;
        };
        for (ch, keys) in chans {
            let frames: Vec<f64> = keys
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|k| k.get(0).and_then(Value::as_f64))
                        .collect()
                })
                .unwrap_or_default();
            let (Some(lo), Some(hi)) = (
                frames.iter().copied().reduce(f64::min),
                frames.iter().copied().reduce(f64::max),
            ) else {
                continue;
            };
            out.push(format!(
                "{joint} {ch} {} key{} ({}–{})",
                frames.len(),
                if frames.len() == 1 { "" } else { "s" },
                num(lo),
                num(hi)
            ));
        }
    }
    out.join(", ")
}

/// Every move of a character, two or three lines each (or just one move).
pub fn moves(project: &Project, id: &str, only: Option<&str>) -> Result<String> {
    let state = crate::anim::state(project, id)?;
    let mut out = String::new();
    for m in &state.moves {
        if only.is_some_and(|o| o != m.name) {
            continue;
        }
        if let Some(e) = &m.error {
            let _ = writeln!(out, "{} · problem: {e}", m.name);
            continue;
        }
        out.push_str(&move_text(&m.name, &m.data));
    }
    if out.is_empty() {
        out = match only {
            Some(name) => return Err(Error::NotFound(format!("move {id}/{name}"))),
            None => format!(
                "no moves yet: write .mosim/characters/{id}/moves/<name>.move.json (start from `mosim anim library`)\n"
            ),
        };
    }
    Ok(out)
}

/// Library moves that fit a template (or all), one line each.
#[must_use]
pub fn library(template: Option<&str>) -> String {
    let lib = crate::anim::library();
    let mut out = String::new();
    for t in &lib.templates {
        let id = s(t, "id").unwrap_or_default();
        if template.is_some_and(|w| w != id) {
            continue;
        }
        let unit = t.get("unit").and_then(Value::as_f64).unwrap_or(100.0);
        let _ = writeln!(
            out,
            "# {id}: {} (moves written for a body {} px tall; scale `to`/`x`/`y` by height/{})",
            s(t, "about").unwrap_or_default(),
            num(unit),
            num(unit)
        );
        for m in lib.moves.iter().filter(|m| m.template == id) {
            let fps = m.data.get("fps").and_then(Value::as_f64).unwrap_or(30.0);
            let len = m.data.get("length").and_then(Value::as_f64).unwrap_or(0.0);
            let _ = writeln!(
                out,
                "- {} · {} · {} f ({:.2} s) · {}",
                m.name,
                s(&m.data, "kind").unwrap_or("?"),
                num(len),
                len / fps.max(1.0),
                poses_line(&m.data)
            );
        }
        let _ = writeln!(
            out,
            "  `mosim anim library {id} --show <name>` prints one as JSON to copy into moves/"
        );
    }
    out
}

/// A library move's JSON, pretty.
pub fn library_move(template: &str, name: &str) -> Result<String> {
    crate::anim::library()
        .moves
        .into_iter()
        .find(|m| m.template == template && m.name == name)
        .map(|m| fsutil::format_json(&m.data))
        .ok_or_else(|| Error::NotFound(format!("library move {template}/{name}")))
}
