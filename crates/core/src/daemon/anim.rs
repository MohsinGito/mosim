//! Rigged characters (doc 19): topic `project/<id>/anim/<character>` (body, moves, parts) and
//! the RPCs that create a rig, save its body and moves, add part images, render, check and
//! bake it. Also the animation library and the decoded reference rigs (study only). A registered
//! rig is re-baked shortly after its files change, so the game always plays the latest moves.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use base64::Engine as _;
use mosim_engine::anim::{self, AnimState, Library, ReferenceRig};
use mosim_engine::anim_tool::{self};
use mosim_engine::characters::{self, CharacterEntry};
use mosim_engine::demos::{self, Demo};
use mosim_engine::scene::{self, Scene};
use mosim_index::Usage;
use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, ProjectHandle, RpcResult, rpc_error};
use crate::api::{Ack, Empty, ProjectRef, RpcErrorCode};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimCreateParams {
    pub project: String,
    pub id: String,
    /// Body template: humanoid, quadruped, flyer, serpent, blob or prop.
    pub template: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Animation tab group: character, prop, ui or fx (default: from the template).
    #[ts(optional)]
    #[serde(default, rename = "use", skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimFromArtParams {
    pub project: String,
    /// The character to animate it as (made when new).
    pub id: String,
    /// Project path of the picture (`.mosim/art/<id>/results/v2/hero.png`).
    pub image: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimBodySaveParams {
    pub project: String,
    pub id: String,
    #[ts(type = "import(\"./serde_json/JsonValue\").JsonValue")]
    pub body: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimMoveSaveParams {
    pub project: String,
    pub id: String,
    pub name: String,
    #[ts(type = "import(\"./serde_json/JsonValue\").JsonValue")]
    pub data: Value,
    /// The move's name before, when renaming it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimMoveParams {
    pub project: String,
    pub id: String,
    pub name: String,
}

/// What deleting a character (or one of its moves) would break.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CharacterUsageParams {
    pub project: String,
    pub id: String,
    /// One move: only the places that play it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#move: Option<String>,
}

/// Whether the game loads the character, and the content that uses it (or plays the move).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CharacterUsage {
    pub registered: bool,
    pub usages: Vec<Usage>,
}

