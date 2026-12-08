//! Boards: the user's edits (items, places, pictures, drawings, voice notes) on a release's plan
//! board or a session's board (`board::dir_of` names both), and the release jobs that read a plan
//! board: "Set up the board" (`board`), and "Update tasks" (`plan`, after the board changed).

use std::fmt::Write as _;
use std::sync::Arc;

use base64::Engine as _;
use mosim_engine::board::{self, Board, Item};
use mosim_engine::brief::BriefRequest;
use mosim_engine::prompts;
use mosim_engine::releases::{self, ReleaseStatus};
use mosim_engine::sessions::SessionRecord;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::pipeline::active_session;
use super::sessions::SessionSpec;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{Ack, ReleaseIdParams, RpcErrorCode, SessionReplyParams};

/// `board.copy`: items `ids` of board `from` (copied there, pasted here), ready to put on `board`
/// (their files already there). `from` may be `board` itself: then they're duplicates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BoardCopyParams {
    pub project: String,
    pub board: String,
    pub from: String,
    pub ids: Vec<String>,
}

/// `board.write`: adds or changes one item on a board.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BoardWriteParams {
    pub project: String,
    pub board: String,
    pub item: Box<Item>,
}

/// `board.delete`: removes an item (and the arrows and questions pinned to it).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BoardItemParams {
    pub project: String,
    pub board: String,
    pub id: String,
}

/// `board.move`: where the user put an item (unset: back to Mosim's placing).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct BoardMoveParams {
    pub project: String,
    pub board: String,
    pub id: String,
    #[serde(default)]
    pub at: Option<[f64; 2]>,
}

/// `board.media`: a picture, grab, drawing or voice note for item `id`, base64.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BoardMediaParams {
    pub project: String,
    pub board: String,
    pub id: String,
    /// `png`, `jpg`, `webp`, `gif`, `svg`, `webm`, `ogg`, `m4a`, `mp4`.
    pub ext: String,
    pub data: String,
}

/// `board.card`: what a card shows, read from its `of` just now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct BoardCardParams {
    pub project: String,
    pub card: String,
    pub of: String,
    #[serde(default)]
    pub beside: Option<String>,
}

/// Where a saved file went, relative to the board.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BoardMedia {
    pub src: String,
}

/// `board.send`: tells the agent on a board (the release's open board or plan session, or the
/// board's own session) to look at it again; one starts when none is open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct BoardSendParams {
    pub project: String,
    pub board: String,
    #[serde(default)]
    pub words: Option<String>,
    /// The items the user picked as they said it: what their words are about.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub pointed: Vec<String>,
}

/// The session the board's words went to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BoardSent {
    pub session: String,
}

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

impl Daemon {
    async fn board_of(self: &Arc<Self>, project_id: &str, key: &str) -> RpcResult<Board> {
        let handle = self.project(project_id)?;
        let key = key.to_owned();
        blocking(move || {
            let project = handle.project();
            let dir = board::dir_of(&project, &key)?;
            Ok(board::load(project.root(), &dir))
        })
        .await
    }

    /// Re-publishes what shows a board: the releases (a plan board) or `board/<session>`.
    async fn board_changed(self: &Arc<Self>, project_id: &str, key: &str) {
        if key.starts_with('v') {
            self.releases_changed(project_id).await;
        } else if key == board::DESIGN || key.starts_with(board::PART) {
            if let Ok(handle) = self.project(project_id) {
                self.publish_parts(&handle, &["design", format!("board/{key}").as_str()])
                    .await;
            }
        } else if key.starts_with(mosim_engine::recipes::PREFIX) {
            // A recipe's board: its open questions show on its direction's page too.
            if let Ok(handle) = self.project(project_id) {
                self.publish_parts(&handle, &["direction", format!("board/{key}").as_str()])
                    .await;
            }
        } else if let Ok(handle) = self.project(project_id) {
            self.publish_parts(&handle, &[format!("board/{key}").as_str()])
                .await;
        }
    }

    /// The release's open plan-board session (Lay out, Make tasks or Update tasks), if any.
    pub(super) fn board_session(&self, project_id: &str, release: &str) -> Option<SessionRecord> {
        let handle = self.project(project_id).ok()?;
        let project = handle.project();
        ["plan", "board"].iter().find_map(|job| {
            active_session(self, project_id, &project, "release", job)
                .filter(|r| r.item.as_deref() == Some(release))
        })
    }

    async fn tell_session(
        self: &Arc<Self>,
        project_id: &str,
        session: &str,
        text: &str,
    ) -> RpcResult<()> {
        let handle = self.project(project_id)?;
        let live = self.live_or_load(project_id, &handle, session)?;
        self.send_input(&handle, &live, text, "user").await
    }

