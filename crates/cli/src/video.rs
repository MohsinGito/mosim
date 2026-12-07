//! `mosim video`: agents make and change Studio's video edits the way the user does in the video
//! editor. Every change is one step the user can undo and shows in their editor at once. `look`
//! has Mosim's window draw stills of the edit, and `export` makes the MP4 (both need the window
//! open); the files land in the project.

use std::fmt::Write as _;
use std::io::Read as _;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use clap::Subcommand;
use mosim_engine::studio::destinations;
use mosim_engine::studio::edit::{ClipSource, EditClip, EditDoc, EditTrackKind};
use serde_json::{Value, json};

use crate::agent::{ProjectArgs, open_project, print_json};
use crate::daemon_client;

/// How long an export may take before the command gives up waiting (it keeps going).
const WAIT: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Subcommand)]
pub enum VideoCommand {
    /// The video edits (id, name, length) and the places a video can be exported for.
    List,
    /// Starts a video edit, optionally made for a video format (`video-ad`, `trailer`… sets its
    /// size) and holding Studio files one after another. Prints its id.
    New {
        /// Studio files (videos, pictures, sounds), in order.
        files: Vec<String>,
        #[arg(long)]
        name: Option<String>,
        /// A video format id (`mosim studio formats`).
        #[arg(long)]
        format: Option<String>,
        /// Its picture size, `WxH` (`1080x1920`); default from the format or first video.
        #[arg(long)]
        size: Option<String>,
    },
    /// The edit as a list: each track's clips with their times (seconds), what they show, their
    /// effects, keys and transitions, and where the picture is black.
    Show { edit: String },
    /// Adds a Studio file (video, picture, sound) or words to the edit. Times are seconds.
    Add {
        edit: String,
        /// A Studio file (`.mosim/studio/…`). Leave out with `--text`.
        file: Option<String>,
        /// Words to show (a text clip) instead of a file.
        #[arg(long)]
        text: Option<String>,
        /// A text look: title, subtitle, caption, name, punch (default title).
        #[arg(long)]
        style: Option<String>,
        /// Where it starts on the timeline (default: where its track ends).
        #[arg(long)]
        at: Option<f64>,
        /// The part of the file to use: from this second of it…
        #[arg(long)]
        from: Option<f64>,
        /// …to this second of it (default its end).
        #[arg(long)]
        to: Option<f64>,
        /// How long it lasts (pictures, words; or cuts a file's part short).
        #[arg(long = "for")]
        length: Option<f64>,
        /// The track (`v1`, `t1`, `a1`…); default the first of its kind. `new` adds one on top.
        #[arg(long)]
        track: Option<String>,
    },
    /// Applies raw edit ops (a JSON array, `-` for stdin) as one undo step. Times in ops are
    /// microseconds.
    Ops { edit: String, ops: String },
    /// Steps back (or forward with `--redo`).
    Undo {
        edit: String,
        #[arg(long)]
        redo: bool,
    },
    /// Has Mosim's window draw the edit as it looks at these seconds (`--at 0.5,3,7.2`), or at
    /// `--count` moments spread over it (default 6). Prints the picture files to look at.
    Look {
        edit: String,
        /// Seconds on the timeline, comma-separated.
        #[arg(long, value_delimiter = ',')]
        at: Vec<f64>,
        #[arg(long)]
        count: Option<u32>,
    },
    /// A sound or video file's sound: length, loudness, tempo, beats and hits (seconds), so cuts
    /// can land on the music.
    Sound { file: String },
    /// Exports a video edit as an MP4 (its own size; or one per place with `--to`) and waits for
    /// the files. Mosim's window renders it, so it must be open.
    Export {
        /// The edit's id (`edits/<id>` from an `@work:` works too).
        edit: String,
        /// Places, comma-separated (`tiktok,youtube`); default its own size (`master`).
        #[arg(long)]
        to: Option<String>,
    },
}

