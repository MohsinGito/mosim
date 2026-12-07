//! Move checks (doc 19, Free checks): advisory, 0 tokens, one line each in `mosim anim lint`.
//! The TypeScript player bakes each move and hands over what it decided (solver notes, the key
//! poses with their pins, every handle's path frame by frame, the joints the bake moves; see
//! `lintFacts` in `runtime/src/core/rig/tool.ts`); the judging happens here, against the move
//! file and the body.

#![allow(clippy::cast_precision_loss)]

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

use super::geom::{Pt, js_round};
use super::measure::{POSE_KEYS, at_of, measure_move, sorted_poses};
use crate::anim_tool::AnimIssue;

/// What the player decided for one move.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MoveFacts {
    pub name: String,
    /// Why the bake threw, when it did (nothing else is filled then).
    pub error: Option<String>,
    /// Frames, rounded up.
    pub frames: usize,
    /// Solver notes by pose index in the file, in the order the solver met them.
    pub notes: Vec<(usize, Vec<String>)>,
    /// Key poses after feel timing, in time order.
    pub poses: Vec<PoseFacts>,
    /// Handle → world position per frame.
    pub arcs: HashMap<String, Vec<Pt>>,
    /// Joint indices the bake changes.
    pub moved: Vec<usize>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct PoseFacts {
    pub at: f64,
    /// `snap`, `smooth`, `hold`, `linear` or a custom curve.
    pub spacing: Option<Value>,
    /// Pinned handles and where.
    pub pins: HashMap<String, Pt>,
}

/// The built body, as the moves see it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct BodyFacts {
    pub height: f64,
    /// Every joint of the built rig (own, dangles', aim joints), in rig order.
    pub joints: Vec<String>,
    pub pieces: Vec<String>,
    /// `piece.shape` names.
    pub shapes: Vec<String>,
    pub paths: Vec<String>,
    pub follows: Vec<String>,
    /// Solver handles in solve order, and whether each moves a chain.
    pub handles: Vec<HandleFacts>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct HandleFacts {
    pub name: String,
    pub chain: bool,
}

/// Reference lengths (frames at 30 fps) by move name prefix (doc 19, "Fixed lengths").
const LENGTHS: [(&[&str], f64); 8] = [
    (&["idle"], 80.0),
    (&["run", "walk"], 20.0),
    (&["hit", "hurt"], 18.0),
    (&["block"], 15.0),
    (&["die", "death"], 30.0),
    (&["stun"], 40.0),
    (&["knock"], 45.0),
    (&["skill", "cast", "slash", "attack"], 40.0),
];

/// The reference length for a move name, frames at 30 fps, if the table has one.
#[must_use]
pub fn reference_length(name: &str) -> Option<f64> {
    LENGTHS
        .iter()
        .find(|(starts, _)| starts.iter().any(|s| name.starts_with(s)))
        .map(|(_, n)| *n)
}

fn near(a: Pt, b: Pt) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// JavaScript's `Number.prototype.toString` for the numbers these messages print.
#[allow(clippy::float_cmp)]
fn js_num(x: f64) -> String {
    if x.is_finite() && x == x.trunc() && x.abs() < 1e21 {
        format!("{x:.0}")
    } else {
        format!("{x}")
    }
}

/// `Number.prototype.toFixed`: ties go away from zero, as JavaScript does (Rust's go to even).
fn to_fixed(x: f64, digits: usize) -> String {
    let plain = format!("{x:.digits$}");
    let exact = format!("{:.40}", x.abs());
    let Some(dot) = exact.find('.') else {
        return plain;
    };
    let rest = &exact[dot + 1 + digits..];
    let tie = rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0');
    if !tie {
        return plain;
    }
    let step = 10f64.powi(i32::try_from(digits).unwrap_or(0));
    let up = ((x.abs() * step).floor() + 1.0) / step;
    format!("{:.digits$}", if x < 0.0 { -up } else { up })
}

/// The goals of a pose: object fields other than at/role/spacing/label.
fn goals(p: &Value) -> Vec<&String> {
    p.as_object()
        .into_iter()
        .flatten()
        .filter(|(k, v)| !POSE_KEYS.contains(&k.as_str()) && v.is_object())
        .map(|(k, _)| k)
        .collect()
}