/// One dropped part image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimPartUpload {
    /// File name (`hand_f--fist.png`).
    pub name: String,
    /// PNG bytes, base64.
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimPartsAddParams {
    pub project: String,
    pub id: String,
    /// Upload into an outfit's folder (`parts/<outfit>/`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outfit: Option<String>,
    pub files: Vec<AnimPartUpload>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DemoAddParams {
    pub project: String,
    /// The demo's id (`heroine`).
    pub demo: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimIdParams {
    pub project: String,
    pub id: String,
}

/// How long a registered rig's files must be quiet before it is re-baked.
const REBAKE_AFTER: Duration = Duration::from_millis(1500);

/// The latest change per `<project>|<character>`; a bake runs only if it is still the latest.
fn pending() -> &'static Mutex<HashMap<String, u64>> {
    static PENDING: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A character's `rig/` folder holds the agent's working files (film frames, cut-outs, asks):
/// nothing the Animation tab or the game reads, and an agent writes hundreds of them, so they
/// don't refresh the character.
pub(crate) fn rig_work(rel: &str) -> bool {
    rel.strip_prefix(".mosim/characters/")
        .and_then(|r| r.split_once('/'))
        .is_some_and(|(_, rest)| rest.starts_with("rig/"))
}

/// Characters whose authoring folder (`.mosim/characters/<id>/`) these paths touch.
pub(crate) fn authored_ids(rels: &[String]) -> Vec<String> {
    let mut ids: Vec<String> = rels
        .iter()
        .filter(|rel| !rig_work(rel))
        .filter_map(|rel| rel.strip_prefix(".mosim/characters/")?.split_once('/'))
        .map(|(id, _)| id.to_owned())
        .filter(|id| mosim_project::content::is_valid_id(id))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

/// Characters whose scene (`scene.json` or a drawn piece) or rig parts these paths touch: a part
/// redrawn in place goes back into the scene.
pub(crate) fn scene_ids(rels: &[String]) -> Vec<String> {
    let mut ids: Vec<String> = rels
        .iter()
        .filter_map(|rel| rel.strip_prefix(".mosim/characters/")?.split_once('/'))
        .filter(|(_, rest)| {
            *rest == "scene.json"
                || rest.starts_with("scene/pieces/")
                || rest
                    .strip_prefix("parts/")
                    .is_some_and(|f| !f.contains('/'))
        })
        .map(|(id, _)| id.to_owned())
        .filter(|id| mosim_project::content::is_valid_id(id))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

const APPLY_AFTER: Duration = Duration::from_millis(600);

/// Applies the scenes among `ids` to their rigs (`parts/` and the body's pieces) once they have
/// been quiet a moment, so the Scene tab's edits and the agent's writes reach the rig.
pub(crate) fn schedule_scene_apply(handle: &Arc<ProjectHandle>, ids: Vec<String>) {
    for id in ids {
        let key = format!("scene|{}|{id}", handle.id);
        let ticket = {
            let Ok(mut map) = pending().lock() else {
                continue;
            };
            let t = map.entry(key.clone()).or_insert(0);
            *t += 1;
            *t
        };
        let h = Arc::clone(handle);
        tokio::spawn(async move {
            tokio::time::sleep(APPLY_AFTER).await;
            let latest = pending().lock().ok().and_then(|m| m.get(&key).copied());
            if latest != Some(ticket) {
                return;
            }
            let character = id.clone();
            let done = tokio::task::spawn_blocking(move || {
                anim_tool::scene_apply(&h.project(), &character)
            })
            .await;
            match done {
                Ok(Ok(a)) => {
                    tracing::debug!(character = id, written = a.written.len(), "applied scene");
                }
                Ok(Err(e)) => tracing::warn!(character = id, error = %e, "applying scene failed"),
                Err(e) => tracing::warn!(character = id, error = %e, "scene apply task panicked"),
            }
        });
    }
}

/// Topic parts for the characters whose folder these project-relative paths touch.
pub(crate) fn anim_parts(rels: &[String], content: &str) -> Vec<String> {
    let shipped = format!("{content}/characters/");
    let mut ids: Vec<String> = rels
        .iter()
        .filter(|rel| !rig_work(rel))
        .filter_map(|rel| {
            if let Some(rest) = rel.strip_prefix(".mosim/characters/") {
                rest.split_once('/').map(|(id, _)| id.to_owned())
            } else if let Some(f) = rel.strip_prefix(&shipped) {
                f.strip_suffix(".character.json").map(str::to_owned)
            } else {
                // A game's own copy of a rig (doc 29), wherever the game keeps it.
                mosim_project::classify_owned(rel)
                    .filter(|f| f.kind == mosim_project::ContentKind::Rig)
                    .and_then(|f| f.id)
            }
        })
        .filter(|id| mosim_project::content::is_valid_id(id))
        .collect();
    ids.sort();
    ids.dedup();
    ids.into_iter().map(|id| format!("anim/{id}")).collect()
}

/// Re-bakes the registered rigs among `ids` once their files have been quiet a moment, when the
/// game's copy is behind its sources. A copy changed in the game is left for the user to decide.
pub(crate) fn schedule_rebake(handle: &Arc<ProjectHandle>, ids: Vec<String>) {
    for id in ids {
        let project = handle.project();
        let dir = project.meta_dir().join("characters").join(&id);
        if !dir.join("body.json").is_file() {
            continue;
        }
        let key = format!("{}|{id}", handle.id);
        let ticket = {
            let Ok(mut map) = pending().lock() else {
                continue;
            };
            let t = map.entry(key.clone()).or_insert(0);
            *t += 1;
            *t
        };
        let h = Arc::clone(handle);
        tokio::spawn(async move {
            tokio::time::sleep(REBAKE_AFTER).await;
            let latest = pending().lock().ok().and_then(|m| m.get(&key).copied());
            if latest != Some(ticket) {
                return;
            }
            let character = id.clone();
            let done = tokio::task::spawn_blocking(move || {
                let project = h.project();
                // Looking for the game's copy reads its source folders: not on the async thread.
                if !mosim_engine::characters::is_registered(&project, &character) {
                    return Ok(None);
                }
                match mosim_engine::characters::game_copy(&project, &character) {
                    Some(mosim_engine::game_rig::GameCopy::Behind) => {
                        anim_tool::bake(&project, &character).map(Some)
                    }
                    _ => Ok(None),
                }
            })
            .await;
            match done {
                Ok(Ok(Some(b))) => {
                    tracing::debug!(character = id, bytes = b.bytes, "re-baked rig");
                }
                Ok(Ok(None)) => {}
                Ok(Err(e)) => {
                    tracing::warn!(character = id, error = %e, "re-baking rig failed");
                }
                Err(e) => {
                    tracing::warn!(character = id, error = %e, "re-bake task panicked");
                }
            }
        });
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimSceneSaveParams {
    pub project: String,
    pub id: String,
    pub scene: Scene,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimPieceImageParams {
    pub project: String,
    pub id: String,
    pub piece: String,
    /// The edited PNG, base64.
    pub data: String,
}

impl Daemon {
    async fn publish_anim(self: &Arc<Self>, handle: &Arc<ProjectHandle>, id: &str) {
        let part = format!("anim/{id}");
        self.publish_parts(handle, &[part.as_str(), "characters"])
            .await;
    }

    pub(crate) async fn anim_create(
        self: &Arc<Self>,
        params: AnimCreateParams,
    ) -> RpcResult<CharacterEntry> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let out = blocking(move || {
            Ok(anim::create(
                &h.project(),
                &params.id,
                &params.template,
                params.name.as_deref(),
                params.group.as_deref(),
            )?)
        })
        .await?;
        self.publish_anim(&handle, &id).await;
        Ok(out)
    }

    pub(crate) async fn anim_from_art(
        self: &Arc<Self>,
        params: AnimFromArtParams,
    ) -> RpcResult<CharacterEntry> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let out =
            blocking(move || Ok(anim::from_art(&h.project(), &params.id, &params.image)?)).await?;
        self.publish_anim(&handle, &id).await;
        Ok(out)
    }

    pub(crate) async fn anim_body_save(
        self: &Arc<Self>,
        params: AnimBodySaveParams,
    ) -> RpcResult<AnimState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let out =
            blocking(move || Ok(anim::save_body(&h.project(), &params.id, &params.body)?)).await?;
        self.publish_anim(&handle, &id).await;
        Ok(out)
    }

    /// The body with fresh meshes for its bendy pieces (Rust builder, doc 19, engine split), not saved.
    pub(crate) async fn anim_body_remesh(
        self: &Arc<Self>,
        params: AnimBodySaveParams,
    ) -> RpcResult<Value> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        blocking(move || Ok(anim::remesh_body(&h.project(), &params.id, &params.body)?)).await
    }

    pub(crate) async fn anim_move_save(
        self: &Arc<Self>,
        params: AnimMoveSaveParams,
    ) -> RpcResult<AnimState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let out = blocking(move || {
            Ok(anim::save_move(
                &h.project(),
                &params.id,
                &params.name,
                &params.data,
                params.previous.as_deref(),
            )?)
        })
        .await?;
        self.publish_anim(&handle, &id).await;
        Ok(out)
    }

    pub(crate) async fn anim_move_delete(
        self: &Arc<Self>,
        params: AnimMoveParams,
    ) -> RpcResult<AnimState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let out = blocking(move || Ok(anim::delete_move(&h.project(), &params.id, &params.name)?))
            .await?;
        self.publish_anim(&handle, &id).await;
        Ok(out)
    }

    /// Whether the game loads a character and which actors or scenes use it (or play one move),
    /// so the UI can warn before deleting it.
    pub(crate) async fn character_usage(
        self: &Arc<Self>,
        params: CharacterUsageParams,
    ) -> RpcResult<CharacterUsage> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let mut usages = handle
                .index
                .lock()
                .expect("index lock poisoned")
                .uses(&format!("character:{}", params.id))?;
            if let Some(name) = &params.r#move {
                usages.retain(|u| {
                    fsutil::read_json::<Value>(&project.root().join(&u.path))
                        .is_ok_and(|json| characters::plays_clip(&json, &params.id, name))
                });
            }
            Ok(CharacterUsage {
                registered: characters::is_registered(&project, &params.id),
                usages,
            })
        })
        .await
    }

    pub(crate) async fn character_delete(self: &Arc<Self>, params: AnimIdParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        blocking(move || Ok(characters::delete(&h.project(), &params.id)?)).await?;
        self.publish_anim(&handle, &id).await;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn anim_parts_add(
        self: &Arc<Self>,
        params: AnimPartsAddParams,
    ) -> RpcResult<AnimState> {
        let handle = self.project(&params.project)?;
        let mut files = Vec::with_capacity(params.files.len());
        for f in params.files {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(f.data.as_bytes())
                .map_err(|e| {
                    rpc_error(
                        RpcErrorCode::Invalid,
                        format!("{}: not base64 ({e})", f.name),
                    )
                })?;
            files.push((f.name, bytes));
        }
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let out = blocking(move || {
            Ok(anim::add_parts(
                &h.project(),
                &params.id,
                params.outfit.as_deref(),
                files,
            )?)
        })
        .await?;
        self.publish_anim(&handle, &id).await;
        Ok(out)
    }

    /// Saves the Scene tab's edits and applies them to the rig right away, so the other tabs show
    /// them at once (the watcher's later apply finds nothing left to do).
    pub(crate) async fn anim_scene_save(
        self: &Arc<Self>,
        params: AnimSceneSaveParams,
    ) -> RpcResult<AnimState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let out = blocking(move || {
            let project = h.project();
            scene::save(&project, &params.id, &params.scene)?;
            if let Err(e) = anim_tool::scene_apply(&project, &params.id) {
                tracing::warn!(character = params.id, error = %e, "applying scene failed");
            }
            Ok(anim::state(&project, &params.id)?)
        })
        .await?;
        self.publish_anim(&handle, &id).await;
        Ok(out)
    }

    /// A piece's picture edited in the Scene tab; returns its character-relative path.
    pub(crate) async fn anim_piece_image(
        self: &Arc<Self>,
        params: AnimPieceImageParams,
    ) -> RpcResult<String> {
        let handle = self.project(&params.project)?;
        let png = base64::engine::general_purpose::STANDARD
            .decode(params.data.as_bytes())
            .map_err(|e| rpc_error(RpcErrorCode::Invalid, format!("not base64 ({e})")))?;
        blocking(move || {
            Ok(scene::save_piece_image(
                &handle.project(),
                &params.id,
                &params.piece,
                &png,
            )?)
        })
        .await
    }

    pub(crate) async fn anim_library(self: &Arc<Self>, _params: Empty) -> RpcResult<Library> {
        // Parses the embedded JSON; small, but off the async workers like every other read.
        blocking(|| Ok(anim::library())).await
    }

    pub(crate) async fn anim_references(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<Vec<ReferenceRig>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(anim::references(&handle.project()))).await
    }

    pub(crate) async fn demo_list(self: &Arc<Self>, params: ProjectRef) -> RpcResult<Vec<Demo>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(demos::list(&handle.project()))).await
    }

    /// Copies a demo into the project as a character of its own (never usable in game).
    pub(crate) async fn demo_add(
        self: &Arc<Self>,
        params: DemoAddParams,
    ) -> RpcResult<CharacterEntry> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let out = blocking(move || Ok(demos::add(&h.project(), &params.demo)?)).await?;
        self.publish_parts(&handle, &["characters"]).await;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rig_work_files_do_not_refresh_the_character() {
        let rels = vec![".mosim/characters/seal/rig/film/idle/f0001.png".to_owned()];
        assert_eq!(anim_parts(&rels, "src/content"), Vec::<String>::new());
        assert_eq!(authored_ids(&rels), Vec::<String>::new());
        let rels = vec![".mosim/characters/seal/parts/body.png".to_owned()];
        assert_eq!(anim_parts(&rels, "src/content"), ["anim/seal"]);
    }
}