/// The edit id from `<id>`, `edits/<id>` or `.mosim/studio/edits/<id>/`.
fn edit_id(s: &str) -> &str {
    let s = s.trim().trim_end_matches('/');
    let s = s.strip_prefix(".mosim/studio/").unwrap_or(s);
    s.strip_prefix("edits/").unwrap_or(s)
}

/// Seconds → µs.
#[allow(clippy::cast_possible_truncation)]
fn us(s: f64) -> i64 {
    (s * 1e6).round() as i64
}

/// µs → seconds, as shown (`3.25`).
#[allow(clippy::cast_precision_loss)]
fn secs(us: i64) -> String {
    format!("{:.2}", us as f64 / 1e6)
}

/// The text looks the editor's shelf has (size and place as shares of the height; down is +).
const STYLES: [(&str, f64, bool, &str, f64); 5] = [
    ("title", 0.12, true, "#ffffff", 0.0),
    ("subtitle", 0.06, false, "#ffffff", 0.12),
    ("caption", 0.045, false, "#ffffff", 0.38),
    ("name", 0.05, true, "#ffd166", 0.3),
    ("punch", 0.16, true, "#ff5c7a", -0.05),
];
/// How long words last when added.
const TEXT_US: i64 = 3_000_000;

#[allow(clippy::too_many_lines)]
pub fn cmd_video(args: &ProjectArgs, command: VideoCommand) -> Result<bool> {
    let root = open_project(args)?;
    let project = daemon_client::open_project(root.root())?;
    let p = project.as_str();
    match command {
        VideoCommand::List => list(args, p)?,
        VideoCommand::New {
            files,
            name,
            format,
            size,
        } => {
            let name = name.unwrap_or_else(|| "Video".to_owned());
            let mut st = daemon_client::call(
                "studio.editCreate",
                &json!({ "project": p, "name": name, "media": files, "format": format, "keep": true }),
            )?;
            if let Some(size) = size {
                let (w, h) = size
                    .split_once(['x', 'X', '×'])
                    .and_then(|(w, h)| {
                        Some((w.trim().parse::<u32>().ok()?, h.trim().parse::<u32>().ok()?))
                    })
                    .context("--size: WxH, like 1080x1920")?;
                let mut settings = st["doc"]["settings"].clone();
                settings["width"] = json!((w / 2) * 2);
                settings["height"] = json!((h / 2) * 2);
                let id = st["id"].as_str().unwrap_or_default().to_owned();
                st = apply(p, &id, &json!([{ "op": "settings", "settings": settings }]))?;
            }
            done(args, &st)?;
            if !args.json {
                println!(
                    "its folder: .mosim/studio/edits/{}/ (keep what you make for it there)",
                    st["id"].as_str().unwrap_or("?")
                );
            }
        }
        VideoCommand::Show { edit } => {
            let st = open(p, edit_id(&edit))?;
            if args.json {
                print_json(&st)?;
            } else {
                let doc: EditDoc = serde_json::from_value(st["doc"].clone())?;
                print!("{}", describe(edit_id(&edit), &doc));
            }
        }
        VideoCommand::Add {
            edit,
            file,
            text,
            style,
            at,
            from,
            to,
            length,
            track,
        } => {
            let id = edit_id(&edit).to_owned();
            let st = open(p, &id)?;
            let doc: EditDoc = serde_json::from_value(st["doc"].clone())?;
            let ops = add_ops(
                p,
                &doc,
                &Add {
                    file,
                    text,
                    style,
                    at,
                    from,
                    to,
                    length,
                    track,
                },
            )?;
            let st = apply(p, &id, &Value::Array(ops.ops))?;
            if args.json {
                print_json(&st)?;
            } else {
                println!("added {} on {}", ops.clip, ops.track);
            }
        }
        VideoCommand::Ops { edit, ops } => {
            let text = if ops == "-" {
                let mut s = String::new();
                std::io::stdin().read_to_string(&mut s)?;
                s
            } else {
                ops
            };
            let v: Value = serde_json::from_str(&text).context("ops: a JSON array")?;
            if !v.is_array() {
                bail!("ops: a JSON array");
            }
            done(args, &apply(p, edit_id(&edit), &v)?)?;
        }
        VideoCommand::Undo { edit, redo } => {
            let st = daemon_client::call(
                "studio.editUndo",
                &json!({ "project": p, "id": edit_id(&edit), "redo": redo }),
            )?;
            done(args, &st)?;
        }
        VideoCommand::Look { edit, at, count } => {
            let r = daemon_client::call(
                "studio.stills",
                &json!({
                    "project": p,
                    "id": edit_id(&edit),
                    "at": if at.is_empty() { None } else { Some(at) },
                    "count": count,
                }),
            )?;
            if args.json {
                print_json(&r)?;
            } else {
                for s in r["stills"].as_array().into_iter().flatten() {
                    println!("{}s  {}", s["at"], s["file"].as_str().unwrap_or("?"));
                }
            }
        }
        VideoCommand::Sound { file } => {
            let a = daemon_client::call(
                "studio.mediaAnalysis",
                &json!({ "project": p, "path": file }),
            )?;
            if args.json {
                print_json(&a)?;
            } else {
                print!("{}", describe_sound(&a));
            }
        }
        VideoCommand::Export { edit, to } => return export(args, p, &edit, to.as_deref()),
    }
    Ok(true)
}