    /// Copies items (and their files) from a board onto this one and returns them with fresh
    /// ids; the UI puts them on the board itself, as one step it can undo.
    pub(crate) async fn board_copy(
        self: &Arc<Self>,
        params: BoardCopyParams,
    ) -> RpcResult<Vec<Item>> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let from = board::dir_of(&project, &params.from)?;
            let to = board::dir_of(&project, &params.board)?;
            Ok(board::copy_items(&from, &to, &params.ids)?)
        })
        .await
    }

    pub(crate) async fn board_write(
        self: &Arc<Self>,
        params: BoardWriteParams,
    ) -> RpcResult<Board> {
        let handle = self.project(&params.project)?;
        let (key, item) = (params.board.clone(), params.item);
        blocking(move || {
            let project = handle.project();
            let dir = board::dir_of(&project, &key)?;
            // The place first: a board read between the two never shows the item without it.
            if let Some(at) = item.at {
                board::move_item(&dir, &item.id, Some(at))?;
            }
            board::write_item(&dir, &item)?;
            Ok(())
        })
        .await?;
        self.board_changed(&params.project, &params.board).await;
        self.board_of(&params.project, &params.board).await
    }

    pub(crate) async fn board_delete(
        self: &Arc<Self>,
        params: BoardItemParams,
    ) -> RpcResult<Board> {
        let handle = self.project(&params.project)?;
        let (key, id) = (params.board.clone(), params.id.clone());
        blocking(move || {
            let dir = board::dir_of(&handle.project(), &key)?;
            Ok(board::delete_item(&dir, &id)?)
        })
        .await?;
        self.board_changed(&params.project, &params.board).await;
        self.board_of(&params.project, &params.board).await
    }

    pub(crate) async fn board_move(self: &Arc<Self>, params: BoardMoveParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let (project_id, key) = (params.project.clone(), params.board.clone());
        blocking(move || {
            let dir = board::dir_of(&handle.project(), &params.board)?;
            Ok(board::move_item(&dir, &params.id, params.at)?)
        })
        .await?;
        self.board_changed(&project_id, &key).await;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn board_card(
        self: &Arc<Self>,
        params: BoardCardParams,
    ) -> RpcResult<board::cards::CardView> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let index = handle.index.lock().expect("index lock poisoned");
            Ok(board::cards::view(
                &project,
                Some(&index),
                &params.card,
                &params.of,
                params.beside.as_deref(),
            ))
        })
        .await
    }

    pub(crate) async fn board_media(
        self: &Arc<Self>,
        params: BoardMediaParams,
    ) -> RpcResult<BoardMedia> {
        let handle = self.project(&params.project)?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(params.data.trim())
            .map_err(|e| invalid(format!("not base64 ({e})")))?;
        let src = blocking(move || {
            let dir = board::dir_of(&handle.project(), &params.board)?;
            Ok(board::save_media(&dir, &params.id, &params.ext, &bytes)?)
        })
        .await?;
        Ok(BoardMedia { src })
    }

    /// "Set up the board": the agent shows what the release is from its doc, or (no doc yet)
    /// helps the user work it out on the board.
    pub(crate) async fn release_board_layout(
        self: &Arc<Self>,
        params: ReleaseIdParams,
    ) -> RpcResult<SessionRecord> {
        self.start_release_board(&params.project, &params.id, None)
            .await
    }

    /// Starts the release's board session (ending an open one), with what the user said on the
    /// board when they said something.
    async fn start_release_board(
        self: &Arc<Self>,
        project: &str,
        release: &str,
        said: Option<&str>,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(project)?;
        let id = release.to_owned();
        let release = blocking(move || Ok(releases::load_release(&handle.project(), &id)?)).await?;
        if release.status == ReleaseStatus::Shipped {
            return Err(invalid(format!("v{} is shipped", release.version)));
        }
        let mut task = prompts::task::board_message(&release);
        if let Some(said) = said {
            task.push('\n');
            task.push_str(said);
        }
        let spec = SessionSpec {
            request: BriefRequest {
                section: "release".into(),
                job: "board".into(),
                task,
                ..BriefRequest::default()
            },
            title: Some(format!("Board v{} · {}", release.version, release.name)),
            item: Some(release.id.clone()),
            ..SessionSpec::default()
        };
        let open = self.board_session(project, &release.id);
        self.end_for_fresh(project, open).await;
        self.start_session(project, spec).await
    }

    /// "Update tasks": the planner updates the tasks for what changed on the board.
    pub(crate) async fn release_board_update(
        self: &Arc<Self>,
        params: ReleaseIdParams,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(&params.project)?;
        let id = params.id.clone();
        let release = blocking(move || Ok(releases::load_release(&handle.project(), &id)?)).await?;
        if release.status == ReleaseStatus::Shipped {
            return Err(invalid(format!("v{} is shipped", release.version)));
        }
        if release.tasks.is_empty() {
            return Err(invalid("it has no tasks yet: Make tasks first"));
        }
        let spec = SessionSpec {
            request: BriefRequest {
                section: "release".into(),
                job: "plan".into(),
                task: prompts::task::plan_update_message(&release),
                ..BriefRequest::default()
            },
            title: Some(format!("Update v{} · {}", release.version, release.name)),
            item: Some(release.id.clone()),
            ..SessionSpec::default()
        };
        let open = self.board_session(&params.project, &params.id);
        self.end_for_fresh(&params.project, open).await;
        self.start_session(&params.project, spec).await
    }

    /// Tells the agent on a board to look at it again: a release's open board or plan session,
    /// the design session, a recipe's session, or the session the board belongs to.
    #[allow(clippy::too_many_lines)]
    pub(crate) async fn board_send(
        self: &Arc<Self>,
        params: BoardSendParams,
    ) -> RpcResult<BoardSent> {
        let board = self.board_of(&params.project, &params.board).await?;
        let words = params
            .words
            .as_deref()
            .map(str::trim)
            .filter(|w| !w.is_empty());
        // What the user picked, one line each (ids no longer on the board are dropped); a
        // storyboard's panel or a compare's option as `<id>#<n>`.
        let root = self
            .project(&params.project)?
            .project()
            .root()
            .to_path_buf();
        let dir = root.join(&board.dir);
        let pointed: Vec<String> = params
            .pointed
            .iter()
            .filter_map(|p| board::describe_pointed(&board, &dir, p))
            .collect();
        let pointing = (!pointed.is_empty()).then(|| {
            format!(
                "They picked these on the board as they said it, so their words are about them:\n{}",
                pointed.join("\n")
            )
        });
        let part = board::part_doc(&params.board);
        if part.is_some() || params.board == board::DESIGN {
            // The design board, or a design part's: what the user said goes to the design
            // session (one starts when none is open), with what they pointed at. A part's doc is
            // the truth, so the agent keeps it in step with the part's board.
            let mut text = match part {
                Some(doc) => format!(
                    "The user changed the board of the design part `{doc}` (`{dir}/`; look with `mosim board status {key}`) or wants you to look at it again. Its doc `docs/{doc}.md` is the source of truth: bring what they decided on the board into the doc, and add to the board what the doc needs them to see",
                    dir = board.dir,
                    key = params.board,
                ),
                None => format!(
                    "The user changed the design board (`{}/`) or wants you to look at it again (`mosim board status {}`)",
                    board.dir,
                    board::DESIGN
                ),
            };
            if let Some(w) = words {
                let _ = write!(text, ". They say: {w}");
            }
            text.push('.');
            if let Some(p) = pointing {
                let _ = write!(text, "\n{p}");
            }
            let handle = self.project(&params.project)?;
            let session = self.tell_design_board(&handle, &text).await?;
            return Ok(BoardSent { session });
        }
        if let Some(key) = params.board.strip_prefix(mosim_engine::recipes::PREFIX) {
            // A recipe's board: to the recipe's own session (one starts when none is open).
            let session = self
                .tell_recipe_board(&params.project, key, &board.dir, words, pointing.as_deref())
                .await?;
            return Ok(BoardSent { session });
        }
        if !params.board.starts_with('v') {
            // A session's own board: the user sees a short line in their talk; how to read the
            // board goes along out of sight. The agent keeps track of what it has seen.
            let context = format!(
                "The user wants you to look at the board you share with them (`{dir}/`). \
                 `mosim board status {id}` gives a picture of the whole board (look at it) and \
                 its items in reading order with what overlaps what, and says what's new, \
                 edited, moved or removed since you last looked (the `mosim-board` skill says \
                 how boards work). Take in what changed (the whole board the first time) and \
                 carry on the conversation with it in mind.",
                dir = board.dir,
                id = params.board,
            );
            let context = match &pointing {
                Some(p) => format!("{context}\n\n{p}"),
                None => context,
            };
            let fallback = if pointing.is_some() {
                "Take a look at these on the board."
            } else {
                "Take a look at the board."
            };
            self.session_reply(SessionReplyParams {
                project: params.project,
                id: params.board.clone(),
                text: words.unwrap_or(fallback).to_owned(),
                mentions: Vec::new(),
                context: Some(context),
            })
            .await?;
            return Ok(BoardSent {
                session: params.board,
            });
        }
        let mut text = format!(
            "The user changed the plan board (`{}/`). Look at it again (`mosim board status {}`; the `mosim-board` skill says how to add to it)",
            board.dir, params.board
        );
        if let Some(w) = words {
            let _ = write!(text, ". They say: {w}");
        }
        text.push('.');
        if let Some(p) = pointing {
            let _ = write!(text, "\n{p}");
        }
        // No agent on the release's board yet: one starts with what the user said.
        let Some(open) = self.board_session(&params.project, &params.board) else {
            let record = self
                .start_release_board(&params.project, &params.board, Some(&text))
                .await?;
            return Ok(BoardSent { session: record.id });
        };
        self.tell_session(&params.project, &open.id, &text).await?;
        Ok(BoardSent { session: open.id })
    }
}
