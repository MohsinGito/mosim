//! Pictures (plan `studio-content`): the picture editor's document, its undo, saving and
//! exporting. The editor draws; the engine keeps the document (`mosim_engine::picture`).

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use mosim_build::publish::http::Curl;
use mosim_engine::brief::BriefRequest;
use mosim_engine::picture::ai::{self, AiAsk, AiFiles, AiJob, AiTool};
use mosim_engine::picture::{self, PicOp, PicState};
use mosim_engine::sessions::harness::Spend;
use mosim_engine::sessions::{SessionRecord, SessionStatus};
use mosim_engine::settings::{MediaPick, MediaWay};
use mosim_engine::studio::formats::{self, PictureFormat};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use ts_rs::TS;

use super::handlers::blocking;
use super::sessions::SessionSpec;
use super::{Daemon, ProjectHandle, RpcResult, rpc_error};
use crate::api::{Empty, RpcErrorCode};
use crate::generate::{self, GenRequest};

/// How long `mosim pic export` / `save` waits for Mosim's window to draw the picture.
const RENDER_WAIT: Duration = Duration::from_secs(90);

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// An art agent picture session's `item`: this, then the picture.
pub const PIC_ITEM: &str = "pic:";

fn decode(data: &str) -> Result<Vec<u8>, crate::api::RpcError> {
    base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| rpc_error(RpcErrorCode::Invalid, "the picture data isn't base64"))
}

/// `picture.open`: a picture's document (art versions, Studio pictures, character pieces; a game
/// picture opens only to be looked at).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PictureParams {
    pub project: String,
    /// The project-relative picture.
    pub image: String,
}

/// `picture.apply`: ops as one undo step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureApplyParams {
    pub project: String,
    pub image: String,
    pub ops: Vec<PicOp>,
    /// The step's name in the history (default: from the first op).
    #[serde(default)]
    pub label: Option<String>,
}

/// `picture.undo`: steps back (or forward with `redo`), `steps` at once (default 1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureUndoParams {
    pub project: String,
    pub image: String,
    #[serde(default)]
    pub redo: Option<bool>,
    #[serde(default)]
    pub steps: Option<u32>,
}

/// `picture.blobs`: PNGs (base64) kept with the document; answers their hashes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PictureBlobsParams {
    pub project: String,
    pub image: String,
    pub data: Vec<String>,
}

/// `picture.save`: the drawn picture (base64 PNG), over the picture or as `name`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureSaveParams {
    pub project: String,
    pub image: String,
    pub data: String,
    #[serde(default)]
    pub name: Option<String>,
    /// What changed, for an art request's history.
    #[serde(default)]
    pub note: Option<String>,
}

/// `picture.create`: a new design in Studio from a picture format and one of its templates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureCreateParams {
    pub project: String,
    /// The format's id (`image-ad`, `icon`…; see `picture.formats`); none for an empty picture.
    #[serde(default)]
    pub format: Option<String>,
    /// The template's id (default the format's first).
    #[serde(default)]
    pub template: Option<String>,
    /// The design's name (default the format's).
    #[serde(default)]
    pub name: Option<String>,
}

/// `picture.add`: another picture in a design's work (a new tab in the picture editor): from
/// the format, or a copy of a picture with `copy`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureAddParams {
    pub project: String,
    /// The work's Studio folder id (`.mosim/studio/<work>/`).
    pub work: String,
    /// A picture to copy (project-relative); else a fresh one from `format`.
    #[serde(default)]
    pub copy: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub template: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

/// One exported file (base64).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PictureFile {
    pub name: String,
    pub data: String,
}

/// `picture.export`: drawn files into Studio's exports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PictureExportParams {
    pub project: String,
    pub image: String,
    pub files: Vec<PictureFile>,
}

