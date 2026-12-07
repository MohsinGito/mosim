//! Stills of a video edit for agents (`mosim video look`): Mosim's window draws the edit at the
//! asked times (as the export does), and the pictures land in `.mosim/local/video-looks/<edit>/`
//! for the agent to look at.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, ProjectHandle, RpcResult, internal, rpc_error};
use crate::api::{Ack, RpcErrorCode};

/// How long `mosim video look` waits for Mosim's window.
const STILLS_WAIT: Duration = Duration::from_secs(120);
/// Most stills one look draws.
const MOST: usize = 24;
/// The widest a still is drawn (enough to read captions, small enough to look at many).
const WIDTH: u32 = 640;

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// Stills of an edit Mosim's window is asked to draw.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StillsAsk {
    pub id: String,
    pub edit: String,
    /// Timeline times (µs).
    #[ts(type = "number[]")]
    pub times: Vec<i64>,
    /// The widest a still is drawn.
    pub max_width: u32,
}

/// `studio.stills`: has Mosim's window draw an edit at these times (seconds); without times,
/// `count` evenly spread over it (default 6).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct StudioStillsParams {
    pub project: String,
    pub id: String,
    #[serde(default)]
    pub at: Option<Vec<f64>>,
    #[serde(default)]
    pub count: Option<u32>,
}

/// One drawn still.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Still {
    /// Seconds on the timeline.
    pub at: f64,
    /// Project-relative file.
    pub file: String,
}

/// What `studio.stills` drew.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StillsMade {
    pub stills: Vec<Still>,
}

/// `studio.stillsDrawn`: the window drew a [`StillsAsk`] (one JPEG per time, base64, in order),
/// or why it couldn't.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct StudioStillsDrawnParams {
    pub project: String,
    pub id: String,
    #[serde(default)]
    pub files: Option<Vec<String>>,
    #[serde(default)]
    pub error: Option<String>,
}

type Reply = oneshot::Sender<Result<StillsMade, String>>;

/// Stills the window is asked to draw, and who waits for each.
#[derive(Default)]
pub struct Stills {
    asks: Mutex<HashMap<String, (StillsAsk, Option<Reply>)>>,
}

impl Stills {
    fn list(&self) -> Vec<StillsAsk> {
        let mut out: Vec<StillsAsk> = self
            .asks
            .lock()
            .expect("stills lock")
            .values()
            .map(|(a, _)| a.clone())
            .collect();
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }
}

impl ProjectHandle {
    /// The `studioStills` topic.
    pub fn stills_state(&self) -> Vec<StillsAsk> {
        self.stills.list()
    }
}

/// The times to draw (µs, inside `0..duration`): the asked seconds, or `count` spread evenly
/// (the middle of each equal part, so the first and last frames aren't black fades).
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
pub(crate) fn times(at: Option<&[f64]>, count: Option<u32>, duration: i64) -> Vec<i64> {
    let last = (duration - 1).max(0);
    let mut out: Vec<i64> = match at {
        Some(at) if !at.is_empty() => at
            .iter()
            .filter(|s| s.is_finite())
            .map(|s| ((s * 1e6).round() as i64).clamp(0, last))
            .collect(),
        _ => {
            let n = i64::from(count.unwrap_or(6).clamp(1, MOST as u32));
            (0..n).map(|i| (duration * (2 * i + 1)) / (2 * n)).collect()
        }
    };
    out.truncate(MOST);
    out
}

/// A still's file name: its time, so a later look at the same time replaces it.
#[allow(clippy::cast_precision_loss)]
fn still_name(t: i64) -> String {
    format!("at-{:07.2}s.jpg", t as f64 / 1e6)
}

