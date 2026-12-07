//! `show`: one door for every picture of the game. It takes the thing to show (`ui:shop`,
//! `scenario:fight.win`, `moment:fight.hit`, `move:hero/slash`, `board:v0-3/pic-1`,
//! `clip:<file>`) and, when wanted, times; it always gives back a picture (one frame, or a strip of
//! frames with their times), the single frames, and the numbers read from the running game. The
//! files land in `.mosim/local/show/<what>/`. Agents (`mosim show`) and Mosim's own screens
//! (`show.render`) get the same files. Devices are shown by the caller (their platform plugin lives
//! above the engine) and handed to [`single`].

pub mod capture;
mod numbers;
mod strip;

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::content::{ContentKind, ContentRef, RefKind};
use mosim_project::{Device, Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};
use capture::{Frames, Page, Shot};

/// How many frames a moment or a time range gets by default.
pub const DEFAULT_FRAMES: usize = 12;
/// Where a Scenario is shown when no time is given (s).
const SCENARIO_AT: f64 = 1.5;
/// How long a moment's own Scenario may take to play it (game time, ms).
const MOMENT_WAIT_MS: u64 = 10_000;

/// What to show and when.
#[allow(clippy::struct_excessive_bools)] // one per `mosim show` flag
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct ShowRequest {
    /// `ui:shop`, `actor:chest`, `scene:frost-1`, `scenario:fight.win`, `moment:fight.hit`,
    /// `move:hero/slash`, `board:v0-3/pic-1`, `clip:.mosim/reference/video/run.mp4`.
    pub what: String,
    /// A screen's sample state.
    #[ts(optional)]
    pub state: Option<String>,
    /// Device preset id (default: the project's first).
    #[ts(optional)]
    pub device: Option<String>,
    /// One frame at this time (s).
    #[ts(optional)]
    pub at: Option<f64>,
    /// A strip from this time (s).
    #[ts(optional)]
    pub from: Option<f64>,
    /// … to this time (s).
    #[ts(optional)]
    pub to: Option<f64>,
    /// How many frames in a strip; for a move, `A-B` is a range of its written frames.
    #[ts(optional)]
    pub frames: Option<String>,
    /// A reference clip to show above, at the same times: `clip:<file>@<seconds>`.
    #[ts(optional)]
    pub beside: Option<String>,
    /// Moves: about a dozen frames across the whole move.
    pub sheet: bool,
    /// Moves: black fill, to see the silhouette.
    pub silhouette: bool,
    /// Moves: joints, hulls, paths and hit shapes drawn on top.
    pub xray: bool,
    /// Moves: how each chain of joints turns over time, one chart per chain.
    pub graph: bool,
    /// Moves, with `graph`: another move charted below, `<character>/<move>`.
    #[ts(optional)]
    pub vs: Option<String>,
    /// Moves, with `graph` and `vs`: charts side by side, `ours=theirs,…` (chain numbers or joint names).
    #[ts(optional)]
    pub pair: Option<String>,
}

/// One frame of what was shown.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ShownFrame {
    /// The full-size PNG, relative to the game folder.
    pub file: String,
    /// Seconds from the start (or from the moment).
    pub t: f64,
}

/// What `show` made.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct Shown {
    pub what: String,
    /// The picture (the strip, or the one frame), relative to the game folder.
    pub picture: String,
    pub frames: Vec<ShownFrame>,
    /// The reference clip's frames, when one was shown beside.
    pub beside: Vec<ShownFrame>,
    #[ts(optional)]
    pub device: Option<String>,
    /// What was read from the game (`played: …`, `camera: …`, `not measured: …`).
    pub numbers: Vec<String>,
    /// What else the page said: its errors, the runtime's issues, a move's cell list.
    pub notes: Vec<String>,
}