/// `picture.ai`: runs an AI tool on a picture (plan `studio-content`, Phase 4). What it makes
/// lands in the picture as new layers when it's done; answers the job at once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureAiParams {
    pub project: String,
    pub image: String,
    /// `remove-background`, `subject`, `fill`, `extend`, `upscale`, `restyle`, `variations`,
    /// `make`.
    #[serde(default)]
    pub tool: Option<String>,
    /// What to make, in the user's words.
    #[serde(default)]
    pub prompt: Option<String>,
    /// `art-agent` (default, the user's Codex) or a picture provider (`openai-image`,
    /// `openrouter`).
    #[serde(default)]
    pub by: Option<String>,
    /// The layer it works on.
    #[serde(default)]
    pub layer: Option<String>,
    /// Extend: pixels added left, top, right, bottom.
    #[serde(default)]
    pub pad: Option<[u32; 4]>,
    /// How many to make (variations), 1–4.
    #[serde(default)]
    pub count: Option<u32>,
    /// The canvas as drawn (base64 PNG); default the picture as last saved.
    #[serde(default)]
    pub canvas: Option<String>,
    /// What to change (base64 PNG, canvas-sized, opaque = change).
    #[serde(default)]
    pub mask: Option<String>,
    /// What to change as a box: x, y, width, height.
    #[serde(default)]
    pub area: Option<[u32; 4]>,
    /// Makes this job again with the same input (the rest is taken from it).
    #[serde(default)]
    pub again: Option<String>,
    /// The agent session asking (`MOSIM_SESSION`), which a paid call is charged to.
    #[serde(default)]
    pub session: Option<String>,
}

/// `picture.aiJob`: one AI job of a picture.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PictureAiJobParams {
    pub project: String,
    pub image: String,
    pub id: String,
}

/// The picture makers an AI tool can use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AiMaker {
    /// `art-agent`, or the provider's id.
    pub id: String,
    pub label: String,
    /// Paid per picture (else the user's own art agent).
    pub paid: bool,
}

/// A picture Mosim's window is asked to draw (an agent's `mosim pic export` or `save`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RenderAsk {
    pub id: String,
    pub image: String,
    /// Saves the picture (else exports it).
    pub save: bool,
    /// Save as a new picture with this name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    /// Export scales (default 1).
    pub scales: Vec<f64>,
    /// `png`, `jpg` or `webp` (default png; a design takes each size's own).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub format: Option<String>,
    /// A design's sizes to export: their ids (`main` for its own size) or `all`. Default: its
    /// main size only, one plain picture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sizes: Option<Vec<String>>,
}

/// `project/<id>/pictures`: what changed in pictures and what the window is asked to draw.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PicActivity {
    /// The change number of each picture changed since Mosim started (see `PicState.rev`).
    #[ts(type = "Record<string, number>")]
    pub revs: BTreeMap<String, u64>,
    pub renders: Vec<RenderAsk>,
}

/// `picture.render`: has Mosim's window draw a picture, then saves or exports it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureRenderParams {
    pub project: String,
    pub image: String,
    #[serde(default)]
    pub save: Option<bool>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub scales: Option<Vec<f64>>,
    #[serde(default)]
    pub format: Option<String>,
    /// A design's sizes to export (ids, `main` or `all`); default its main size.
    #[serde(default)]
    pub sizes: Option<Vec<String>>,
}

/// What `picture.render` made.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PictureRendered {
    /// Exported files, or the saved picture.
    pub files: Vec<String>,
}

/// `picture.rendered`: the window drew a [`RenderAsk`]: exported files, or the picture to save
/// (one PNG), or why it couldn't.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PictureRenderedParams {
    pub project: String,
    pub id: String,
    #[serde(default)]
    pub files: Option<Vec<PictureFile>>,
    #[serde(default)]
    pub error: Option<String>,
}

type RenderReply = oneshot::Sender<Result<PictureRendered, String>>;

/// Pictures the window is asked to draw, and who waits for each.
#[derive(Default)]
pub struct Renders {
    asks: Mutex<HashMap<String, (RenderAsk, Option<RenderReply>)>>,
}

impl Renders {
    fn list(&self) -> Vec<RenderAsk> {
        let mut out: Vec<RenderAsk> = self
            .asks
            .lock()
            .expect("renders lock")
            .values()
            .map(|(a, _)| a.clone())
            .collect();
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }
}

impl ProjectHandle {
    /// The `pictures` topic.
    pub fn pictures_state(&self) -> PicActivity {
        PicActivity {
            revs: picture::revs(&self.project()),
            renders: self.renders.list(),
        }
    }
}

fn makers() -> Vec<AiMaker> {
    let mut out = vec![AiMaker {
        id: ai::ART_AGENT.to_owned(),
        label: "Art agent".to_owned(),
        paid: false,
    }];
    out.extend(
        generate::all()
            .into_iter()
            .filter(|p| p.kinds().contains(&"image"))
            .map(|p| AiMaker {
                id: p.id().to_owned(),
                label: p.label().to_owned(),
                paid: true,
            }),
    );
    out
}

