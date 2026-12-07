//! Recordings from a running game (Studio, plan `studio-video`): the game encodes its frames and
//! sound with the machine's video chip and sends each encoded chunk as a binary link frame. One
//! sink per game link writes them into a fragmented MP4 as they arrive (playable at every
//! fragment), keeps the replay buffer, and collects marked moments and the hero's position.
//!
//! The sink runs on its own thread behind a bounded queue, so the link reader never waits on disk.

use std::io::BufWriter;
use std::path::PathBuf;
use std::sync::Arc;

use mosim_media::{Chunk, FragmentWriter, ReplayRing, TrackConfig};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{mpsc, oneshot};

/// Chunks waiting for the disk. At 60 fps plus sound this is several seconds.
const QUEUE: usize = 2048;

/// What the link reader hands the sink.
pub enum SinkCmd {
    /// The game's encoder started (or changed): its tracks, and how much replay to keep.
    Config {
        tracks: Vec<TrackConfig>,
        replay_seconds: u32,
    },
    /// Start writing a clip (named by Mosim).
    Clip {
        name: String,
    },
    Chunk(Chunk),
    /// A marked moment on the recording clock (µs).
    Mark {
        ts: i64,
        label: String,
        auto: bool,
    },
    /// The hero's place in the picture (0–1 each way) at `ts` (µs).
    Focus {
        points: Vec<(i64, f32, f32)>,
    },
    /// The clip ends: write the last fragment and close.
    End,
    /// The encoder stopped: end any clip and drop the replay buffer.
    Stop,
    /// Save what the replay buffer holds as a clip.
    SaveReplay {
        name: String,
        reply: oneshot::Sender<Result<String, String>>,
    },
}

/// A marked moment, in seconds from the clip's start.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Mark {
    pub t: f64,
    pub label: String,
    /// From the game's own events (not pressed by the user).
    #[serde(default)]
    pub auto: bool,
}

struct Open {
    name: String,
    path: PathBuf,
    writer: FragmentWriter<BufWriter<std::fs::File>>,
    marks: Vec<(i64, String, bool)>,
    focus: Vec<(i64, f32, f32)>,
}

/// Called with a capture note (saved / failed) for the game's session.
pub type Notify = Arc<dyn Fn(Value) + Send + Sync>;

/// Starts a sink for one game link. Returns the queue to feed it.
pub fn spawn(project: mosim_project::Project, notify: Notify) -> mpsc::Sender<SinkCmd> {
    let (tx, mut rx) = mpsc::channel::<SinkCmd>(QUEUE);
    std::thread::Builder::new()
        .name("mosim-recorder".into())
        .spawn(move || {
            let mut sink = Sink {
                project,
                notify,
                tracks: Vec::new(),
                ring: None,
                open: None,
            };
            while let Some(cmd) = rx.blocking_recv() {
                sink.handle(cmd);
            }
            // The game closed or reloaded mid-clip: keep what was recorded.
            sink.end();
        })
        .expect("recorder thread");
    tx
}

struct Sink {
    project: mosim_project::Project,
    notify: Notify,
    tracks: Vec<TrackConfig>,
    ring: Option<ReplayRing>,
    open: Option<Open>,
}

impl Sink {
    fn handle(&mut self, cmd: SinkCmd) {
        match cmd {
            SinkCmd::Config {
                tracks,
                replay_seconds,
            } => {
                self.end();
                self.ring =
                    (replay_seconds > 0).then(|| ReplayRing::new(tracks.clone(), replay_seconds));
                self.tracks = tracks;
            }
            SinkCmd::Clip { name } => {
                self.end();
                match self.start(&name) {
                    Ok(open) => self.open = Some(open),
                    Err(e) => (self.notify)(note(&self.project, &name, None, Some(&e))),
                }
            }
            SinkCmd::Chunk(chunk) => {
                if let Some(ring) = &mut self.ring {
                    ring.push(chunk.clone());
                }
                if let Some(open) = &mut self.open
                    && let Err(e) = open.writer.push(chunk)
                {
                    tracing::warn!(err = %e, "recording chunk not written");
                    let name = open.name.clone();
                    self.open = None;
                    (self.notify)(note(&self.project, &name, None, Some(&e.to_string())));
                }
            }
            SinkCmd::Mark { ts, label, auto } => {
                if let Some(open) = &mut self.open {
                    open.marks.push((ts, label, auto));
                }
            }
            SinkCmd::Focus { points } => {
                if let Some(open) = &mut self.open {
                    open.focus.extend(points);
                }
            }
            SinkCmd::End => self.end(),
            SinkCmd::Stop => {
                self.end();
                self.ring = None;
            }
            SinkCmd::SaveReplay { name, reply } => {
                let _ = reply.send(self.save_replay(&name));
            }
        }
    }

    fn start(&self, name: &str) -> Result<Open, String> {
        if self.tracks.is_empty() {
            return Err("the game's recorder isn't ready".into());
        }
        let path = mosim_engine::studio::capture_path(&self.project, name, "mp4")
            .map_err(|e| e.to_string())?;
        let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
        let writer = FragmentWriter::new(BufWriter::with_capacity(1 << 20, file), &self.tracks)
            .map_err(|e| e.to_string())?;
        Ok(Open {
            name: name.to_owned(),
            path,
            writer,
            marks: Vec::new(),
            focus: Vec::new(),
        })
    }

