//! Reskin (doc 28): what's in the game's skin, new skins decided step by step (the style, then
//! one part at a time) with their Before shots, the release that builds one, and the skin check.
//! Decisions are the user's.

use std::sync::Arc;

use mosim_engine::releases::Release;
use mosim_engine::sessions::SessionRecord;
use mosim_engine::skins::seen::GameSeen;
use mosim_engine::skins::{self, NewSkin, Skin, SkinChange, SkinInventory, SkinIssue, SkinTarget};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, RpcResult};
use crate::api::{ItemIdParams, ProjectRef, ReleaseIdParams};

/// `skin.create`: a new skin on this game or on a copy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinCreateParams {
    pub project: String,
    pub skin: NewSkin,
}

/// What `skin.create` made: the skin, and for a copy, the copy's folder (open it to go on).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinCreated {
    pub skin: Skin,
    pub root: Option<String>,
}

/// `skin.keep` (leave a part as it is, or open it again) and `skin.decide` (decide a step, or
/// take it back).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinStepParams {
    pub project: String,
    pub id: String,
    /// A step: `style`, `world`, `characters`, `feel`…
    pub step: String,
    pub on: bool,
}

/// `skin.note`: what was decided for a step, in words, and Pace's preset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct SkinNoteParams {
    pub project: String,
    pub id: String,
    pub step: String,
    pub note: String,
    #[serde(default)]
    pub preset: Option<String>,
}

/// `skin.release`: finish the skin, with what the user adds for the planner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct SkinReleaseParams {
    pub project: String,
    pub id: String,
    /// Written into `skin.md` (Notes) before the plan starts.
    #[serde(default)]
    pub notes: Option<String>,
}

/// `skin.pick`: a picture (an art result) or a sound the user picked for a step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct SkinPickParams {
    pub project: String,
    pub id: String,
    pub step: String,
    /// Project-relative picture or sound.
    pub file: String,
    /// The file name it gets (`home`, `fox`); the file's own when unset.
    #[serde(default)]
    pub name: Option<String>,
}

/// `skin.unpick`: a pick taken back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinUnpickParams {
    pub project: String,
    pub id: String,
    pub file: String,
}

/// `skin.change`: what a skin does to things the player sees.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinChangeParams {
    pub project: String,
    pub id: String,
    /// What the player sees (`skin.seen` ids).
    pub items: Vec<String>,
    pub change: SkinChange,
}