fn open(project: &str, id: &str) -> Result<Value> {
    daemon_client::call("studio.edit", &json!({ "project": project, "id": id }))
}

fn apply(project: &str, id: &str, ops: &Value) -> Result<Value> {
    daemon_client::call(
        "studio.editApply",
        &json!({ "project": project, "id": id, "ops": ops }),
    )
}

/// After a change: the edit's id and length (or all of it with `--json`).
fn done(args: &ProjectArgs, st: &Value) -> Result<()> {
    if args.json {
        return print_json(st);
    }
    let doc: EditDoc = serde_json::from_value(st["doc"].clone())?;
    println!(
        "{}  {}s  {}×{}",
        st["id"].as_str().unwrap_or("?"),
        secs(doc.duration()),
        doc.settings.width,
        doc.settings.height
    );
    Ok(())
}

fn list(args: &ProjectArgs, p: &str) -> Result<()> {
    let edits = daemon_client::call("studio.edits", &json!({ "project": p }))?;
    if args.json {
        return print_json(&json!({ "edits": edits, "places": destinations::all() }));
    }
    for e in edits.as_array().into_iter().flatten() {
        let secs = e["duration"].as_i64().unwrap_or(0) / 1_000_000;
        println!(
            "{}  \"{}\"  {}:{:02}  {}×{}",
            e["id"].as_str().unwrap_or("?"),
            e["name"].as_str().unwrap_or(""),
            secs / 60,
            secs % 60,
            e["width"],
            e["height"],
        );
    }
    let places: Vec<String> = destinations::all()
        .into_iter()
        .map(|d| format!("{} ({})", d.id, d.name))
        .collect();
    println!("places: {}", places.join(", "));
    Ok(())
}

struct Add {
    file: Option<String>,
    text: Option<String>,
    style: Option<String>,
    at: Option<f64>,
    from: Option<f64>,
    to: Option<f64>,
    length: Option<f64>,
    track: Option<String>,
}

struct AddOps {
    ops: Vec<Value>,
    clip: String,
    track: String,
}