/// Shows `req`. Blocking; a page of the game needs its dev server running.
pub fn render(project: &Project, req: &ShowRequest) -> Result<Shown> {
    let (kind, rest) = req.what.split_once(':').ok_or_else(|| {
        Error::Invalid(format!(
            "{}: say what kind it is, e.g. ui:shop or moment:fight.hit",
            req.what
        ))
    })?;
    let dir = out_dir(project, &req.what)?;
    let mut shown = match kind {
        "ui" | "actor" | "component" | "scene" => staged(project, req, &dir)?,
        "scenario" => game(project, req, &dir, rest, None)?,
        "moment" => {
            let (see, ms) = moment(project, rest)?;
            game(project, req, &dir, &see, Some((rest, ms)))?
        }
        "move" => moves(project, req, &dir, rest)?,
        "board" => board_item(project, &dir, rest)?,
        "clip" => clip_only(project, req, &dir, rest)?,
        "device" => {
            return Err(Error::Invalid(
                "devices are shown with `mosim show device:<id>`".to_owned(),
            ));
        }
        other => {
            return Err(Error::Invalid(format!(
                "can't show {other}: refs; try ui, actor, scene, scenario, moment, move, board or clip"
            )));
        }
    };
    shown.what.clone_from(&req.what);
    finish(project, req, &dir, &mut shown)?;
    Ok(shown)
}

/// Shows one picture made elsewhere (a device's screenshot) as `what`.
pub fn single(project: &Project, what: &str, file: &Path) -> Result<Shown> {
    let dir = out_dir(project, what)?;
    let out = dir.join("frame.png");
    std::fs::copy(file, &out).map_err(|e| mosim_project::Error::io(&out, e))?;
    let mut shown = Shown {
        what: what.to_owned(),
        frames: vec![ShownFrame {
            file: out.display().to_string(),
            t: 0.0,
        }],
        ..Shown::default()
    };
    finish(project, &ShowRequest::default(), &dir, &mut shown)?;
    Ok(shown)
}

/// The folder for `what`, emptied.
fn out_dir(project: &Project, what: &str) -> Result<PathBuf> {
    let name: String = what
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let name = name
        .trim_matches(['-', '.'])
        .chars()
        .take(80)
        .collect::<String>();
    let dir = project.local_dir().join("show").join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    Ok(dir)
}

/// The times asked for (s): one at `at`, or `frames` from `from` to `to` (`to` defaults to
/// `whole`, the length of the thing shown, when it has one).
fn times(req: &ShowRequest, whole: Option<f64>) -> Result<Option<Vec<f64>>> {
    if let Some(at) = req.at {
        return Ok(Some(vec![at.max(0.0)]));
    }
    let Some(to) = req.to.or(whole) else {
        if req.from.is_some() {
            return Err(Error::Invalid("--from needs --to".to_owned()));
        }
        return Ok(None);
    };
    let from = req.from.unwrap_or(0.0).max(0.0);
    if to <= from {
        return Err(Error::Invalid(format!(
            "--to ({to}) must be after --from ({from})"
        )));
    }
    let n = match req.frames.as_deref() {
        Some(f) => f
            .parse::<usize>()
            .map_err(|_| Error::Invalid(format!("--frames {f}: a number of frames")))?
            .clamp(1, 120),
        None => DEFAULT_FRAMES,
    };
    #[allow(clippy::cast_precision_loss)]
    let list = (0..n)
        .map(|i| {
            if n == 1 {
                from
            } else {
                from + (to - from) * i as f64 / (n - 1) as f64
            }
        })
        .collect();
    Ok(Some(list))
}

fn device_of(project: &Project, req: &ShowRequest) -> Result<Device> {
    capture::device(project, req.device.as_deref())
}

fn page_for(device: &Device) -> Page {
    Page {
        width: device.width,
        height: device.height,
        dpr: device.dpr,
        ..Page::default()
    }
}

/// A screen, actor, component or scene, staged on its own.
fn staged(project: &Project, req: &ShowRequest, dir: &Path) -> Result<Shown> {
    let mut what = req.what.clone();
    if let Some(s) = req.state.as_deref().filter(|_| !what.contains('@')) {
        what = format!("{what}@{s}");
    }
    let r: ContentRef = what.parse().map_err(Error::Invalid)?;
    let device = device_of(project, req)?;
    let base = capture::game_base(project)?;
    let mut page = page_for(&device);
    page.url = capture::game_url(&base, &stage_query(&r, &device)?);
    if let Some(times) = times(req, None)? {
        page.frames = Some(Frames {
            dir: dir.to_path_buf(),
            times: times.iter().map(|t| t * 1000.0).collect(),
            after: None,
            after_ms: 0,
        });
    } else {
        page.settle = true;
        page.wait_ms = 4000;
        page.shot = Some(dir.join("frame.png"));
    }
    shoot(project, page, Some(device.id))
}

