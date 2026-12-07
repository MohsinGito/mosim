//! What was read from the running game while the frames were shot, as plain lines: what played and
//! when, how far the camera moved and for how long, any freeze. Only what was measured is said.

use serde_json::Value;

use super::capture::Shot;

/// The lines for one run: `played` is what the game reported (`{ t, kind, id, label? }`, ms),
/// `frames` carry the camera and time scale at each frame. `unit` is how camera moves are counted.
#[must_use]
pub fn lines(played: &[Value], frames: &[Shot], unit: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut unmeasured = Vec::new();
    if played.is_empty() {
        unmeasured.push(
            "what played (the game reported nothing; effects in its own code aren't reported)",
        );
    } else {
        let list: Vec<String> = played.iter().take(30).map(played_item).collect();
        out.push(format!("played: {}", list.join(" · ")));
    }
    let read: Vec<(f64, &Value)> = frames
        .iter()
        .filter_map(|f| f.numbers.as_ref().map(|n| (f.t / 1000.0, n)))
        .collect();
    if read.len() < 2 {
        unmeasured.push("camera and freeze (fewer than two frames read)");
    } else {
        out.extend(camera(&read, unit));
        out.push(freeze(&read));
    }
    if !unmeasured.is_empty() {
        out.push(format!("not measured: {}", unmeasured.join("; ")));
    }
    out
}

fn played_item(p: &Value) -> String {
    let s = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or_default();
    let t = p.get("t").and_then(Value::as_f64).unwrap_or(0.0) / 1000.0;
    let what = match (s("kind"), s("label")) {
        ("layer", "") | ("effect", _) => s("id").to_owned(),
        ("layer", label) => format!("{} \"{label}\"", s("id")),
        (kind, _) => format!("{kind} {}", s("id")),
    };
    format!("{what} {t:.2}")
}

/// A camera along the frames: (time s, distance from the first frame, zoom change).
type Track = Vec<(f64, f64, f64)>;

/// Where each camera looks at one frame: name → (x, y, zoom).
fn cameras(n: &Value) -> Vec<(String, f64, f64, f64)> {
    n.get("cameras")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|c| {
                    let f = |k: &str| c.get(k).and_then(Value::as_f64).unwrap_or(0.0);
                    let name = c.get("name").and_then(Value::as_str).unwrap_or("camera");
                    (name.to_owned(), f("x"), f("y"), f("zoom"))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The camera that moved most: how far, when it started, when it was back.
fn camera(read: &[(f64, &Value)], unit: &str) -> Vec<String> {
    let first = cameras(read[0].1);
    if first.is_empty() {
        return vec!["camera: none drawing".to_owned()];
    }
    let mut out = Vec::new();
    let mut best: Option<(String, Track)> = None;
    let mut best_move = 0.0;
    for (name, x0, y0, z0) in &first {
        // Distance and zoom change from the first frame, at each frame.
        let path: Track = read
            .iter()
            .map(|(t, n)| {
                let c = cameras(n).into_iter().find(|c| &c.0 == name);
                c.map_or((*t, 0.0, 0.0), |(_, x, y, z)| {
                    (*t, ((x - x0).powi(2) + (y - y0).powi(2)).sqrt(), z - z0)
                })
            })
            .collect();
        let m = path.iter().map(|p| p.1).fold(0.0, f64::max)
            + path.iter().map(|p| p.2.abs() * 100.0).fold(0.0, f64::max);
        if best.is_none() || m > best_move {
            best_move = m;
            best = Some((name.clone(), path));
        }
    }
    let Some((name, path)) = best else {
        return out;
    };
    let label = if first.len() > 1 {
        format!("camera ({name})")
    } else {
        "camera".to_owned()
    };
    out.push(change(
        &label,
        &path,
        |p| p.1,
        0.5,
        |v| format!("moved {v:.0} {unit}"),
    ));
    if path.iter().any(|p| p.2.abs() > 0.005) {
        let z0 = cameras(read[0].1)
            .into_iter()
            .find(|c| c.0 == name)
            .map_or(1.0, |c| c.3);
        out.push(change(
            &format!("{label} zoom"),
            &path,
            |p| p.2.abs(),
            0.005,
            |_| {
                let peak = path
                    .iter()
                    .map(|p| p.2)
                    .fold(0.0_f64, |a, b| if b.abs() > a.abs() { b } else { a });
                format!("{z0:.2} → {:.2}", z0 + peak)
            },
        ));
    }
    out
}

/// "moved 5 px at 0.00 s, back by 0.09 s" for a value along the frames.
fn change(
    label: &str,
    path: &[(f64, f64, f64)],
    value: impl Fn(&(f64, f64, f64)) -> f64,
    still: f64,
    what: impl Fn(f64) -> String,
) -> String {
    let Some(start) = path.iter().position(|p| value(p) >= still) else {
        return format!("{label}: didn't move");
    };
    let (peak_i, peak) = path
        .iter()
        .enumerate()
        .map(|(i, p)| (i, value(p)))
        .fold((0, 0.0), |a, b| if b.1 > a.1 { b } else { a });
    let back = path[peak_i..].iter().find(|p| value(p) < still);
    let end = match back {
        Some(p) => format!("back by {:.2} s", p.0),
        None => format!("not back by {:.2} s", path.last().map_or(0.0, |p| p.0)),
    };
    format!("{label}: {} at {:.2} s, {end}", what(peak), path[start].0)
}

/// Frames where game time stood (near) still or ran slow.
fn freeze(read: &[(f64, &Value)]) -> String {
    let scale = |n: &Value| n.get("timeScale").and_then(Value::as_f64).unwrap_or(1.0);
    let frozen: Vec<f64> = read
        .iter()
        .filter(|(_, n)| scale(n) < 0.05)
        .map(|(t, _)| *t)
        .collect();
    let slow: Vec<(f64, f64)> = read
        .iter()
        .map(|(t, n)| (*t, scale(n)))
        .filter(|(_, s)| (0.05..0.95).contains(s))
        .collect();
    match (frozen.first(), frozen.last(), slow.first(), slow.last()) {
        (Some(a), Some(b), ..) => format!("freeze: {a:.2} to {b:.2} s"),
        (_, _, Some(a), Some(b)) => format!(
            "freeze: none · slow motion ×{:.2} from {:.2} to {:.2} s",
            slow.iter().map(|s| s.1).fold(1.0, f64::min),
            a.0,
            b.0
        ),
        _ => "freeze: none".to_owned(),
    }
}