/// The maker Settings · Agent picks for image edits: the art agent, or the direct provider.
fn default_maker(pick: &MediaPick) -> String {
    match pick.way {
        MediaWay::Direct if generate::for_kind("image", Some(&pick.provider)).is_some() => {
            pick.provider.clone()
        }
        _ => ai::ART_AGENT.to_owned(),
    }
}

impl Daemon {
    pub(crate) async fn picture_ai_makers(
        self: &Arc<Self>,
        _params: Empty,
    ) -> RpcResult<Vec<AiMaker>> {
        blocking(|| Ok(makers())).await
    }

    pub(crate) async fn picture_ai_job(
        self: &Arc<Self>,
        params: PictureAiJobParams,
    ) -> RpcResult<AiJob> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(ai::job(&handle.project(), &params.image, &params.id)?)).await
    }

    pub(crate) async fn picture_ai(self: &Arc<Self>, params: PictureAiParams) -> RpcResult<AiJob> {
        let handle = self.project(&params.project)?;
        let canvas = params.canvas.as_deref().map(decode).transpose()?;
        let mask = params.mask.as_deref().map(decode).transpose()?;
        let image = params.image.clone();
        let mut params = params;
        if params.by.as_deref().is_none_or(|b| b.trim().is_empty()) && params.again.is_none() {
            params.by = Some(default_maker(&self.settings().media.image));
        }
        let by = params.by.clone().unwrap_or_default();
        if !by.is_empty() && by != ai::ART_AGENT && generate::for_kind("image", Some(&by)).is_none()
        {
            let all: Vec<String> = makers().into_iter().map(|m| m.id).collect();
            return Err(invalid(format!(
                "unknown maker {by}: one of {}",
                all.join(", ")
            )));
        }
        let h = Arc::clone(&handle);
        let p = params.clone();
        let (job, files) = blocking(move || {
            let project = h.project();
            if let Some(id) = &p.again {
                return Ok(ai::again(&project, &p.image, id)?);
            }
            let tool = p.tool.as_deref().unwrap_or_default();
            let ask = AiAsk {
                tool: Some(AiTool::parse(tool).ok_or_else(|| {
                    let all: Vec<&str> = AiTool::ALL.iter().map(|t| t.id()).collect();
                    invalid(format!(
                        "unknown AI tool {tool:?}: one of {}",
                        all.join(", ")
                    ))
                })?),
                prompt: p.prompt.unwrap_or_default(),
                by: p.by.unwrap_or_default(),
                layer: p.layer,
                pad: p.pad,
                count: p.count,
                canvas,
                mask,
                area: p.area,
            };
            Ok(ai::start(&project, &p.image, &ask)?)
        })
        .await?;
        self.publish_parts(&handle, &["pictures"]).await;
        if job.by == ai::ART_AGENT {
            return self
                .picture_ai_agent(&handle, &image, job, &files, params.session.clone())
                .await;
        }
        let daemon = Arc::clone(self);
        let session = params.session.clone();
        let started = job.clone();
        tokio::spawn(async move {
            daemon
                .picture_ai_provider(&handle, &image, started, files, session)
                .await;
        });
        Ok(job)
    }

    /// The art agent (Codex) makes the job's pictures in a session of its own; they land when
    /// it settles (see [`Self::after_picture_session`]).
    async fn picture_ai_agent(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        image: &str,
        job: AiJob,
        files: &AiFiles,
        spawned_by: Option<String>,
    ) -> RpcResult<AiJob> {
        let project = handle.project();
        let (task, attachments) = ai::agent_task(&project, image, &job, files);
        let spec = SessionSpec {
            request: BriefRequest {
                section: "art".to_owned(),
                job: "picture".to_owned(),
                task,
                attachments,
                ..BriefRequest::default()
            },
            title: Some(format!("AI · {}", job.tool.name())),
            item: Some(format!("{PIC_ITEM}{image}")),
            spawned_by,
            media: Some("image".to_owned()),
            ..SessionSpec::default()
        };
        let started = Box::pin(self.start_session(&handle.id, spec)).await;
        let (p, img, id) = (handle.project(), image.to_owned(), job.id.clone());
        let out = match started {
            Ok(record) => blocking(move || Ok(ai::set_session(&p, &img, &id, &record.id)?)).await,
            Err(err) => {
                let msg = err.message.clone();
                let _ = blocking(move || Ok(ai::fail(&p, &img, &id, &msg)?)).await;
                Err(err)
            }
        };
        self.publish_parts(handle, &["pictures"]).await;
        out
    }

    /// A paid provider makes the job's pictures; they land as soon as they're back.
    async fn picture_ai_provider(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        image: &str,
        job: AiJob,
        files: AiFiles,
        session: Option<String>,
    ) {
        let project = handle.project();
        let result: Result<PicState, String> = async {
            let provider = generate::for_kind("image", Some(&job.by))
                .ok_or_else(|| format!("unknown maker {}", job.by))?;
            let (daemon, key_name) = (Arc::clone(self), provider.key());
            let key = blocking(move || Ok(daemon.keys.read(key_name)))
                .await
                .map_err(|e| e.message)?
                .map_err(|e| e.to_string())?
                .ok_or_else(|| {
                    format!("no {} key: add it in Settings · Agent", provider.label())
                })?;
            let settings = self.settings();
            let mut options = BTreeMap::new();
            let pick = &settings.media.image;
            if pick.provider == provider.id() && !pick.model.is_empty() {
                options.insert("model".to_owned(), pick.model.clone());
            }
            if matches!(job.tool, AiTool::RemoveBackground | AiTool::Subject) {
                options.insert("background".to_owned(), "transparent".to_owned());
            }
            let request = GenRequest {
                kind: "image".to_owned(),
                prompt: ai::prompt_for(&job),
                seconds: None,
                image: files.input.clone(),
                mask: files.mask.clone(),
                options,
            };
            let rates = settings.gen_rates;
            let mut made = Vec::new();
            let (mut usd, mut estimated) = (0.0, false);
            for _ in 0..job.count.max(1) {
                let (request, rates, key) = (request.clone(), rates.clone(), key.clone());
                let out = blocking(move || {
                    provider
                        .generate(&Curl, &key, &request, &rates)
                        .map_err(invalid)
                })
                .await;
                let out = match out {
                    Ok(o) => o,
                    // Keep what was made (and paid for) before a later one failed.
                    Err(_) if !made.is_empty() => break,
                    Err(e) => return Err(e.message),
                };
                if let Some(s) = &session {
                    self.report_spend(
                        &handle.id,
                        s,
                        Spend {
                            key: format!("pic:{image}:{}:{}", job.id, made.len()),
                            source: provider.id().to_owned(),
                            usd: out.charge.usd,
                            estimated: out.charge.estimated,
                            detail: format!(
                                "{} on {image}: {}",
                                job.tool.name(),
                                out.charge.detail
                            ),
                            file: None,
                        },
                    );
                }
                usd += out.charge.usd;
                estimated |= out.charge.estimated;
                made.push(out.bytes);
            }
            let (p, img, id) = (project.clone(), image.to_owned(), job.id.clone());
            blocking(move || Ok(ai::finish(&p, &img, &id, &made, Some(usd), estimated)?))
                .await
                .map_err(|e| e.message)
        }
        .await;
        if let Err(msg) = result {
            tracing::warn!(image, job = job.id, msg, "AI tool failed");
            let (p, img, id) = (project, image.to_owned(), job.id.clone());
            let _ = blocking(move || Ok(ai::fail(&p, &img, &id, &msg)?)).await;
        }
        self.publish_parts(handle, &["pictures"]).await;
    }

    /// The art agent's picture session settled: what it saved becomes layers.
    pub(crate) async fn after_picture_session(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        record: &SessionRecord,
    ) {
        let Some(image) = record
            .item
            .as_deref()
            .and_then(|i| i.strip_prefix(PIC_ITEM))
            .map(str::to_owned)
        else {
            return;
        };
        let (status, sid) = (record.status, record.id.clone());
        let usd = record.cost_known.then_some(record.cost);
        let p = handle.project();
        let _ = blocking(move || {
            let Some(job) = ai::by_session(&p, &image, &sid) else {
                return Ok(());
            };
            let made = !ai::outputs(&ai::dir_of(&p, &image, &job.id)?).is_empty();
            // A turn that ends asking something waits for the answer, unless it saved already.
            if status == SessionStatus::Waiting && !made {
                return Ok(());
            }
            if status.is_active() {
                return Ok(());
            }
            let _ = ai::finish_from_files(&p, &image, &job.id, usd);
            Ok(())
        })
        .await;
        self.publish_parts(handle, &["pictures"]).await;
    }

    pub(crate) async fn picture_render(
        self: &Arc<Self>,
        params: PictureRenderParams,
    ) -> RpcResult<PictureRendered> {
        let handle = self.project(&params.project)?;
        {
            // It must open (and be a picture) before the window is asked.
            let (h, image) = (Arc::clone(&handle), params.image.clone());
            blocking(move || Ok(picture::open(&h.project(), &image)?)).await?;
        }
        let scales: Vec<f64> = params
            .scales
            .clone()
            .unwrap_or_else(|| vec![1.0])
            .into_iter()
            .filter(|s| s.is_finite() && *s > 0.0 && *s <= 8.0)
            .collect();
        if let Some(f) = &params.format
            && !["png", "jpg", "webp"].contains(&f.as_str())
        {
            return Err(invalid(format!("{f}: export as png, jpg or webp")));
        }
        let id = format!("r{}", mosim_engine::util::now_ms());
        let (tx, rx) = oneshot::channel();
        handle.renders.asks.lock().expect("renders lock").insert(
            id.clone(),
            (
                RenderAsk {
                    id: id.clone(),
                    image: params.image.clone(),
                    save: params.save.unwrap_or(false),
                    name: params.name.clone().filter(|n| !n.trim().is_empty()),
                    scales: if scales.is_empty() { vec![1.0] } else { scales },
                    format: params.format.clone(),
                    sizes: params.sizes.clone().filter(|s| !s.is_empty()),
                },
                Some(tx),
            ),
        );
        self.publish_parts(&handle, &["pictures"]).await;
        let out = tokio::time::timeout(RENDER_WAIT, rx).await;
        handle
            .renders
            .asks
            .lock()
            .expect("renders lock")
            .remove(&id);
        self.publish_parts(&handle, &["pictures"]).await;
        match out {
            Ok(Ok(Ok(r))) => Ok(r),
            Ok(Ok(Err(e))) => Err(invalid(e)),
            Ok(Err(_)) | Err(_) => Err(invalid(
                "Mosim's window didn't draw the picture: it must be open (the picture needn't be)",
            )),
        }
    }

    pub(crate) async fn picture_rendered(
        self: &Arc<Self>,
        params: PictureRenderedParams,
    ) -> RpcResult<crate::api::Ack> {
        let handle = self.project(&params.project)?;
        let taken = {
            let mut asks = handle.renders.asks.lock().expect("renders lock");
            asks.get_mut(&params.id)
                .and_then(|(a, reply)| reply.take().map(|r| (a.clone(), r)))
        };
        // Another window drew it already.
        let Some((ask, reply)) = taken else {
            return Ok(crate::api::Ack { ok: false });
        };
        let result: Result<PictureRendered, String> = async {
            if let Some(e) = params.error.filter(|e| !e.is_empty()) {
                return Err(e);
            }
            let files = params
                .files
                .unwrap_or_default()
                .iter()
                .map(|f| Ok((f.name.clone(), decode(&f.data)?)))
                .collect::<Result<Vec<_>, crate::api::RpcError>>()
                .map_err(|e| e.message)?;
            let h = Arc::clone(&handle);
            let out = blocking(move || {
                let project = h.project();
                if ask.save {
                    let (_, png) = files.first().ok_or_else(|| invalid("nothing was drawn"))?;
                    let st = picture::save(&project, &ask.image, png, ask.name.as_deref(), "")?;
                    Ok(PictureRendered {
                        files: vec![st.image],
                    })
                } else {
                    Ok(PictureRendered {
                        files: picture::export(&project, &ask.image, &files)?,
                    })
                }
            })
            .await
            .map_err(|e| e.message)?;
            Ok(out)
        }
        .await;
        let ok = result.is_ok();
        let saved = result.as_ref().is_ok_and(|_| ask.save);
        let _ = reply.send(result);
        let parts: &[&str] = if saved {
            &["pictures", "studio", "art"]
        } else {
            &["pictures", "studio"]
        };
        self.publish_parts(&handle, parts).await;
        Ok(crate::api::Ack { ok })
    }

    pub(crate) async fn picture_formats(
        self: &Arc<Self>,
        _params: Empty,
    ) -> RpcResult<Vec<PictureFormat>> {
        blocking(|| Ok(formats::pictures())).await
    }

    pub(crate) async fn picture_create(
        self: &Arc<Self>,
        params: PictureCreateParams,
    ) -> RpcResult<PicState> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(picture::create(
                &handle.project(),
                params.format.as_deref(),
                params.template.as_deref(),
                params.name.as_deref(),
            )?)
        })
        .await?;
        if let Ok(handle) = self.project(&project) {
            self.publish_parts(&handle, &["studio"]).await;
        }
        Ok(out)
    }

    pub(crate) async fn picture_add(
        self: &Arc<Self>,
        params: PictureAddParams,
    ) -> RpcResult<PicState> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            let page = match params.copy.as_deref() {
                Some(image) => picture::NewPage::Copy { image },
                None => picture::NewPage::Fresh {
                    format: params.format.as_deref(),
                    template: params.template.as_deref(),
                },
            };
            Ok(picture::add(
                &handle.project(),
                &params.work,
                &page,
                params.name.as_deref(),
            )?)
        })
        .await?;
        if let Ok(handle) = self.project(&project) {
            self.publish_parts(&handle, &["studio"]).await;
        }
        Ok(out)
    }

    pub(crate) async fn picture_open(
        self: &Arc<Self>,
        params: PictureParams,
    ) -> RpcResult<PicState> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(picture::open(&handle.project(), &params.image)?)).await
    }

    pub(crate) async fn picture_apply(
        self: &Arc<Self>,
        params: PictureApplyParams,
    ) -> RpcResult<PicState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let out = blocking(move || {
            Ok(picture::apply_ops(
                &h.project(),
                &params.image,
                &params.ops,
                params.label.as_deref(),
            )?)
        })
        .await?;
        self.publish_parts(&handle, &["pictures"]).await;
        Ok(out)
    }

    pub(crate) async fn picture_undo(
        self: &Arc<Self>,
        params: PictureUndoParams,
    ) -> RpcResult<PicState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let out = blocking(move || {
            Ok(picture::undo(
                &h.project(),
                &params.image,
                params.redo.unwrap_or(false),
                params.steps.unwrap_or(1),
            )?)
        })
        .await?;
        self.publish_parts(&handle, &["pictures"]).await;
        Ok(out)
    }

    pub(crate) async fn picture_blobs(
        self: &Arc<Self>,
        params: PictureBlobsParams,
    ) -> RpcResult<Vec<String>> {
        let handle = self.project(&params.project)?;
        let pngs = params
            .data
            .iter()
            .map(|d| decode(d))
            .collect::<Result<Vec<_>, _>>()?;
        blocking(move || Ok(picture::put_blobs(&handle.project(), &params.image, &pngs)?)).await
    }

    pub(crate) async fn picture_save(
        self: &Arc<Self>,
        params: PictureSaveParams,
    ) -> RpcResult<PicState> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let png = decode(&params.data)?;
        let out = blocking(move || {
            Ok(picture::save(
                &handle.project(),
                &params.image,
                &png,
                params.name.as_deref(),
                params.note.as_deref().unwrap_or_default(),
            )?)
        })
        .await?;
        if let Ok(handle) = self.project(&project) {
            let part = if out.image.starts_with(".mosim/art/") {
                "art".to_owned()
            } else if let Some(rest) = out.image.strip_prefix(".mosim/characters/") {
                format!("anim/{}", rest.split('/').next().unwrap_or_default())
            } else {
                "studio".to_owned()
            };
            self.publish_parts(&handle, &[part.as_str(), "pictures"])
                .await;
        }
        Ok(out)
    }

    pub(crate) async fn picture_export(
        self: &Arc<Self>,
        params: PictureExportParams,
    ) -> RpcResult<Vec<String>> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let files = params
            .files
            .iter()
            .map(|f| Ok((f.name.clone(), decode(&f.data)?)))
            .collect::<Result<Vec<_>, crate::api::RpcError>>()?;
        let out = blocking(move || Ok(picture::export(&handle.project(), &params.image, &files)?))
            .await?;
        if let Ok(handle) = self.project(&project) {
            self.publish_parts(&handle, &["studio"]).await;
        }
        Ok(out)
    }
}