/// The page that stages a content ref (`ui:shop@long`, `actor:chest`) on the dev server at
/// `base` and shoots it to `out` once it has settled.
pub fn stage_page(base: &str, r: &str, device: &Device, out: &Path) -> Result<Page> {
    let r: ContentRef = r.parse().map_err(Error::Invalid)?;
    Ok(Page {
        url: capture::game_url(base, &stage_query(&r, device)?),
        settle: true,
        wait_ms: 4000,
        shot: Some(out.to_path_buf()),
        ..page_for(device)
    })
}

/// The query that stages a content ref on the dev server.
pub fn stage_query(r: &ContentRef, device: &Device) -> Result<String> {
    let q = match r.kind {
        RefKind::Ui => {
            let mut q = format!("mosim=layout&id={}", encode(&r.id));
            if let Some(s) = &r.state {
                let _ = write!(q, "&state={}", encode(s));
            }
            q
        }
        RefKind::Actor | RefKind::Component => format!("mosim=actor&id={}", encode(&r.id)),
        RefKind::Scene => format!("mosim=scene&scene={}", encode(&r.id)),
        other => return Err(Error::Invalid(format!("{other} refs can't be staged"))),
    };
    let safe = if device.safe.iter().any(|v| *v > 0.0) {
        format!(
            "&safe={}",
            device
                .safe
                .iter()
                .map(|v| format!("{v}"))
                .collect::<Vec<_>>()
                .join(",")
        )
    } else {
        String::new()
    };
    Ok(format!("{q}&device={}{safe}", encode(&device.id)))
}

/// The game itself at Scenario `scenario` (seeded, as the play check plays it); with `moment`, the
/// times count from when the game reports that moment playing.
fn game(
    project: &Project,
    req: &ShowRequest,
    dir: &Path,
    scenario: &str,
    moment: Option<(&str, f64)>,
) -> Result<Shown> {
    let device = device_of(project, req)?;
    let base = capture::game_base(project)?;
    if !crate::runtime_pkg::state(project).wired {
        crate::runtime_pkg::ensure_link(project)?;
    }
    let mut page = page_for(&device);
    page.url = capture::game_url(
        &base,
        &format!("mosimCheck=1&device={}", encode(&device.id)),
    );
    page.ready = Some("globalThis.__mosimCheck?.ready() === true".to_owned());
    page.ready_ms = 30_000;
    let input = serde_json::json!({ "scenario": scenario, "ms": 600_000 });
    page.start = Some(format!("globalThis.__mosimCheck.start({input})"));
    let times = match moment {
        Some((_, ms)) => times(req, Some(ms / 1000.0))?,
        None => times(req, None)?,
    }
    .unwrap_or_else(|| vec![SCENARIO_AT]);
    page.frames = Some(Frames {
        dir: dir.to_path_buf(),
        times: times.iter().map(|t| t * 1000.0).collect(),
        after: moment.map(|(id, _)| id.to_owned()),
        after_ms: MOMENT_WAIT_MS,
    });
    let mut shown = shoot(project, page, Some(device.id)).map_err(|e| match moment {
        Some((id, _)) if e.to_string().contains("didn't report") => Error::Invalid(format!(
            "{e}. A game that plays its moments with its own code doesn't report them: \
             show scenario:{scenario} --from <s> --to <s> instead, or play it with mosim.moment(\"{id}\")"
        )),
        _ => e,
    })?;
    if let Some((id, _)) = moment {
        shown.notes.insert(
            0,
            format!("times count from when {id} played in Scenario {scenario}"),
        );
    }
    Ok(shown)
}