fn keys_of(v: Option<&Value>) -> impl Iterator<Item = &String> {
    v.and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(k, _)| k)
}

/// Adds `k` unless it is already there (a set that keeps first-seen order).
fn add(list: &mut Vec<String>, k: &str) {
    if !list.iter().any(|x| x == k) {
        list.push(k.to_owned());
    }
}

/// Frames (baked time) where a deliberate jump may happen: snaps, holds and one-frame gaps.
fn deliberate(poses: &[PoseFacts]) -> Vec<i64> {
    let mut out = Vec::new();
    for w in poses.windows(2) {
        let (prev, p) = (&w[0], &w[1]);
        let s = p.spacing.as_ref().and_then(Value::as_str);
        if s == Some("snap") || s == Some("hold") || p.at - prev.at <= 2.5 {
            #[allow(clippy::cast_possible_truncation)]
            let (from, to) = (prev.at.floor() as i64, js_round(p.at) as i64);
            out.extend(from..=to + 1);
        }
    }
    out
}

/// The joints of every dangle in a body (`<name>.1…`).
#[must_use]
pub fn dangle_joints(body: &Value) -> Vec<String> {
    body.get("dangles")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|d| {
            let name = d.get("name").and_then(Value::as_str).unwrap_or_default();
            let n = d.get("joints").and_then(Value::as_u64).unwrap_or(3);
            (1..=n).map(move |i| format!("{name}.{i}"))
        })
        .collect()
}