impl Daemon {
    async fn skins_changed(self: &Arc<Self>, project: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &["skins"]).await;
        }
    }

    pub(crate) async fn skin_inventory(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<SkinInventory> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let index = handle.index.lock().expect("index lock poisoned");
            Ok(skins::inventory(&handle.project(), &index)?)
        })
        .await
    }

    /// What the player sees, by section.
    pub(crate) async fn skin_seen(self: &Arc<Self>, params: ProjectRef) -> RpcResult<GameSeen> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let index = handle.index.lock().expect("index lock poisoned");
            Ok(skins::seen::seen(&handle.project(), &index)?)
        })
        .await
    }

    pub(crate) async fn skin_change(self: &Arc<Self>, params: SkinChangeParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || {
            Ok(skins::set_changes(
                &handle.project(),
                &params.id,
                &params.items,
                params.change,
            )?)
        })
        .await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    pub(crate) async fn skin_create(
        self: &Arc<Self>,
        params: SkinCreateParams,
    ) -> RpcResult<SkinCreated> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let out = blocking(move || {
            let p = handle.project();
            Ok(match params.skin.target {
                SkinTarget::This => SkinCreated {
                    skin: skins::create(&p, &params.skin)?,
                    root: None,
                },
                SkinTarget::Copy => {
                    let (root, skin) = skins::create_copy(&p, &params.skin)?;
                    SkinCreated {
                        skin,
                        root: Some(root.display().to_string()),
                    }
                }
            })
        })
        .await?;
        self.skins_changed(&project).await;
        Ok(out)
    }

    /// Takes the Before: the image, word and palette list, and a shot of every screen and
    /// Scenario (when the game's dev server runs).
    pub(crate) async fn skin_before(self: &Arc<Self>, params: ItemIdParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || {
            let p = handle.project();
            // The index lock is held only while the lists are read, not while shooting.
            let (before, refs) = {
                let index = handle.index.lock().expect("index lock poisoned");
                skins::prepare_before(&p, &index)?
            };
            Ok(skins::shoot_before(&p, &params.id, before, &refs)?)
        })
        .await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    pub(crate) async fn skin_keep(self: &Arc<Self>, params: SkinStepParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || {
            Ok(skins::keep_card(
                &handle.project(),
                &params.id,
                &params.step,
                params.on,
            )?)
        })
        .await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    pub(crate) async fn skin_note(self: &Arc<Self>, params: SkinNoteParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || {
            Ok(skins::save_note(
                &handle.project(),
                &params.id,
                &params.step,
                &params.note,
                params.preset.as_deref(),
            )?)
        })
        .await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    pub(crate) async fn skin_decide(self: &Arc<Self>, params: SkinStepParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || {
            Ok(skins::decide(
                &handle.project(),
                &params.id,
                &params.step,
                params.on,
            )?)
        })
        .await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    pub(crate) async fn skin_pick(self: &Arc<Self>, params: SkinPickParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || {
            Ok(skins::pick(
                &handle.project(),
                &params.id,
                &params.step,
                &params.file,
                params.name.as_deref(),
            )?)
        })
        .await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    pub(crate) async fn skin_unpick(self: &Arc<Self>, params: SkinUnpickParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin =
            blocking(move || Ok(skins::unpick(&handle.project(), &params.id, &params.file)?))
                .await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    pub(crate) async fn skin_approve(self: &Arc<Self>, params: ItemIdParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || Ok(skins::approve(&handle.project(), &params.id)?)).await?;
        self.skins_changed(&project).await;
        Ok(skin)
    }

    /// Make the reskin: the user's notes into the skin, the skin's release, the options that
    /// weren't picked cleared, then its Plan session.
    pub(crate) async fn skin_release(
        self: &Arc<Self>,
        params: SkinReleaseParams,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let release: Release = blocking(move || {
            let project = handle.project();
            if let Some(notes) = &params.notes {
                skins::save_notes(&project, &params.id, notes)?;
            }
            let release = skins::make_release(&project, &params.id)?;
            skins::clear_options(&project, &params.id)?;
            Ok(release)
        })
        .await?;
        if let Ok(handle) = self.project(&project) {
            self.publish_parts(&handle, &["skins", "art"]).await;
        }
        self.releases_changed(&project).await;
        self.release_plan(ReleaseIdParams {
            project,
            id: release.id,
        })
        .await
    }

    pub(crate) async fn skin_check(
        self: &Arc<Self>,
        params: ItemIdParams,
    ) -> RpcResult<Vec<SkinIssue>> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let index = handle.index.lock().expect("index lock poisoned");
            Ok(skins::check(&handle.project(), &index, &params.id)?)
        })
        .await
    }

    /// The skin's look becomes the game's Direction look (on ship).
    pub(crate) async fn skin_adopt(self: &Arc<Self>, params: ItemIdParams) -> RpcResult<Skin> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let skin = blocking(move || Ok(skins::adopt_look(&handle.project(), &params.id)?)).await?;
        if let Ok(handle) = self.project(&project) {
            self.publish_parts(&handle, &["skins", "direction"]).await;
        }
        Ok(skin)
    }

    /// A shipped release that built a skin on a copy: its look becomes the copy's (on this
    /// game the user confirms in the Reskin tab).
    pub(crate) async fn skin_shipped(self: &Arc<Self>, project: &str, release: &Release) {
        let Some(id) = release.skin.clone() else {
            return;
        };
        let Ok(handle) = self.project(project) else {
            return;
        };
        let adopted = blocking(move || {
            let p = handle.project();
            let skin = skins::get(&p, &id)?;
            if skin.target == SkinTarget::Copy && skin.status != skins::SkinStatus::Shipped {
                skins::adopt_look(&p, &id)?;
            }
            Ok(())
        })
        .await;
        if let Err(err) = adopted {
            tracing::warn!(err = err.message, "could not adopt the skin's look");
        }
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &["skins", "direction"]).await;
        }
    }
}
