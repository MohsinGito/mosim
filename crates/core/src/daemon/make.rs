//! Make tab handlers (doc 08): art requests, characters, studio projects and the UI gallery's
//! background renders.

use std::sync::Arc;

use mosim_engine::art::{self, ArtRequest};
use mosim_engine::brief::BriefRequest;
use mosim_engine::characters::{self, CharacterEntry};
use mosim_engine::sessions::SessionRecord;
use mosim_engine::sheets::{self, SheetView};
use mosim_engine::studio::edit::{self as studio_edit, EditSource, EditState, EditSummary};
use mosim_engine::studio::{self, MediaIndexView, StudioProject};
use mosim_engine::thumbs;

use super::handlers::blocking;
use super::sessions::SessionSpec;
use super::{Daemon, ProjectHandle, RpcResult};
use crate::api::{
    Ack, ArtChangeParams, ArtCreateParams, ArtImageParams, CharacterCreateParams,
    CharacterSaveParams, FileParams, ItemIdParams, ProjectRef, SessionReplyParams,
    StudioDeleteParams, StudioEditApplyParams, StudioEditCreateParams, StudioEditParams,
    StudioEditUndoParams, StudioRecordSettingsParams, StudioRenameParams, StudioSaveReplayParams,
    ThumbsRenderParams,
};

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    super::rpc_error(crate::api::RpcErrorCode::Invalid, msg)
}

impl Daemon {
    /// Tells the UI Studio's files changed (an import landed).
    pub async fn publish_studio(self: &Arc<Self>, project: &str) {
        self.publish_part(project, "studio").await;
    }