/// Runs one page and turns what it gave into a [`Shown`].
fn shoot(project: &Project, page: Page, device: Option<String>) -> Result<Shown> {
    let single = page.shot.clone();
    let got = capture::run(&[page], 1)?
        .into_iter()
        .next()
        .unwrap_or_default();
    if !got.ok {
        let mut why = got
            .error
            .unwrap_or_else(|| "the page couldn't be shown".to_owned());
        if let Some(first) = got.console.first() {
            let _ = write!(why, " (the page said: {first})");
        }
        return Err(Error::Invalid(why));
    }
    let frames: Vec<ShownFrame> = match single {
        Some(file) => vec![ShownFrame {
            file: file.display().to_string(),
            t: 0.0,
        }],
        None => got
            .frames
            .iter()
            .map(|f| ShownFrame {
                file: f.file.display().to_string(),
                t: f.t / 1000.0,
            })
            .collect(),
    };
    let timed = !got.frames.is_empty();
    let unit = if project.config.engine == mosim_project::Engine::Three {
        "units"
    } else {
        "px"
    };
    let mut notes: Vec<String> = got
        .console
        .iter()
        .map(|c| format!("page error: {c}"))
        .collect();
    notes.extend(got.issues.iter().map(|i| format!("runtime: {}", i.message)));
    Ok(Shown {
        frames,
        device,
        numbers: if timed && has_check(&got.frames) {
            numbers::lines(&got.played, &got.frames, unit)
        } else {
            Vec::new()
        },
        notes,
        ..Shown::default()
    })
}

/// Whether the page answered for the game at all (staged screens don't).
fn has_check(frames: &[Shot]) -> bool {
    frames.iter().any(|f| f.numbers.is_some())
}

/// The feel file that plays moment `id` (by its id, or a file whose `moment` names it).
pub fn feel_file(project: &Project, id: &str) -> Result<String> {
    crate::content_files::find(project, ContentKind::Feel, id)
        .or_else(|| {
            crate::content_files::list(project, ContentKind::Feel)
                .into_values()
                .find(|p| {
                    crate::content_files::read(project, p)
                        .get("moment")
                        .and_then(Value::as_str)
                        == Some(id)
                })
        })
        .ok_or_else(|| Error::NotFound(format!("moment {id} (no feel file has it)")))
}

/// The Scenario a moment's feel file names in `see`, and how long the moment lasts (ms).
fn moment(project: &Project, id: &str) -> Result<(String, f64)> {
    let path = feel_file(project, id)?;
    let feel = crate::content_files::read(project, &path);
    let see = feel
        .get("see")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            Error::Invalid(format!(
                "{id} has no \"see\": add the Scenario that plays it to {path} (\"see\": \"<scenario>\")"
            ))
        })?;
    let layers_end = feel
        .get("layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|l| {
            let f = |k: &str| l.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            f("t") + l.get("duration").and_then(Value::as_f64).unwrap_or(200.0)
        })
        .fold(0.0, f64::max);
    let ms = feel
        .get("duration")
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
        .max(layers_end);
    Ok((see.to_owned(), if ms > 0.0 { ms } else { 1000.0 }))
}

/// A character's move, drawn by the rig drawer (no browser, no dev server).
fn moves(project: &Project, req: &ShowRequest, dir: &Path, rest: &str) -> Result<Shown> {
    use crate::anim_tool::{RenderMode, render_with};
    let (character, name) = rest
        .split_once('/')
        .ok_or_else(|| Error::Invalid("say move:<character>/<move>".to_owned()))?;
    if req.graph {
        return graph(project, req, dir, character, name);
    }
    let mode = match (req.frames.as_deref(), req.sheet) {
        (Some(range), _) => {
            let (a, b) = range
                .split_once('-')
                .and_then(|(a, b)| Some((a.trim().parse().ok()?, b.trim().parse().ok()?)))
                .ok_or_else(|| Error::Invalid(format!("--frames {range}: for a move, A-B")))?;
            RenderMode::Frames(a, b)
        }
        (None, true) => RenderMode::Sheet,
        (None, false) => RenderMode::Poses,
    };
    let out = dir.join("strip.png");
    let r = render_with(
        project,
        character,
        name,
        &mode,
        req.silhouette,
        req.xray,
        Some(&out),
    )?;
    let mut notes: Vec<String> = r
        .cells
        .iter()
        .enumerate()
        .map(|(i, c)| format!("{}. {c}", i + 1))
        .collect();
    notes.extend(r.notes.iter().map(|n| format!("note: {n}")));
    Ok(Shown {
        picture: r.out,
        notes,
        ..Shown::default()
    })
}