/// The ops that add a file or words: the clip (and its track when `--track new` or none fits).
#[allow(clippy::too_many_lines)]
fn add_ops(project: &str, doc: &EditDoc, a: &Add) -> Result<AddOps> {
    let (source, kind, length) = match (&a.file, &a.text) {
        (Some(_), Some(_)) => bail!("add a file or --text, not both"),
        (None, None) => bail!("add what? a Studio file, or --text \"…\""),
        (None, Some(text)) => {
            let name = a.style.as_deref().unwrap_or("title");
            let (_, size, bold, color, _) = STYLES
                .iter()
                .find(|s| s.0 == name)
                .context("--style: title, subtitle, caption, name or punch")?;
            #[allow(clippy::cast_possible_truncation)]
            let px = (size * f64::from(doc.settings.height)).round().max(1.0);
            let source = json!({
                "kind": "text", "text": text, "font": "Inter Variable", "size": px,
                "color": color, "align": "center", "bold": bold,
            });
            (source, EditTrackKind::Text, None)
        }
        (Some(file), None) => {
            let s = daemon_client::call(
                "studio.editSource",
                &json!({ "project": project, "path": file }),
            )?;
            let kind = if s["audio"] == true {
                EditTrackKind::Audio
            } else {
                EditTrackKind::Video
            };
            let timed = s["source"]["duration"].as_i64();
            (s["source"].clone(), kind, timed.or(s["length"].as_i64()))
        }
    };
    // The part of the source it shows.
    let timed = source["duration"].as_i64();
    let in_ = a.from.map_or(0, us).max(0);
    let mut out = match (a.to, timed) {
        (Some(to), _) => us(to),
        (None, Some(d)) => d,
        (None, None) => length.unwrap_or(TEXT_US),
    };
    if let Some(l) = a.length {
        out = if timed.is_some() {
            out.min(in_ + us(l))
        } else {
            in_ + us(l)
        };
    }
    if let Some(d) = timed {
        if in_ >= d {
            bail!("--from {}: the file is only {}s long", secs(in_), secs(d));
        }
        out = out.min(d);
    }
    if out <= in_ {
        bail!("nothing left to show: check --from, --to and --for");
    }
    // Its track.
    let mut ops = Vec::new();
    let track = match a.track.as_deref() {
        Some("new") | None if a.track.is_some() || !doc.tracks.iter().any(|t| t.kind == kind) => {
            let prefix = match kind {
                EditTrackKind::Video => "v",
                EditTrackKind::Text => "t",
                EditTrackKind::Audio => "a",
            };
            let id = free_id(prefix, |id| doc.tracks.iter().any(|t| t.id == id));
            ops.push(json!({ "op": "addTrack", "track": { "id": id, "kind": kind, "clips": [] } }));
            id
        }
        Some(id) => {
            let t = doc
                .tracks
                .iter()
                .find(|t| t.id == id)
                .with_context(|| format!("no track {id}: `mosim video show` lists them"))?;
            if t.kind != kind {
                bail!("track {id} holds {:?} clips, not {kind:?}", t.kind);
            }
            id.to_owned()
        }
        None => doc
            .tracks
            .iter()
            .find(|t| t.kind == kind)
            .map(|t| t.id.clone())
            .unwrap_or_default(),
    };
    let end = doc
        .tracks
        .iter()
        .find(|t| t.id == track)
        .and_then(|t| t.clips.iter().map(EditClip::end).max())
        .unwrap_or(0);
    let start = a.at.map_or(end, us).max(0);
    let clip = free_id("c", |id| {
        doc.tracks.iter().flat_map(|t| &t.clips).any(|c| c.id == id)
    });
    let mut c = json!({ "id": clip, "source": source, "start": start, "in": in_, "out": out });
    if kind == EditTrackKind::Text {
        let name = a.style.as_deref().unwrap_or("title");
        let y = STYLES.iter().find(|s| s.0 == name).map_or(0.0, |s| s.4);
        c["transform"] = json!({ "y": (y * f64::from(doc.settings.height)).round() });
    }
    ops.push(json!({ "op": "insert", "track": track, "clip": c }));
    Ok(AddOps { ops, clip, track })
}

/// `<prefix>1`, `<prefix>2`… the first one not taken.
fn free_id(prefix: &str, taken: impl Fn(&str) -> bool) -> String {
    (1..=u32::MAX)
        .map(|n| format!("{prefix}{n}"))
        .find(|id| !taken(id))
        .unwrap_or_default()
}