    /// Closes the open clip, if any, and says it's saved.
    fn end(&mut self) {
        let Some(open) = self.open.take() else {
            return;
        };
        let t0 = open.writer.start_ts();
        let started = open.writer.started();
        let result = open.writer.finish();
        let note = match result {
            Ok(_) if started => {
                write_sidecars(&open.path, t0.unwrap_or(0), &open.marks, &open.focus);
                mosim_engine::studio::analysis::prepare(open.path.clone());
                note(&self.project, &open.name, Some(&open.path), None)
            }
            Ok(_) => {
                let _ = std::fs::remove_file(&open.path);
                note(
                    &self.project,
                    &open.name,
                    None,
                    Some("nothing was recorded"),
                )
            }
            Err(e) => note(&self.project, &open.name, None, Some(&e.to_string())),
        };
        (self.notify)(note);
    }

    fn save_replay(&self, name: &str) -> Result<String, String> {
        let ring = self
            .ring
            .as_ref()
            .filter(|r| r.span_us() > 0)
            .ok_or("nothing kept yet: turn on \"Always keep the last\" and play a moment")?;
        let path = mosim_engine::studio::capture_path(&self.project, name, "mp4")
            .map_err(|e| e.to_string())?;
        let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
        ring.save(BufWriter::new(file)).map_err(|e| e.to_string())?;
        mosim_engine::studio::analysis::prepare(path.clone());
        let rel = self.project.relative(&path).unwrap_or_default();
        (self.notify)(note(&self.project, name, Some(&path), None));
        Ok(rel)
    }
}

/// `<clip>.marks.json` and `<clip>.focus.bin` next to the clip, when there are any.
fn write_sidecars(
    clip: &std::path::Path,
    t0: i64,
    marks: &[(i64, String, bool)],
    focus: &[(i64, f32, f32)],
) {
    #[allow(clippy::cast_precision_loss)]
    let secs = |ts: i64| ((ts - t0).max(0) as f64) / 1_000_000.0;
    if !marks.is_empty() {
        let list: Vec<Mark> = marks
            .iter()
            .map(|(ts, label, auto)| Mark {
                t: secs(*ts),
                label: label.clone(),
                auto: *auto,
            })
            .collect();
        let path = clip.with_extension("marks.json");
        if let Err(e) =
            mosim_project::fsutil::write_json(&path, &serde_json::json!({ "marks": list }))
        {
            tracing::warn!(err = %e, "marks not saved");
        }
    }
    if !focus.is_empty() {
        // 12 bytes a point, little-endian: seconds (f32), x (f32), y (f32), x/y from 0 to 1.
        let mut bytes = Vec::with_capacity(focus.len() * 12);
        for (ts, x, y) in focus {
            #[allow(clippy::cast_possible_truncation)]
            bytes.extend_from_slice(&(secs(*ts) as f32).to_le_bytes());
            bytes.extend_from_slice(&x.to_le_bytes());
            bytes.extend_from_slice(&y.to_le_bytes());
        }
        if let Err(e) =
            mosim_project::fsutil::write_atomic(&clip.with_extension("focus.bin"), &bytes)
        {
            tracing::warn!(err = %e, "focus not saved");
        }
    }
}

fn note(
    project: &mosim_project::Project,
    name: &str,
    path: Option<&std::path::Path>,
    error: Option<&str>,
) -> Value {
    super::link::capture_note(project, name, "clip", path, error)
}

/// Reads a recorder control message from the game; `None` when it isn't one.
pub fn control(msg: &Value) -> Option<SinkCmd> {
    let str_of = |k: &str| msg.get(k).and_then(Value::as_str).map(str::to_owned);
    let ts = msg.get("ts").and_then(Value::as_i64).unwrap_or(0);
    match msg.get("type").and_then(Value::as_str)? {
        "rec-config" => {
            let tracks: Vec<TrackConfig> =
                serde_json::from_value(msg.get("tracks").cloned().unwrap_or_default()).ok()?;
            let replay_seconds = msg
                .get("replaySeconds")
                .and_then(Value::as_u64)
                .and_then(|s| u32::try_from(s.min(600)).ok())
                .unwrap_or(0);
            Some(SinkCmd::Config {
                tracks,
                replay_seconds,
            })
        }
        "rec-clip" => Some(SinkCmd::Clip {
            name: str_of("name").unwrap_or_else(|| "clip".into()),
        }),
        "rec-end" => Some(SinkCmd::End),
        "rec-stop" => Some(SinkCmd::Stop),
        "rec-mark" => Some(SinkCmd::Mark {
            ts,
            label: str_of("label").unwrap_or_else(|| "Moment".into()),
            auto: msg.get("auto").and_then(Value::as_bool).unwrap_or(false),
        }),
        "rec-focus" => {
            let points = msg
                .get("points")
                .and_then(Value::as_array)?
                .iter()
                .filter_map(|p| {
                    let a = p.as_array()?;
                    #[allow(clippy::cast_possible_truncation)]
                    Some((
                        a.first()?.as_i64()?,
                        a.get(1)?.as_f64()? as f32,
                        a.get(2)?.as_f64()? as f32,
                    ))
                })
                .collect();
            Some(SinkCmd::Focus { points })
        }
        _ => None,
    }
}