/// A move's motion graph, with another move below it (`--vs`) and pairs side by side (`--pair`).
fn graph(
    project: &Project,
    req: &ShowRequest,
    dir: &Path,
    character: &str,
    name: &str,
) -> Result<Shown> {
    let vs = match req.vs.as_deref() {
        Some(v) => Some(v.split_once('/').ok_or_else(|| {
            Error::Invalid(format!(
                "--vs {v}: say <character>/<move> (`mosim anim demos <id> --add` brings a demo in)"
            ))
        })?),
        None => None,
    };
    let pairs: Vec<(&str, &str)> = match req.pair.as_deref() {
        Some(p) => p
            .split(',')
            .map(|x| {
                x.trim()
                    .split_once('=')
                    .ok_or_else(|| Error::Invalid(format!("--pair {x}: say ours=theirs")))
            })
            .collect::<Result<_>>()?,
        None => Vec::new(),
    };
    if !pairs.is_empty() && vs.is_none() {
        return Err(Error::Invalid("--pair needs --vs".to_owned()));
    }
    let out = dir.join("graph.png");
    let r = crate::anim_tool::graph(project, character, name, vs, &pairs, &out)?;
    let notes = r
        .get("cells")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    Ok(Shown {
        picture: out.display().to_string(),
        notes,
        ..Shown::default()
    })
}

/// A mockup or picture on a board (`board:<board>/<item>`), drawn with no network.
fn board_item(project: &Project, dir: &Path, rest: &str) -> Result<Shown> {
    let (key, id) = rest
        .rsplit_once('/')
        .ok_or_else(|| Error::Invalid("say board:<board>/<item>".to_owned()))?;
    let board_dir = crate::board::dir_of(project, key)?;
    let (file, size) = crate::board::item_file(project, &board_dir, id)?;
    let out = dir.join("frame.png");
    if !file.extension().is_some_and(|e| e == "html" || e == "svg") {
        std::fs::copy(&file, &out).map_err(|e| mosim_project::Error::io(&out, e))?;
        return Ok(Shown {
            frames: vec![ShownFrame {
                file: out.display().to_string(),
                t: 0.0,
            }],
            ..Shown::default()
        });
    }
    let page = file_page(&file, size, &out);
    shoot(project, page, None)
}

/// The page that draws a local file (a mockup, a board) at `size`, offline.
#[must_use]
pub fn file_page(file: &Path, size: [f64; 2], out: &Path) -> Page {
    Page {
        url: file_url(file),
        width: size[0].clamp(64.0, 4096.0),
        height: size[1].clamp(64.0, 4096.0),
        dpr: 1.0,
        offline: true,
        settle: true,
        wait_ms: 2500,
        fallback_ms: Some(300),
        shot: Some(out.to_path_buf()),
        ..Page::default()
    }
}

/// Draws a local file (a mockup, a board page) to `out` at `size`, offline.
pub fn draw_file(file: &Path, size: [f64; 2], out: &Path) -> Result<()> {
    let got = capture::run(&[file_page(file, size, out)], 1)?;
    match got.into_iter().next() {
        Some(g) if g.ok => Ok(()),
        g => Err(Error::Invalid(format!(
            "{} couldn't be drawn: {}",
            file.display(),
            g.and_then(|g| g.error).unwrap_or_default()
        ))),
    }
}

/// A `file://` URL for a local file.
#[must_use]
pub fn file_url(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    let text = if text.starts_with('/') {
        text
    } else {
        format!("/{text}")
    };
    format!(
        "file://{}",
        text.split('/')
            .map(encode_path)
            .collect::<Vec<_>>()
            .join("/")
    )
}

fn encode_path(s: &str) -> String {
    s.bytes().fold(String::new(), |mut out, b| {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b':') {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
        out
    })
}

/// A clip's frames on their own: `clip:<file>` with `--from/--to` (or `--at`).
fn clip_only(project: &Project, req: &ShowRequest, dir: &Path, rest: &str) -> Result<Shown> {
    let (file, start) = clip_ref(project, rest)?;
    let times = times(req, None)?
        .ok_or_else(|| Error::Invalid("say when: --at <s>, or --from <s> --to <s>".to_owned()))?;
    let frames = clip_frames(&file, start, &times, dir, "f")?;
    Ok(Shown {
        frames,
        ..Shown::default()
    })
}