/// The edit as text an agent can check its work against.
fn describe(id: &str, doc: &EditDoc) -> String {
    let mut o = String::new();
    let s = &doc.settings;
    let _ = writeln!(
        o,
        "{id}  \"{}\"  {}s  {}×{} {}fps{}",
        doc.name,
        secs(doc.duration()),
        s.width,
        s.height,
        s.fps,
        doc.format
            .as_deref()
            .map(|f| format!("  for {f}"))
            .unwrap_or_default()
    );
    // Tracks top first, as the editor shows them.
    for t in doc.tracks.iter().rev() {
        let kind = match t.kind {
            EditTrackKind::Video => "video",
            EditTrackKind::Text => "text",
            EditTrackKind::Audio => "sound",
        };
        let flags = [(t.muted, " muted"), (t.hidden, " hidden")]
            .iter()
            .filter(|f| f.0)
            .map(|f| f.1)
            .collect::<String>();
        let _ = writeln!(o, "{} ({kind}{flags}):", t.id);
        if t.clips.is_empty() {
            let _ = writeln!(o, "  (empty)");
        }
        for c in &t.clips {
            let _ = writeln!(o, "  {}", clip_line(c));
        }
    }
    for m in &doc.markers {
        let _ = writeln!(o, "marker {}s \"{}\"", secs(m.t), m.label);
    }
    for (a, b) in black(doc) {
        let _ = writeln!(o, "black {}s–{}s (no picture under it)", secs(a), secs(b));
    }
    o
}

fn clip_line(c: &EditClip) -> String {
    let mut o = format!("{}  {}–{}s  ", c.id, secs(c.start), secs(c.end()));
    match &c.source {
        ClipSource::Media { path, duration } => {
            let _ = write!(o, "{path}");
            if let Some(d) = duration {
                let _ = write!(o, " [{}–{}s of {}s]", secs(c.in_), secs(c.out), secs(*d));
            }
        }
        ClipSource::Text {
            text,
            size,
            color,
            bold,
            ..
        } => {
            let _ = write!(
                o,
                "\"{text}\" {size}px {color}{}",
                if *bold { " bold" } else { "" }
            );
        }
        ClipSource::Color { color } => {
            let _ = write!(o, "colour {color}");
        }
        ClipSource::Adjust {} => o.push_str("adjustment"),
        ClipSource::Compound { tracks, .. } => {
            let n: usize = tracks.iter().map(|t| t.clips.len()).sum();
            let _ = write!(o, "group of {n} clips");
        }
    }
    let mut more = Vec::new();
    if (c.speed - 1.0).abs() > f64::EPSILON {
        more.push(format!("speed {}", c.speed));
    }
    if c.reverse {
        more.push("reversed".to_owned());
    }
    let t = &c.transform;
    if t.x != 0.0 || t.y != 0.0 {
        more.push(format!("at {},{}", t.x, t.y));
    }
    if (t.scale - 1.0).abs() > f64::EPSILON {
        more.push(format!("scale {}", t.scale));
    }
    if (t.opacity - 1.0).abs() > f64::EPSILON {
        more.push(format!("opacity {}", t.opacity));
    }
    if (c.volume - 1.0).abs() > f64::EPSILON {
        more.push(format!("volume {}", c.volume));
    }
    if c.fade_in > 0 {
        more.push(format!("fade in {}s", secs(c.fade_in)));
    }
    if c.fade_out > 0 {
        more.push(format!("fade out {}s", secs(c.fade_out)));
    }
    if let Some(tr) = &c.transition {
        more.push(format!("{} in {}s", tr.kind, secs(tr.duration)));
    }
    if c.duck > 0.0 {
        more.push(format!("ducks {}", c.duck));
    }
    let fx: Vec<&str> = c
        .effects
        .iter()
        .filter(|e| e.on)
        .map(|e| e.kind.as_str())
        .collect();
    if !fx.is_empty() {
        more.push(format!("effects {}", fx.join(",")));
    }
    for (prop, keys) in &c.keyframes {
        more.push(format!("{} keys on {prop}", keys.len()));
    }
    if !more.is_empty() {
        let _ = write!(o, "  ({})", more.join(", "));
    }
    o
}

