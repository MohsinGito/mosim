//! Recipes (plan `directions-recipes.md`): a recipe's page is its board. Opening it puts the cards
//! Mosim keeps from the recipe on the board; the user picks its effort; one button starts a fresh
//! session that builds the steps the game doesn't have yet and brings older moments up to date.
//! Words typed on its board go to the recipe's own session (`board.send`, `tell_recipe_board`).

use std::fmt::Write as _;
use std::sync::Arc;

use mosim_engine::brief::BriefRequest;
use mosim_engine::recipes::{self, RecipeInfo, RecipeState};
use mosim_engine::sessions::SessionRecord;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::pipeline::active_session;
use super::sessions::SessionSpec;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::RpcErrorCode;

/// `recipe.open` and `recipe.build`: one recipe (`feel/run-attack`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RecipeParams {
    pub project: String,
    pub recipe: String,
}

/// `recipe.effort`: how much the moment should get (`light`, `solid`, `showpiece`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RecipeEffortParams {
    pub project: String,
    pub recipe: String,
    pub effort: String,
}

/// The chat item of a recipe's own session.
fn item_of(key: &str) -> String {
    format!("{}{key}", recipes::PREFIX)
}

impl Daemon {
    async fn recipe_state(self: &Arc<Self>, project_id: &str, key: &str) -> RpcResult<RecipeState> {
        let handle = self.project(project_id)?;
        let key = key.to_owned();
        blocking(move || {
            let project = handle.project();
            let index = handle.index.lock().expect("index lock poisoned");
            let info = recipes::load(&project, &key)?;
            Ok(recipes::state_of(
                &project,
                &index,
                info,
                &recipes::load_made(&project),
            )?)
        })
        .await
    }

    /// Opens a recipe's page: its board gets the cards Mosim keeps from it, when it has none.
    pub(crate) async fn recipe_open(
        self: &Arc<Self>,
        params: RecipeParams,
    ) -> RpcResult<RecipeState> {
        let state = self.recipe_state(&params.project, &params.recipe).await?;
        let handle = self.project(&params.project)?;
        let shown = state.clone();
        blocking(move || Ok(recipes::ensure_cards(&handle.project(), &shown)?)).await?;
        if let Ok(handle) = self.project(&params.project) {
            let part = format!("board/{}", item_of(&state.info.key));
            self.publish_parts(&handle, &[part.as_str()]).await;
        }
        Ok(state)
    }

    pub(crate) async fn recipe_effort(
        self: &Arc<Self>,
        params: RecipeEffortParams,
    ) -> RpcResult<RecipeInfo> {
        let handle = self.project(&params.project)?;
        let info = blocking(move || {
            Ok(recipes::set_effort(
                &handle.project(),
                &params.recipe,
                &params.effort,
            )?)
        })
        .await?;
        if let Ok(handle) = self.project(&params.project) {
            self.publish_parts(&handle, &["direction"]).await;
        }
        Ok(info)
    }

    /// "Build the N missing steps" / "Refresh N moments": a fresh session with the recipe and
    /// what the game made from it. The direction's own tab runs it when the game has one with an
    /// `edit` job (Feel, UI, Sound…); a recipe with steps goes to Feel otherwise; anything else to
    /// the Game tab's writer.
    pub(crate) async fn recipe_build(
        self: &Arc<Self>,
        params: RecipeParams,
    ) -> RpcResult<SessionRecord> {
        let state = self.recipe_state(&params.project, &params.recipe).await?;
        let older = state.used.iter().any(|u| u.older);
        if state.not_built.is_empty() && !older {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "every step is built and nothing is older than the recipe",
            ));
        }
        let handle = self.project(&params.project)?;
        let direction = state.info.recipe.direction.clone();
        let (section, job) = {
            let registry = handle.registry.read().expect("registry lock poisoned");
            match registry.get(&direction) {
                Some(s) if s.manifest.jobs.contains_key("edit") => (direction.clone(), "edit"),
                _ if !state.info.recipe.steps.is_empty() => ("feel".to_owned(), "edit"),
                _ => ("game".to_owned(), "write"),
            }
        };
        let spec = SessionSpec {
            request: BriefRequest {
                section,
                job: job.to_owned(),
                task: recipes::build_task(&state),
                directions: vec![direction],
                recipes: vec![state.info.key.clone()],
                ..BriefRequest::default()
            },
            title: Some(format!("Recipe · {}", state.info.recipe.name.trim())),
            ..SessionSpec::default()
        };
        Box::pin(self.start_session(&params.project, spec)).await
    }

    /// What the user said on a recipe's board (`board.send`, board folder `dir`): typed into the
    /// recipe's open session (`game.explore`), or a fresh one starts with it. The session's id.
    pub(super) async fn tell_recipe_board(
        self: &Arc<Self>,
        project_id: &str,
        key: &str,
        dir: &str,
        words: Option<&str>,
        pointing: Option<&str>,
    ) -> RpcResult<String> {
        let mut text = format!(
            "The user changed the recipe's board (`{dir}/`) or wants you to look at it again (`mosim board status {}`)",
            item_of(key)
        );
        if let Some(w) = words {
            let _ = write!(text, ". They say: {w}");
        }
        text.push('.');
        if let Some(p) = pointing {
            let _ = write!(text, "\n{p}");
        }
        let text = text.as_str();
        let handle = self.project(project_id)?;
        let item = item_of(key);
        let open = {
            let project = handle.project();
            active_session(self, project_id, &project, "game", "explore")
                .filter(|r| r.item.as_deref() == Some(item.as_str()))
        };
        if let Some(open) = open {
            let live = self.live_or_load(project_id, &handle, &open.id)?;
            self.send_input(&handle, &live, text, "user").await?;
            return Ok(open.id);
        }
        let state = self.recipe_state(project_id, key).await?;
        let task = format!(
            "The user is shaping the recipe `{key}` ({name}, `{path}`) on its board \
             (`mosim board status {item}`; `mosim recipe show {key}`). Answer on the board: give \
             options as a question with one to three pictures to tap, and write each pick into \
             the recipe (its words, steps, effort, lines or examples) with a dated line in its \
             `log`.\n\n{text}",
            name = state.info.recipe.name.trim(),
            path = state.info.path,
        );
        let spec = SessionSpec {
            request: BriefRequest {
                section: "game".to_owned(),
                job: "explore".to_owned(),
                task,
                directions: vec![state.info.recipe.direction.clone()],
                recipes: vec![key.to_owned()],
                ..BriefRequest::default()
            },
            title: Some(format!("Recipe · {}", state.info.recipe.name.trim())),
            item: Some(item),
            ..SessionSpec::default()
        };
        let record = Box::pin(self.start_session(project_id, spec)).await?;
        Ok(record.id)
    }
}