/// Checks one move (its file and what the player made of it) against the body.
#[must_use]
#[allow(clippy::too_many_lines, clippy::many_single_char_names)]
pub fn lint_move(
    m: &Value,
    facts: &MoveFacts,
    built: &BodyFacts,
    dangles: &[String],
) -> Vec<AnimIssue> {
    let name = facts.name.as_str();
    let mut out = Vec::new();
    let mut push =
        |code: &str, severity: &str, frame: Option<f64>, target: Option<&str>, message: String| {
            out.push(AnimIssue {
                code: code.into(),
                severity: severity.into(),
                r#move: Some(name.to_owned()),
                frame,
                target: target.map(str::to_owned),
                message,
            });
        };
    if let Some(e) = &facts.error {
        push("anim.bake", "error", None, None, format!("can't bake: {e}"));
        return out;
    }
    let kind = m.get("kind").and_then(Value::as_str).unwrap_or_default();
    let fps = m.get("fps").and_then(Value::as_f64).unwrap_or(30.0);
    let length = m.get("length").and_then(Value::as_f64).unwrap_or(0.0);
    let file_poses: &[Value] = m
        .get("poses")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);
    let sorted = sorted_poses(m);
    let no_arc: Vec<Pt> = Vec::new();
    let arc_of = |h: &str| facts.arcs.get(h).unwrap_or(&no_arc);

    // Reach: the solver had to drag the body further than the pose implies.
    for (index, notes) in &facts.notes {
        let at = file_poses.get(*index).map(at_of);
        for note in notes {
            push(
                "anim.reach",
                "warning",
                at,
                Some(note.split(' ').next().unwrap_or_default()),
                format!("pose at {}: {note}", at.map_or("?".into(), js_num)),
            );
        }
    }

    // Foot slide: a handle pinned at the same spot on both sides of a gap moves in between.
    for h in built.handles.iter().filter(|h| h.chain) {
        let arc = arc_of(&h.name);
        let mut worst = 0.0;
        let mut at = -1.0;
        for w in facts.poses.windows(2) {
            let (Some(a), Some(b)) = (w[0].pins.get(&h.name), w[1].pins.get(&h.name)) else {
                continue;
            };
            if near(*a, *b) > 0.5 {
                continue;
            }
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let (from, to) = (w[0].at.ceil().max(0.0) as usize, w[1].at.floor());
            let mut f = from;
            while (f as f64) <= to {
                if let Some(p) = arc.get(f) {
                    let d = near(*p, *a);
                    if d > worst {
                        worst = d;
                        at = f as f64;
                    }
                }
                f += 1;
            }
        }
        if worst > 2.0 {
            push(
                "anim.foot-slide",
                "warning",
                Some(at),
                Some(&h.name),
                format!(
                    "{} is pinned but slides {} px around frame {}",
                    h.name,
                    js_num(js_round(worst)),
                    js_num(at)
                ),
            );
        }
    }

    // Loop seam: the last frame meets the first, in place and in speed.
    if kind == "loop" && facts.frames > 2 {
        let n = facts.frames;
        for h in &built.handles {
            let arc = arc_of(&h.name);
            let (Some(a0), Some(a1), Some(z), Some(y)) =
                (arc.first(), arc.get(1), arc.get(n), arc.get(n - 1))
            else {
                continue;
            };
            let gap = near(*a0, *z);
            let dv = near([a1[0] - a0[0], a1[1] - a0[1]], [z[0] - y[0], z[1] - y[1]]);
            if gap > 2.0 || dv > 3f64.max(built.height * 0.02) {
                push(
                    "anim.loop-seam",
                    "warning",
                    Some(n as f64),
                    Some(&h.name),
                    if gap > 2.0 {
                        format!(
                            "{} ends {} px from where the loop starts",
                            h.name,
                            js_num(js_round(gap))
                        )
                    } else {
                        format!(
                            "{} changes speed at the loop seam ({} px/frame)",
                            h.name,
                            js_num(js_round(dv))
                        )
                    },
                );
                break;
            }
        }
    }

    // Pop: a one-frame jump that is not a snap, hold or one-frame gap.
    let ok = deliberate(&facts.poses);
    let mut pop_at: Vec<usize> = Vec::new();
    for h in &built.handles {
        let arc = arc_of(&h.name);
        let steps: Vec<f64> = arc.windows(2).map(|w| near(w[0], w[1])).collect();
        let mut by_size = steps.clone();
        by_size.sort_by(f64::total_cmp);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let typical = by_size
            .get((steps.len() as f64 * 0.75).floor() as usize)
            .copied()
            .unwrap_or(0.0);
        for (i, d) in steps.iter().enumerate() {
            let f = i + 1;
            if ok.contains(&i64::try_from(f).unwrap_or(i64::MAX)) || pop_at.contains(&f) {
                continue;
            }
            if *d > (built.height * 0.12).max(typical * 4.0) {
                pop_at.push(f);
                push(
                    "anim.pop",
                    "warning",
                    Some(f as f64),
                    Some(&h.name),
                    format!(
                        "{} jumps {} px in one frame at {f} (make it a snap, or add a breakdown)",
                        h.name,
                        js_num(js_round(*d))
                    ),
                );
            }
        }
    }

    // Lockstep and even spacing (actions read robotic).
    let posed = sorted.iter().filter(|p| !goals(p).is_empty()).count();
    if kind != "loop" && posed >= 3 {
        let overlap = m
            .pointer("/feel/overlap")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            > 0.05;
        let offsets = keys_of(m.get("offsets")).next().is_some();
        let curves = keys_of(m.get("curves")).next().is_some();
        if !overlap && !offsets && !curves {
            push(
                "anim.lockstep",
                "warning",
                None,
                None,
                "every joint moves on the same frames: add Overlap (feel.overlap) or offsets so the chest leads and the hands follow".into(),
            );
        }
        let gaps: Vec<f64> = sorted
            .windows(2)
            .map(|w| at_of(w[1]) - at_of(w[0]))
            .collect();
        let (lo, hi) = gaps
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), g| {
                (lo.min(*g), hi.max(*g))
            });
        let even = gaps.len() >= 3 && hi - lo <= 1.0;
        let smooth = sorted.iter().skip(1).all(|p| {
            p.get("spacing").is_none_or(|s| {
                s.as_str().is_some_and(|s| s.is_empty() || s == "smooth") || s.is_null()
            })
        });
        if even && smooth {
            push(
                "anim.even-spacing",
                "warning",
                None,
                None,
                format!(
                    "poses are {} frames apart with smooth spacing throughout: snap into the contact and hold after it",
                    js_num(gaps[0])
                ),
            );
        }
    }

    // Dangle joints are never keyed while their physics is on.
    let mut keyed: Vec<String> = Vec::new();
    for p in file_poses {
        for k in goals(p) {
            add(&mut keyed, k);
        }
    }
    for k in keys_of(m.get("curves")).chain(keys_of(m.get("offsets"))) {
        add(&mut keyed, k);
    }
    for k in keyed.iter().filter(|k| dangles.contains(k)) {
        push(
            "anim.dangle-keyed",
            "warning",
            None,
            Some(k),
            format!("{k} belongs to a dangle (it moves by itself); remove its keys"),
        );
    }

    // Curves, layers and offsets name joints; colour and draw-order keys name pieces.
    let mut joints: Vec<String> = Vec::new();
    for k in keys_of(m.get("curves")) {
        add(&mut joints, k);
    }
    for l in m
        .get("layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        for k in keys_of(l.get("curves")) {
            add(&mut joints, k);
        }
    }
    for k in keys_of(m.get("offsets")) {
        add(&mut joints, k);
    }
    for k in joints.iter().filter(|k| !built.joints.contains(k)) {
        push(
            "anim.joint",
            "warning",
            None,
            Some(k),
            format!("curves or offsets name {k}, which the body doesn't have"),
        );
    }
    let mut pieces: Vec<String> = Vec::new();
    for k in keys_of(m.get("colors")).filter(|k| k.as_str() != "*") {
        add(&mut pieces, k);
    }
    for o in m
        .get("order")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        for side in ["front", "back"] {
            for k in o.get(side).and_then(Value::as_array).into_iter().flatten() {
                if let Some(k) = k.as_str() {
                    add(&mut pieces, k);
                }
            }
        }
        for (a, b) in o
            .get("above")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            add(&mut pieces, a);
            if let Some(b) = b.as_str() {
                add(&mut pieces, b);
            }
        }
    }
    for k in pieces.iter().filter(|k| !built.pieces.contains(k)) {
        push(
            "anim.piece",
            "warning",
            None,
            Some(k),
            format!("colour or draw-order keys name {k}, which isn't a piece"),
        );
    }

    // Shape, path and follow keys name what the body has.
    for k in keys_of(m.get("shapes")).filter(|k| !built.shapes.contains(k)) {
        push(
            "anim.piece",
            "warning",
            None,
            Some(k),
            format!("shape keys name {k}, which no meshed piece has (mosim anim shape adds one)"),
        );
    }
    for k in keys_of(m.get("paths")).filter(|k| !built.paths.contains(k)) {
        push(
            "anim.joint",
            "warning",
            None,
            Some(k),
            format!("path keys name {k}, which the body doesn't have (mosim anim path adds one)"),
        );
    }
    for k in keys_of(m.get("follows")).filter(|k| !built.follows.contains(k)) {
        push(
            "anim.joint",
            "warning",
            None,
            Some(k),
            format!(
                "follow keys name {k}, which the body doesn't have (mosim anim follow adds one)"
            ),
        );
    }

    // Beats: a contact without a beat; beats on joints that don't exist.
    let beats: &[Value] = m
        .get("beats")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);
    if kind != "loop" {
        for p in sorted
            .iter()
            .filter(|p| p.get("role").and_then(Value::as_str) == Some("contact"))
        {
            let at = at_of(p);
            if !beats.iter().any(|b| (at_of(b) - at).abs() <= 2.0) {
                push(
                    "anim.beat",
                    "warning",
                    Some(at),
                    None,
                    format!(
                        "the contact at {} has no beat: add a moment, sound or hit signal there",
                        js_num(at)
                    ),
                );
            }
        }
    }
    for b in beats {
        let at = at_of(b);
        if at < 0.0 || at > length {
            push(
                "anim.beat",
                "warning",
                Some(at),
                None,
                format!(
                    "beat at {} is outside the move (0–{})",
                    js_num(at),
                    js_num(length)
                ),
            );
        }
        if let Some(on) = b
            .get("on")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            let joint = on.strip_suffix(".tip").unwrap_or(on);
            if !built.joints.iter().any(|j| j == joint) {
                push(
                    "anim.beat",
                    "warning",
                    Some(at),
                    Some(on),
                    format!(
                        "beat at {} is on {on}, which the body doesn't have",
                        js_num(at)
                    ),
                );
            }
        }
    }

    // Coverage (info, doc 19, engine split): joints the move never moves, and keys per second as keyed.
    let posable: Vec<(usize, &String)> = built
        .joints
        .iter()
        .enumerate()
        .filter(|(i, j)| *i > 0 && !dangles.contains(j))
        .collect();
    let still: Vec<&str> = posable
        .iter()
        .filter(|(i, _)| !facts.moved.contains(i))
        .map(|(_, j)| j.as_str())
        .collect();
    let measured = measure_move(name, m);
    let listed = if still.is_empty() {
        String::new()
    } else {
        format!(
            ": {}{}",
            still
                .iter()
                .take(12)
                .copied()
                .collect::<Vec<_>>()
                .join(", "),
            if still.len() > 12 { ", …" } else { "" }
        )
    };
    push(
        "anim.coverage",
        "info",
        None,
        None,
        format!(
            "{} keys over {} s ({} per second); {} of {} joints never move{listed} (measured from the move file and its bake)",
            measured.keys,
            to_fixed(measured.length, 2),
            to_fixed(measured.keys_per_second, 1),
            still.len(),
            posable.len()
        ),
    );

    // Length against the reference table (info).
    if let Some(want) = reference_length(name)
        && kind != "loop"
    {
        let frames = length * 30.0 / fps;
        if frames > want * 2.0 || frames < want * 0.5 {
            let base = name
                .trim_end_matches(|c: char| c == '_' || c == '-' || c == '.' || c.is_ascii_digit());
            push(
                "anim.length",
                "info",
                None,
                None,
                format!(
                    "{} s; the reference's {base} is about {} s",
                    to_fixed(frames / 30.0, 2),
                    to_fixed(want / 30.0, 2)
                ),
            );
        }
    }
    out
}