/// `<file>@<seconds>` (the time is optional) → the file (inside the project) and the time.
fn clip_ref(project: &Project, s: &str) -> Result<(PathBuf, f64)> {
    let (file, at) = match s.rsplit_once('@') {
        Some((f, t)) if t.parse::<f64>().is_ok() => (f, t.parse().unwrap_or(0.0)),
        _ => (s, 0.0),
    };
    let path = fsutil::join_inside(project.root(), file)?;
    if !path.is_file() {
        return Err(Error::NotFound(file.to_owned()));
    }
    Ok((path, at))
}

/// Frames of a video at `start + t` for each `t` (s), as PNGs named `<prefix>000.png`…
fn clip_frames(
    video: &Path,
    start: f64,
    times: &[f64],
    dir: &Path,
    prefix: &str,
) -> Result<Vec<ShownFrame>> {
    let ff = ffmpeg()
        .ok_or_else(|| Error::Invalid("ffmpeg is needed to show a clip; install it".to_owned()))?;
    let mut out = Vec::new();
    for (i, t) in times.iter().enumerate() {
        let file = dir.join(format!("{prefix}{i:03}.png"));
        let status = std::process::Command::new(&ff)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-ss"])
            .arg(format!("{:.3}", start + t))
            .arg("-i")
            .arg(video)
            .args(["-frames:v", "1", "-vf", "scale=-2:720"])
            .arg(&file)
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|e| Error::Invalid(format!("ffmpeg didn't start: {e}")))?;
        if !status.status.success() || !file.is_file() {
            return Err(Error::Invalid(format!(
                "no frame at {:.2} s in {}",
                start + t,
                video.display()
            )));
        }
        out.push(ShownFrame {
            file: file.display().to_string(),
            t: *t,
        });
    }
    Ok(out)
}

fn ffmpeg() -> Option<PathBuf> {
    which::which("ffmpeg").ok().or_else(|| {
        let home = std::env::var_os("MOSIM_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".mosim")));
        home.map(|h| h.join("tools/bin"))
            .into_iter()
            .chain(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from))
            .map(|d| d.join("ffmpeg"))
            .find(|p| p.is_file())
    })
}

/// Adds the clip beside (when asked), lays out the strip, and writes `show.json`.
fn finish(project: &Project, req: &ShowRequest, dir: &Path, shown: &mut Shown) -> Result<()> {
    if let Some(b) = req.beside.as_deref().filter(|_| !shown.frames.is_empty()) {
        let rest = b
            .strip_prefix("clip:")
            .ok_or_else(|| Error::Invalid(format!("--beside {b}: a clip:<file>@<seconds>")))?;
        let (file, start) = clip_ref(project, rest)?;
        let times: Vec<f64> = shown.frames.iter().map(|f| f.t).collect();
        shown.beside = clip_frames(&file, start, &times, dir, "ref")?;
    }
    if shown.picture.is_empty() {
        shown.picture = if shown.frames.len() == 1 && shown.beside.is_empty() {
            shown.frames[0].file.clone()
        } else {
            let row = |list: &[ShownFrame]| -> Vec<(PathBuf, f64)> {
                list.iter().map(|f| (PathBuf::from(&f.file), f.t)).collect()
            };
            let mut rows = Vec::new();
            if !shown.beside.is_empty() {
                rows.push(row(&shown.beside));
            }
            rows.push(row(&shown.frames));
            let borrowed: Vec<Vec<(&Path, f64)>> = rows
                .iter()
                .map(|r| r.iter().map(|(p, t)| (p.as_path(), *t)).collect())
                .collect();
            let out = dir.join("strip.png");
            strip::write(&borrowed, &out)?;
            out.display().to_string()
        };
    }
    // Paths the editor can load and an agent can open from the game folder.
    let rel = |p: &mut String| {
        if let Some(r) = project.relative(Path::new(p.as_str())) {
            *p = r;
        }
    };
    rel(&mut shown.picture);
    for f in shown.frames.iter_mut().chain(shown.beside.iter_mut()) {
        rel(&mut f.file);
    }
    fsutil::write_json(&dir.join("show.json"), shown)?;
    Ok(())
}

/// A query value, percent-encoded.
fn encode(s: &str) -> String {
    s.bytes().fold(String::new(), |mut out, b| {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
        out
    })
}

#[cfg(test)]
mod tests;