/// Stretches of the timeline with no visible video clip (they export black).
fn black(doc: &EditDoc) -> Vec<(i64, i64)> {
    let mut spans: Vec<(i64, i64)> = doc
        .tracks
        .iter()
        .filter(|t| t.kind == EditTrackKind::Video && !t.hidden)
        .flat_map(|t| t.clips.iter())
        .filter(|c| !matches!(c.source, ClipSource::Adjust {}))
        .map(|c| (c.start, c.end()))
        .collect();
    spans.sort_unstable();
    let mut out = Vec::new();
    let mut at = 0;
    for (a, b) in spans {
        if a > at {
            out.push((at, a));
        }
        at = at.max(b);
    }
    let end = doc.duration();
    if at < end {
        out.push((at, end));
    }
    out
}

/// A sound analysis as text: times in seconds.
fn describe_sound(a: &Value) -> String {
    let mut o = String::new();
    if a["sound"] == false {
        return "no sound this build can read\n".to_owned();
    }
    let list = |v: &Value| -> String {
        v.as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_i64)
            .map(secs)
            .collect::<Vec<_>>()
            .join(" ")
    };
    let _ = writeln!(o, "length {}s", secs(a["duration"].as_i64().unwrap_or(0)));
    if let Some(l) = a["loudness"].as_f64() {
        let _ = writeln!(o, "loudness {l:.1} LUFS");
    }
    let bpm = a["bpm"].as_f64().unwrap_or(0.0);
    if bpm > 0.0 {
        let _ = writeln!(o, "tempo {bpm:.0} bpm");
        let _ = writeln!(o, "beats {}", list(&a["beats"]));
    } else {
        let _ = writeln!(o, "tempo: no steady beat");
    }
    let _ = writeln!(o, "hits {}", list(&a["hits"]));
    o
}

fn export(args: &ProjectArgs, id: &str, edit: &str, to: Option<&str>) -> Result<bool> {
    let places: Vec<String> = to
        .unwrap_or("master")
        .split(',')
        .map(|p| p.trim().to_owned())
        .filter(|p| !p.is_empty())
        .collect();
    let outputs: Vec<Value> = places.iter().map(|p| json!({ "destination": p })).collect();
    let started = daemon_client::call(
        "studio.exportStart",
        &json!({ "project": id, "id": edit_id(edit), "outputs": outputs, "agent": true }),
    )?;
    let ids: Vec<String> = started
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|j| j["id"].as_str().map(str::to_owned))
        .collect();
    let jobs = wait(id, &ids)?;
    if args.json {
        print_json(&jobs)?;
    }
    let mut ok = true;
    for j in &jobs {
        let name = j["output"]["name"].as_str().unwrap_or("?");
        match j["state"].as_str() {
            Some("done") => {
                if !args.json {
                    println!("wrote {} ({name})", j["path"].as_str().unwrap_or("?"));
                    for c in j["checks"].as_array().into_iter().flatten() {
                        if c["ok"] == false {
                            println!("  check: {}", c["label"].as_str().unwrap_or("?"));
                        }
                    }
                }
            }
            state => {
                ok = false;
                if !args.json {
                    println!(
                        "{name}: {}",
                        j["error"].as_str().unwrap_or(state.unwrap_or("stopped"))
                    );
                }
            }
        }
    }
    Ok(ok)
}