impl Daemon {
    pub(crate) async fn studio_stills(
        self: &Arc<Self>,
        params: StudioStillsParams,
    ) -> RpcResult<StillsMade> {
        let handle = self.project(&params.project)?;
        let duration = {
            let (h, id) = (Arc::clone(&handle), params.id.clone());
            blocking(move || {
                Ok(mosim_engine::studio::edit::open(&h.project(), &id)?
                    .doc
                    .duration())
            })
            .await?
        };
        if duration <= 0 {
            return Err(invalid("the edit is empty: add clips first"));
        }
        let times = times(params.at.as_deref(), params.count, duration);
        let id = format!("s{}", mosim_engine::util::now_ms());
        let (tx, rx) = oneshot::channel();
        handle.stills.asks.lock().expect("stills lock").insert(
            id.clone(),
            (
                StillsAsk {
                    id: id.clone(),
                    edit: params.id.clone(),
                    times,
                    max_width: WIDTH,
                },
                Some(tx),
            ),
        );
        self.publish_parts(&handle, &["studioStills"]).await;
        let out = tokio::time::timeout(STILLS_WAIT, rx).await;
        handle.stills.asks.lock().expect("stills lock").remove(&id);
        self.publish_parts(&handle, &["studioStills"]).await;
        match out {
            Ok(Ok(Ok(r))) => Ok(r),
            Ok(Ok(Err(e))) => Err(invalid(e)),
            Ok(Err(_)) | Err(_) => Err(invalid(
                "Mosim's window didn't draw the stills: it must be open (the edit needn't be)",
            )),
        }
    }

    pub(crate) async fn studio_stills_drawn(
        self: &Arc<Self>,
        params: StudioStillsDrawnParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let taken = {
            let mut asks = handle.stills.asks.lock().expect("stills lock");
            asks.get_mut(&params.id)
                .and_then(|(a, reply)| reply.take().map(|r| (a.clone(), r)))
        };
        // Another window drew it already.
        let Some((ask, reply)) = taken else {
            return Ok(Ack { ok: false });
        };
        let result: Result<StillsMade, String> = async {
            if let Some(e) = params.error.filter(|e| !e.is_empty()) {
                return Err(e);
            }
            let files = params.files.unwrap_or_default();
            if files.len() != ask.times.len() {
                return Err("the window drew the wrong number of stills".to_owned());
            }
            let pictures = files
                .iter()
                .map(|f| {
                    base64::engine::general_purpose::STANDARD
                        .decode(f.as_bytes())
                        .map_err(|_| "a still isn't base64".to_owned())
                })
                .collect::<Result<Vec<_>, String>>()?;
            let h = Arc::clone(&handle);
            blocking(move || {
                let project = h.project();
                if !mosim_project::content::is_valid_id(&ask.edit) {
                    return Err(invalid("not an edit id"));
                }
                let dir = project.local_dir().join("video-looks").join(&ask.edit);
                let mut stills = Vec::new();
                #[allow(clippy::cast_precision_loss)]
                for (t, data) in ask.times.iter().zip(pictures) {
                    let file = dir.join(still_name(*t));
                    mosim_project::fsutil::write_atomic(&file, &data).map_err(internal)?;
                    stills.push(Still {
                        at: (*t as f64 / 1e4).round() / 100.0,
                        file: file
                            .strip_prefix(project.root())
                            .unwrap_or(&file)
                            .to_string_lossy()
                            .into_owned(),
                    });
                }
                Ok(StillsMade { stills })
            })
            .await
            .map_err(|e| e.message)
        }
        .await;
        let ok = result.is_ok();
        let _ = reply.send(result);
        Ok(Ack { ok })
    }
}

#[cfg(test)]
mod tests {
    use super::{still_name, times};

    #[test]
    fn spreads_stills_over_the_edit() {
        assert_eq!(times(None, Some(2), 4_000_000), vec![1_000_000, 3_000_000]);
        assert_eq!(times(Some(&[]), Some(1), 10), vec![5]);
    }

    #[test]
    fn asked_times_stay_inside_the_edit() {
        assert_eq!(
            times(Some(&[-1.0, 0.5, 99.0, f64::NAN]), None, 2_000_000),
            vec![0, 500_000, 1_999_999]
        );
        assert_eq!(times(Some(&[0.0; 40]), None, 1_000_000).len(), 24);
    }

    #[test]
    fn names_stills_by_time() {
        assert_eq!(still_name(2_500_000), "at-0002.50s.jpg");
    }
}