/// Body findings the builder makes without posing: bendy pieces without a mesh, no pieces.
#[must_use]
pub fn lint_body(body: &Value) -> Vec<AnimIssue> {
    let mut out: Vec<AnimIssue> = super::mesh::unmeshed(body)
        .into_iter()
        .map(|name| AnimIssue {
            code: "fit.unmeshed".into(),
            severity: "warning".into(),
            r#move: None,
            frame: None,
            message: format!(
                "bendy piece without mesh: {name} would ship stiff (bake remeshes it, or run Scene's remesh)"
            ),
            target: Some(name),
        })
        .collect();
    if body
        .get("pieces")
        .and_then(Value::as_array)
        .is_none_or(Vec::is_empty)
    {
        out.push(AnimIssue {
            code: "fit.no-piece".into(),
            severity: "info".into(),
            r#move: None,
            frame: None,
            target: None,
            message: "the body has no pieces yet: add parts and fit them".into(),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn built() -> BodyFacts {
        BodyFacts {
            height: 100.0,
            joints: ["root", "hip", "chest", "head"].map(String::from).to_vec(),
            pieces: vec!["body".into(), "face".into()],
            handles: vec![HandleFacts {
                name: "hip".into(),
                chain: false,
            }],
            ..BodyFacts::default()
        }
    }

    fn facts(name: &str) -> MoveFacts {
        MoveFacts {
            name: name.into(),
            frames: 30,
            ..MoveFacts::default()
        }
    }

    #[test]
    fn finds_a_pop_and_a_seam_from_the_handle_path() {
        let mut f = facts("idle");
        f.frames = 9;
        let arc: Vec<Pt> = (0..10)
            .map(|i| [0.0, f64::from(i) + if i >= 4 { 40.0 } else { 0.0 }])
            .collect();
        f.arcs.insert("hip".into(), arc);
        f.poses = vec![
            PoseFacts {
                at: 0.0,
                ..PoseFacts::default()
            },
            PoseFacts {
                at: 9.0,
                ..PoseFacts::default()
            },
        ];
        let m = json!({ "kind": "loop", "length": 9, "poses": [{ "at": 0 }, { "at": 9 }] });
        let codes: Vec<String> = lint_move(&m, &f, &built(), &[])
            .into_iter()
            .map(|i| i.code)
            .collect();
        assert!(codes.contains(&"anim.pop".to_owned()), "{codes:?}");
        assert!(codes.contains(&"anim.loop-seam".to_owned()), "{codes:?}");
    }

    #[test]
    fn rounds_like_javascript() {
        assert_eq!(to_fixed(0.125, 2), "0.13");
        assert_eq!(to_fixed(2.675, 2), "2.67");
        assert_eq!(to_fixed(1.0, 2), "1.00");
        assert_eq!(js_num(3.0), "3");
        assert_eq!(js_num(2.5), "2.5");
        assert_eq!(reference_length("skill_2"), Some(40.0));
        assert_eq!(reference_length("jump"), None);
    }
}