/// Waits until every job has ended; answers them as they ended.
fn wait(project: &str, ids: &[String]) -> Result<Vec<Value>> {
    let start = Instant::now();
    loop {
        let all = daemon_client::call("studio.exports", &json!({ "project": project }))?;
        let jobs: Vec<Value> = all
            .as_array()
            .into_iter()
            .flatten()
            .filter(|j| j["id"].as_str().is_some_and(|i| ids.iter().any(|x| x == i)))
            .cloned()
            .collect();
        let running = |j: &Value| {
            matches!(
                j["state"].as_str(),
                Some("waiting" | "rendering" | "saving")
            )
        };
        if jobs.len() == ids.len() && !jobs.iter().any(running) {
            return Ok(jobs);
        }
        if start.elapsed() > WAIT {
            bail!("still exporting after 30 minutes; it keeps going in Mosim");
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

#[cfg(test)]
mod tests {
    use mosim_engine::studio::edit::{EditDoc, EditOp, apply_all};
    use serde_json::json;

    use super::{Add, add_ops, black, describe, edit_id};

    fn doc() -> EditDoc {
        let d: EditDoc = serde_json::from_value(json!({
            "version": 1, "name": "Ad",
            "settings": { "width": 1080, "height": 1920, "fps": 30.0, "sampleRate": 48000 },
            "tracks": [
                { "id": "v1", "kind": "video", "clips": [
                    { "id": "c1", "source": { "kind": "media", "path": ".mosim/studio/a.mp4", "duration": 10_000_000 },
                      "start": 0, "in": 1_000_000, "out": 3_000_000 },
                    { "id": "c2", "source": { "kind": "media", "path": ".mosim/studio/b.png", "duration": null },
                      "start": 3_000_000, "in": 0, "out": 2_000_000,
                      "transition": { "kind": "dissolve", "duration": 500_000 } }
                ] },
                { "id": "t1", "kind": "text", "clips": [
                    { "id": "c3", "source": { "kind": "text", "text": "Go!", "font": "Inter Variable",
                      "size": 230.0, "color": "#ffffff", "align": "center", "bold": true },
                      "start": 0, "in": 0, "out": 6_000_000 }
                ] },
                { "id": "a1", "kind": "audio", "clips": [] }
            ],
            "markers": []
        }))
        .unwrap();
        d
    }

    #[test]
    fn takes_an_edit_by_id_or_path() {
        assert_eq!(edit_id("boss"), "boss");
        assert_eq!(edit_id("edits/boss"), "boss");
        assert_eq!(edit_id(".mosim/studio/edits/boss/"), "boss");
    }

    #[test]
    fn shows_the_edit_in_seconds_and_finds_black() {
        let text = describe("ad", &doc());
        assert!(text.contains("ad  \"Ad\"  6.00s  1080×1920"), "{text}");
        assert!(
            text.contains("c1  0.00–2.00s  .mosim/studio/a.mp4 [1.00–3.00s of 10.00s]"),
            "{text}"
        );
        assert!(text.contains("dissolve in 0.50s"), "{text}");
        assert!(text.contains("\"Go!\" 230px #ffffff bold"), "{text}");
        assert!(
            text.contains("black 2.00s–3.00s") && text.contains("black 5.00s–6.00s"),
            "{text}"
        );
        assert_eq!(black(&doc()).len(), 2);
    }

    #[test]
    fn adds_words_after_the_last_ones() {
        let a = Add {
            file: None,
            text: Some("Win".into()),
            style: Some("caption".into()),
            at: None,
            from: None,
            to: None,
            length: Some(1.5),
            track: None,
        };
        let r = add_ops("p", &doc(), &a).unwrap();
        let ops: Vec<EditOp> =
            serde_json::from_value(serde_json::Value::Array(r.ops.clone())).unwrap();
        apply_all(&doc(), &ops).unwrap();
        assert_eq!(r.clip, "c4");
        assert_eq!(r.track, "t1");
        let c = &r.ops[0]["clip"];
        assert_eq!(c["start"], 6_000_000);
        assert_eq!(c["out"], 1_500_000);
        assert_eq!(c["source"]["size"], (0.045f64 * 1920.0).round());
        assert_eq!(c["transform"]["y"], (0.38f64 * 1920.0).round());
    }

    #[test]
    fn a_new_track_goes_on_top() {
        let a = Add {
            file: None,
            text: Some("Hi".into()),
            style: None,
            at: Some(1.0),
            from: None,
            to: None,
            length: None,
            track: Some("new".into()),
        };
        let r = add_ops("p", &doc(), &a).unwrap();
        // The editor's own rules take the ops.
        let ops: Vec<EditOp> =
            serde_json::from_value(serde_json::Value::Array(r.ops.clone())).unwrap();
        let after = apply_all(&doc(), &ops).unwrap();
        assert_eq!(after.tracks.last().unwrap().clips[0].id, "c4");
        assert_eq!(r.ops[0]["op"], "addTrack");
        assert_eq!(r.track, "t2");
        assert_eq!(r.ops[1]["clip"]["start"], 1_000_000);
    }
}