    async fn publish_part(self: &Arc<Self>, project: &str, part: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &[part]).await;
        }
    }

    pub(crate) async fn art_create(
        self: &Arc<Self>,
        params: ArtCreateParams,
    ) -> RpcResult<ArtRequest> {
        let handle = self.project(&params.project)?;
        let out = blocking(move || Ok(art::create(&handle.project(), &params.request)?)).await?;
        self.publish_part(&params.project, "art").await;
        Ok(out)
    }

    pub(crate) async fn art_change(
        self: &Arc<Self>,
        params: ArtChangeParams,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(&params.project)?;
        let go_on = match &params.session {
            Some(sid) => {
                let r = self.session_record(&params.project, &handle, sid)?;
                (r.section == "art" && r.item.as_ref() == Some(&params.id)).then(|| sid.clone())
            }
            None => None,
        };
        let (id, image, change) = (params.id.clone(), params.image.clone(), params.change);
        let h = Arc::clone(&handle);
        let out = blocking(move || Ok(art::change(&h.project(), &id, image.as_deref(), &change)?))
            .await?;
        if let Some(sid) = go_on {
            let (p, id) = (handle.project(), params.id.clone());
            blocking(move || Ok(art::set_status(&p, &id, "queued")?)).await?;
            self.publish_part(&params.project, "art").await;
            return self
                .session_reply(SessionReplyParams {
                    project: params.project,
                    id: sid,
                    text: out.task,
                    mentions: Vec::new(),
                    context: None,
                })
                .await;
        }
        let spec = SessionSpec {
            request: BriefRequest {
                section: "art".to_owned(),
                job: "change".to_owned(),
                targets: out.request.slot.r#for.clone().into_iter().collect(),
                task: out.task,
                attachments: out.attachments,
                ..BriefRequest::default()
            },
            title: params
                .title
                .filter(|t| !t.trim().is_empty())
                .or_else(|| Some(format!("Art · {}", out.request.title))),
            item: Some(params.id.clone()),
            ..SessionSpec::default()
        };
        let started = Box::pin(self.start_session(&params.project, spec)).await;
        if started.is_err() {
            let (p, id) = (handle.project(), params.id);
            let _ = blocking(move || Ok(art::set_status(&p, &id, "failed")?)).await;
            self.publish_part(&params.project, "art").await;
        }
        started
    }

    /// The game's packed sprite sheets, for the Art tab to show under their kind.
    pub(crate) async fn art_sheets(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<Vec<SheetView>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(sheets::views(&handle.project()))).await
    }

    pub(crate) async fn art_image_delete(
        self: &Arc<Self>,
        params: ArtImageParams,
    ) -> RpcResult<ArtRequest> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(art::delete_image(
                &handle.project(),
                &params.id,
                &params.image,
            )?)
        })
        .await?;
        self.publish_part(&project, "art").await;
        Ok(out)
    }

    pub(crate) async fn character_create(
        self: &Arc<Self>,
        params: CharacterCreateParams,
    ) -> RpcResult<CharacterEntry> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(characters::create(
                &handle.project(),
                &params.id,
                &params.dim,
                &params.source,
            )?)
        })
        .await?;
        self.publish_part(&project, "characters").await;
        Ok(out)
    }

    pub(crate) async fn character_save(
        self: &Arc<Self>,
        params: CharacterSaveParams,
    ) -> RpcResult<CharacterEntry> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(characters::save(
                &handle.project(),
                &params.id,
                &params.data,
            )?)
        })
        .await?;
        self.publish_part(&project, "characters").await;
        Ok(out)
    }

    pub(crate) async fn character_register(
        self: &Arc<Self>,
        params: ItemIdParams,
    ) -> RpcResult<CharacterEntry> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out =
            blocking(move || Ok(characters::register(&handle.project(), &params.id)?)).await?;
        self.publish_part(&project, "characters").await;
        Ok(out)
    }

    pub(crate) async fn character_unregister(
        self: &Arc<Self>,
        params: ItemIdParams,
    ) -> RpcResult<CharacterEntry> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out =
            blocking(move || Ok(characters::unregister(&handle.project(), &params.id)?)).await?;
        self.publish_part(&project, "characters").await;
        Ok(out)
    }

    pub(crate) async fn studio_delete(
        self: &Arc<Self>,
        params: StudioDeleteParams,
    ) -> RpcResult<StudioProject> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(studio::delete_media(
                &handle.project(),
                &params.id,
                &params.paths,
            )?)
        })
        .await?;
        // An exported video deleted here is gone from its edit's exports too.
        self.publish_part(&project, "studio").await;
        self.publish_part(&project, "studioExports").await;
        Ok(out)
    }

    /// Deletes a design's work: its pictures, their documents and the files they exported.
    pub(crate) async fn studio_delete_work(
        self: &Arc<Self>,
        params: ItemIdParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        blocking(move || {
            Ok(mosim_engine::picture::delete_work(
                &handle.project(),
                &params.id,
            )?)
        })
        .await?;
        self.publish_part(&project, "studio").await;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn studio_record_settings(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<studio::RecordSettings> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(studio::record_settings(&handle.project()))).await
    }

    pub(crate) async fn studio_set_record_settings(
        self: &Arc<Self>,
        params: StudioRecordSettingsParams,
    ) -> RpcResult<studio::RecordSettings> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(studio::set_record_settings(
                &handle.project(),
                params.settings,
            )?)
        })
        .await?;
        self.publish_part(&project, "studio").await;
        Ok(out)
    }

    pub(crate) async fn studio_rename(
        self: &Arc<Self>,
        params: StudioRenameParams,
    ) -> RpcResult<String> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(studio::rename_media(
                &handle.project(),
                &params.path,
                &params.name,
            )?)
        })
        .await?;
        self.publish_part(&project, "studio").await;
        Ok(out)
    }

    /// Where each encoded sample of a Studio video or sound sits, for the editor's decoder.
    pub(crate) async fn studio_media_index(
        self: &Arc<Self>,
        params: FileParams,
    ) -> RpcResult<MediaIndexView> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok((*studio::media_index(&handle.project(), &params.path)?).clone())).await
    }

    /// A Studio file's sound analysis (peaks, loudness, beats), worked out once and cached.
    pub(crate) async fn studio_media_analysis(
        self: &Arc<Self>,
        params: FileParams,
    ) -> RpcResult<mosim_engine::studio::analysis::MediaAnalysis> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            Ok(mosim_engine::studio::analysis::analyze(
                &handle.project(),
                &params.path,
            )?)
        })
        .await
    }

    /// A Studio file's cache key and the index of its proxy or reversed copy, if made.
    pub(crate) async fn studio_derived(
        self: &Arc<Self>,
        params: crate::api::StudioDerivedParams,
    ) -> RpcResult<mosim_engine::studio::analysis::DerivedView> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            Ok(mosim_engine::studio::analysis::derived(
                &handle.project(),
                &params.path,
                &params.kind,
            )?)
        })
        .await
    }

    pub(crate) async fn studio_edits(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<Vec<EditSummary>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(studio_edit::list(&handle.project()))).await
    }

    pub(crate) async fn studio_edit(
        self: &Arc<Self>,
        params: StudioEditParams,
    ) -> RpcResult<EditState> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(studio_edit::open(&handle.project(), &params.id)?)).await
    }

    pub(crate) async fn studio_edit_create(
        self: &Arc<Self>,
        params: StudioEditCreateParams,
    ) -> RpcResult<EditState> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            let project = handle.project();
            let st = studio_edit::create(
                &project,
                &params.name,
                &params.media,
                params.format.as_deref(),
            )?;
            if params.keep == Some(true) {
                studio_edit::keep(&project, &st.id)?;
            }
            Ok(st)
        })
        .await?;
        self.publish_part(&project, "studioEdits").await;
        Ok(out)
    }

    pub(crate) async fn studio_edit_apply(
        self: &Arc<Self>,
        params: StudioEditApplyParams,
    ) -> RpcResult<EditState> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(studio_edit::apply_ops(
                &handle.project(),
                &params.id,
                &params.ops,
            )?)
        })
        .await?;
        self.publish_part(&project, "studioEdits").await;
        Ok(out)
    }

    pub(crate) async fn studio_edit_undo(
        self: &Arc<Self>,
        params: StudioEditUndoParams,
    ) -> RpcResult<EditState> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            Ok(studio_edit::undo(
                &handle.project(),
                &params.id,
                params.redo.unwrap_or(false),
            )?)
        })
        .await?;
        self.publish_part(&project, "studioEdits").await;
        Ok(out)
    }

    /// A Studio file as a clip source (exact length), for adding it to an edit.
    pub(crate) async fn studio_edit_source(
        self: &Arc<Self>,
        params: FileParams,
    ) -> RpcResult<EditSource> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(studio_edit::source(&handle.project(), &params.path)?)).await
    }

    pub(crate) async fn studio_edit_delete(
        self: &Arc<Self>,
        params: StudioEditParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        blocking(move || Ok(studio_edit::delete(&handle.project(), &params.id)?)).await?;
        self.publish_part(&project, "studioEdits").await;
        Ok(Ack { ok: true })
    }

    /// Saves what the game's replay buffer holds as a clip; returns its project path.
    pub(crate) async fn studio_save_replay(
        self: &Arc<Self>,
        params: StudioSaveReplayParams,
    ) -> RpcResult<String> {
        let handle = self.project(&params.project)?;
        let tx = handle
            .links
            .recorder(&params.session)
            .ok_or_else(|| invalid("the game isn't recording: open it in Play first"))?;
        let (reply, answer) = tokio::sync::oneshot::channel();
        tx.send(super::recorder::SinkCmd::SaveReplay {
            name: params.name,
            reply,
        })
        .await
        .map_err(|_| invalid("the game's recorder closed"))?;
        let path = answer
            .await
            .map_err(|_| invalid("the game's recorder closed"))?
            .map_err(invalid)?;
        self.publish_part(&params.project, "studio").await;
        Ok(path)
    }

    /// Starts a background render of UI thumbnails; the `thumbs` topic reports progress.
    pub(crate) async fn ui_thumbs_render(
        self: &Arc<Self>,
        params: ThumbsRenderParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        self.render_thumbs(&handle, params.layouts, params.devices)
            .await;
        Ok(Ack { ok: true })
    }

    /// Renders thumbnails in the background. A request made while one runs is queued (merged).
    pub(crate) async fn render_thumbs(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        layouts: Vec<String>,
        devices: Vec<String>,
    ) {
        {
            let mut run = handle.thumbs.lock().expect("thumbs lock poisoned");
            if run.rendering {
                // The running render already covers it.
                if let Some((l, d)) = &run.current {
                    // "All" means every layout, not actor or scene stages.
                    let all = l.is_empty() && layouts.iter().all(|x| !x.contains('~'));
                    let covers = (all || layouts.iter().all(|x| l.contains(x)))
                        && devices.iter().all(|x| d.contains(x))
                        && !devices.is_empty();
                    if covers {
                        return;
                    }
                }
                run.pending = Some(match run.pending.take() {
                    None => (layouts, devices),
                    Some((mut l, mut d)) => {
                        // An empty list means "all": keep it.
                        if l.is_empty() || layouts.is_empty() {
                            l.clear();
                        } else {
                            l.extend(layouts);
                        }
                        d.extend(devices);
                        l.sort();
                        l.dedup();
                        d.sort();
                        d.dedup();
                        (l, d)
                    }
                });
                return;
            }
            run.rendering = true;
            run.current = Some((layouts.clone(), devices.clone()));
            run.error = None;
        }
        self.publish_parts(handle, &["thumbs"]).await;
        let daemon = Arc::clone(self);
        let handle = Arc::clone(handle);
        tokio::spawn(async move {
            let mut next = Some((layouts, devices));
            while let Some((layouts, devices)) = next.take() {
                handle.thumbs.lock().expect("thumbs lock poisoned").current =
                    Some((layouts.clone(), devices.clone()));
                let h = Arc::clone(&handle);
                let result = blocking(move || {
                    let project = h.project();
                    let plan = {
                        let index = h.index.lock().expect("index lock poisoned");
                        thumbs::plan(&index, &layouts)?
                    };
                    Ok(thumbs::render(&project, &plan, &devices)?)
                })
                .await;
                {
                    let mut run = handle.thumbs.lock().expect("thumbs lock poisoned");
                    run.error = match result {
                        Ok(state) => state.error,
                        Err(err) => Some(err.message),
                    };
                    next = run.pending.take();
                    run.rendering = next.is_some();
                    if next.is_none() {
                        run.current = None;
                    }
                }
                daemon.publish_parts(&handle, &["thumbs"]).await;
            }
        });
    }
}
