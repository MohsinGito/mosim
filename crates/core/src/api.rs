//! Types shared with the frontend. Anything marked `#[ts(export)]` is written to
//! `apps/web/src/generated/` when `npm run gen:types` runs (see `.cargo/config.toml`).

use mosim_engine::brief::BriefRequest;
use mosim_engine::checks::lint::LayoutLint;
use mosim_engine::checks::{CheckKind, CheckReport, CheckStatus};
use mosim_engine::settings::Settings;
use mosim_index::IndexStats;
use mosim_project::devices::Device;
use mosim_project::{Engine, ProjectConfig};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Response body of `GET /health`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HealthResponse {
    /// `"ok"` when the core is up.
    pub status: String,
    /// Core version.
    pub version: String,
}

impl HealthResponse {
    #[must_use]
    pub fn ok() -> Self {
        Self {
            status: "ok".to_owned(),
            version: crate::VERSION.to_owned(),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// WebSocket frames (MessagePack). One socket per window: RPC calls and topic subscriptions.
// ---------------------------------------------------------------------------------------------

/// A frame the UI sends.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "t", rename_all = "lowercase")]
#[ts(export)]
pub enum ClientFrame {
    Rpc {
        id: u32,
        method: String,
        #[serde(default)]
        params: serde_json::Value,
    },
    Sub {
        topic: String,
    },
    Unsub {
        topic: String,
    },
    /// Keystrokes for a terminal (binary).
    Pty {
        id: String,
        #[serde(with = "serde_bytes")]
        #[ts(type = "Uint8Array")]
        data: Vec<u8>,
    },
    /// The window drew a terminal's output up to offset `end` (flow control: the core keeps at
    /// most [`PTY_WINDOW`](crate::ws) bytes in flight per window).
    Ack {
        id: String,
        #[ts(type = "number")]
        end: u64,
    },
}

/// A frame the core sends.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "t", rename_all = "lowercase")]
#[ts(export)]
pub enum ServerFrame {
    /// The reply to an RPC: exactly one of `ok` or `err`.
    Res {
        id: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        ok: Option<serde_json::Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        err: Option<RpcError>,
    },
    /// A topic's full state: first the snapshot on subscribe, then after every change.
    Evt {
        topic: String,
        seq: f64,
        data: serde_json::Value,
    },
    /// A subscription failed (unknown topic or project).
    Err { topic: String, message: String },
    /// Terminal output (binary, batched per display frame). `reset`: clear the terminal and
    /// write `data` (its state, on subscribe or after falling behind). `end`: the output offset
    /// `data` reaches; the window acks it once drawn ([`ClientFrame::Ack`]).
    Pty {
        id: String,
        #[serde(with = "serde_bytes")]
        #[ts(type = "Uint8Array")]
        data: Vec<u8>,
        reset: bool,
        #[ts(type = "number")]
        end: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum RpcErrorCode {
    BadRequest,
    NotFound,
    Invalid,
    Internal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RpcError {
    pub code: RpcErrorCode,
    pub message: String,
}

// ---------------------------------------------------------------------------------------------
// Topic payloads.
// ---------------------------------------------------------------------------------------------

/// A project opened recently.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RecentProject {
    pub path: String,
    pub name: String,
    pub engine: Engine,
    /// Unix milliseconds.
    pub opened_at: f64,
    /// False when the folder no longer exists.
    #[serde(default = "yes")]
    pub exists: bool,
}

fn yes() -> bool {
    true
}

/// The status bar and Roadmap health panel.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProjectHealth {
    pub gate: Option<CheckStatus>,
    pub schema_errors: u32,
    pub missing_refs: u32,
    pub lint_errors: u32,
    pub lint_warnings: u32,
    pub proposals: u32,
    /// Unix milliseconds of the last check run.
    pub checked_at: Option<f64>,
}

/// Topic `project/<id>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectSummary {
    pub id: String,
    pub root: String,
    pub config: ProjectConfig,
    pub devices: Vec<Device>,
    pub stats: IndexStats,
    pub health: ProjectHealth,
    /// The game depends on `@mosim/runtime` (made before doc 29): its content is in the content
    /// folder. Other games keep their own files (doc 30).
    pub runtime: bool,
}

/// Topic `projects`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectsState {
    pub open: Vec<ProjectSummary>,
    pub recent: Vec<RecentProject>,
}

/// Topic `project/<id>/files`: when each project file last changed on disk while the core ran
/// (ms), keyed by its project-relative path. The UI puts it in file URLs so a changed picture
/// loads again instead of showing the browser's cached copy.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileVersions {
    #[ts(type = "Record<string, number>")]
    pub versions: std::collections::BTreeMap<String, u64>,
}

/// Topic `project/<id>/checks`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ChecksState {
    pub reports: Vec<CheckReport>,
    pub running: Vec<CheckKind>,
    pub layouts: Vec<LayoutLint>,
}

// ---------------------------------------------------------------------------------------------
// RPC params and results.
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Empty {}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Ack {
    pub ok: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Tool {
    pub name: String,
    pub found: bool,
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub platform: String,
    pub home: String,
    pub tools: Vec<Tool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PathParams {
    pub path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FsListParams {
    #[serde(default)]
    pub path: Option<String>,
}

/// Make a new, empty folder `name` inside `parent`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FsMkdirParams {
    pub parent: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// Has `.mosim/project.json`.
    pub is_project: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FsListing {
    pub path: String,
    pub parent: Option<String>,
    pub is_project: bool,
    pub entries: Vec<FsEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectInitParams {
    pub path: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub engine: Option<Engine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectRef {
    pub project: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectInstallParams {
    pub project: String,
    /// Empty installs only Mosim's files in `.mosim/`; `gameFiles` (the user asked) also writes
    /// the game's `CLAUDE.md`/`AGENTS.md` block, `.claude/` and `.agents/`.
    #[serde(flatten, default)]
    #[ts(flatten)]
    pub options: mosim_engine::install::InstallOptions,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectConfigParams {
    pub project: String,
    pub config: ProjectConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WhereParams {
    pub project: String,
    pub query: String,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UsesParams {
    pub project: String,
    pub r#ref: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileParams {
    pub project: String,
    pub path: String,
}

/// A Studio file and one of its copies in the media cache (`proxy` or `reverse`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioDerivedParams {
    pub project: String,
    pub path: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileText {
    pub path: String,
    pub text: String,
}

/// One folder of the game for the Code area's file list (`code.dir`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeDirParams {
    pub project: String,
    /// Project-relative, `/`-separated; empty for the game's folder itself.
    #[serde(default)]
    pub dir: String,
}

/// A file or folder in `code.dir`: folders first, then by name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CodeEntry {
    pub name: String,
    /// Project-relative, `/`-separated.
    pub path: String,
    pub is_dir: bool,
    /// Git ignores it (`node_modules/`, `dist/`): shown dimmed, as VS Code does.
    pub ignored: bool,
}

/// The game's own files for the Code area (`code.files`): project-relative, `/`-separated,
/// sorted. Dot files are listed; `.git/`, `node_modules/` and ignored files are left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeFiles {
    pub files: Vec<String>,
    /// More files than the list holds; the rest are left out.
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileSaveParams {
    pub project: String,
    pub path: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CardSaveParams {
    pub project: String,
    pub card: String,
    pub text: String,
    /// The full direction (`full/<card>.md`), saved with the card when given.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProposalParams {
    pub project: String,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GoldenRemoveParams {
    pub project: String,
    pub r#ref: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AffectsParams {
    pub project: String,
    pub token: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TokenSetParams {
    pub project: String,
    pub path: Vec<String>,
    pub value: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ChecksRunParams {
    pub project: String,
    /// Empty runs the quick checks (schema, refs, lint); add `gate` to run the game's gate.
    #[serde(default)]
    pub kinds: Vec<CheckKind>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SettingsSetParams {
    pub settings: Settings,
}

/// `link.send`: a message for a running game (doc 04), e.g. `{ "type": "pause" }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkSendParams {
    pub project: String,
    /// The session (`game`, `scene`…); every connected game when absent.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    pub message: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkSessionParams {
    pub project: String,
    pub session: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkSent {
    /// How many connected games received it (0 when none is connected).
    pub delivered: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ContentPatchParams {
    pub project: String,
    /// The content file, as in the link's `source`: a path relative to the content folder
    /// (`ui/shop.layout.json`), or, led by `/`, one of the game's own content files by its path
    /// from the game's root (`/src/ui/shop.screen.json`, doc 30).
    pub file: String,
    /// RFC 6902 ops.
    pub ops: Vec<serde_json::Value>,
    /// Patches with the same group (one drag, one slider) make one undo step.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// Shown in the history ("Move Title").
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// A Play edit: unsaved until the user saves (Reset puts it back).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ContentFileParams {
    pub project: String,
    /// Path relative to the content folder, or `/` and the path from the game's root for one of
    /// the game's own content files (doc 30).
    pub file: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ContentDoc {
    pub file: String,
    pub value: serde_json::Value,
}

/// The Scenarios that show a content file in the game, the best first (doc 30).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ContentSee {
    pub scenarios: Vec<String>,
}

/// The result of undo or redo: the file it changed, if any.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EditStepResult {
    pub file: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// Releases and Docs (docs 06, 23)

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskCreateParams {
    pub project: String,
    pub task: mosim_engine::releases::edit::NewTask,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskUpdateParams {
    pub project: String,
    pub id: String,
    pub patch: mosim_engine::releases::edit::TaskPatch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskIdParams {
    pub project: String,
    pub id: String,
}

/// "Fixed, continue": the task's blockers clear and its session goes on with `note`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskUnblockParams {
    pub project: String,
    pub id: String,
    /// The user's answer or what they did; without it the agent checks for the fix itself.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Ticks a checklist item (task), exit line (release) or gate line (phase `id`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TickParams {
    pub project: String,
    pub id: String,
    /// 1-based item.
    pub item: u32,
    pub done: bool,
    #[serde(default)]
    pub evidence: String,
}

/// One request (tagged checklist item) of a task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskItemParams {
    pub project: String,
    pub id: String,
    /// 1-based item.
    pub item: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskChecklistParams {
    pub project: String,
    pub id: String,
    pub items: Vec<mosim_engine::releases::ChecklistItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskCommentParams {
    pub project: String,
    pub id: String,
    pub text: String,
}

/// The result of accepting a Review task.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TaskAccepted {
    pub task: mosim_engine::releases::Task,
    /// The short hash when Mosim committed (setting `commitOnAccept`).
    pub commit: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReleaseCreateParams {
    pub project: String,
    pub release: mosim_engine::releases::edit::NewRelease,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReleaseUpdateParams {
    pub project: String,
    pub id: String,
    pub patch: mosim_engine::releases::edit::ReleasePatch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReleaseIdParams {
    pub project: String,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeatureAddParams {
    pub project: String,
    pub release: String,
    pub title: String,
    #[serde(default)]
    pub why: String,
}

/// One feature of a release: what Build feature runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeatureIdParams {
    pub project: String,
    pub release: String,
    pub feature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeatureCommentParams {
    pub project: String,
    pub release: String,
    pub feature: String,
    pub text: String,
}

/// `roadmap.plan`: Plan the game, or Update the plan after docs changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RoadmapPlanParams {
    pub project: String,
    #[serde(default)]
    pub update: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DocSaveParams {
    pub project: String,
    pub path: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DocsSearchParams {
    pub project: String,
    /// Words that must all appear in a doc (any case).
    pub query: String,
}

// ---------------------------------------------------------------------------------------------
// Make tabs (doc 08): art requests, characters, studio, UI thumbnails

/// A project and an item id (art request, character, studio project).
/// Runs an action that doesn't need the game (Play › Actions).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ActionRunParams {
    pub project: String,
    pub id: String,
    /// What the user filled in, by input key.
    #[serde(default)]
    #[ts(type = "Record<string, unknown>")]
    pub inputs: serde_json::Value,
}

/// What an action said back (empty when nothing).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ActionRan {
    pub message: String,
}

/// `show.render`: pictures of anything in the game (the same files `mosim show` makes).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ShowRenderParams {
    pub project: String,
    pub show: mosim_engine::show::ShowRequest,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ItemIdParams {
    pub project: String,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtImageParams {
    pub project: String,
    pub id: String,
    /// Project-relative image: a result or a reference.
    pub image: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtCreateParams {
    pub project: String,
    pub request: mosim_engine::art::NewArtRequest,
}

/// A change to an art request's image asked in the Art tab's dock: the art agent makes the next
/// version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtChangeParams {
    pub project: String,
    pub id: String,
    /// The project-relative image open on the canvas (default: the newest version's first).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image: Option<String>,
    /// The user's words: what changes.
    pub change: String,
    /// The chat's art session for this request, to go on in (else a new one starts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CharacterSaveParams {
    pub project: String,
    pub id: String,
    pub data: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CharacterCreateParams {
    pub project: String,
    pub id: String,
    /// `2d` or `3d`.
    pub dim: String,
    /// The sheet or model file, relative to its asset folder.
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioRecordSettingsParams {
    pub project: String,
    pub settings: mosim_engine::studio::RecordSettings,
}

/// Rename a Studio file (`path`, project-relative) to `name`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioRenameParams {
    pub project: String,
    pub path: String,
    pub name: String,
}

/// Start a video edit from Studio files (in order); `media` may be empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioEditCreateParams {
    pub project: String,
    pub name: String,
    #[serde(default)]
    pub media: Vec<String>,
    /// A video format it's made for (`video-ad`, `trailer`…): it starts in the format's shape.
    #[serde(default)]
    #[ts(optional)]
    pub format: Option<String>,
    /// It is work from the start (an agent's `mosim video new`), listed even before a change.
    #[serde(default)]
    #[ts(optional)]
    pub keep: Option<bool>,
}

/// One video edit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioEditParams {
    pub project: String,
    pub id: String,
}

/// Changes to a video edit, applied together as one undo step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioEditApplyParams {
    pub project: String,
    pub id: String,
    pub ops: Vec<mosim_engine::studio::edit::EditOp>,
}

/// Undo (or, with `redo`, redo) the last change to a video edit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct StudioEditUndoParams {
    pub project: String,
    pub id: String,
    pub redo: Option<bool>,
}

/// Save what a game's replay buffer holds ("Save last 30 s").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioSaveReplayParams {
    pub project: String,
    /// The game's link session (`game`, `scene`…).
    pub session: String,
    /// The clip's name (a slug is made from it).
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioDeleteParams {
    pub project: String,
    pub id: String,
    /// Project-relative paths of the files to delete.
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ThumbsRenderParams {
    pub project: String,
    /// Layout ids; empty renders every layout.
    #[serde(default)]
    pub layouts: Vec<String>,
    /// Device ids; empty uses the project's first device.
    #[serde(default)]
    pub devices: Vec<String>,
}

/// `ops.call`: run (or read from cache) one of a section's adapter functions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OpsCallParams {
    pub project: String,
    /// Section id; `stats` is the Roadmap's figures adapter.
    pub section: String,
    #[serde(rename = "fn")]
    pub func: String,
    #[ts(optional, type = "Record<string, unknown>")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<serde_json::Value>,
    /// Reuse a cached result younger than this many seconds (0: always run).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_age: Option<u32>,
}

/// `ops.apply`: apply an action the user previewed and confirmed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OpsApplyParams {
    pub project: String,
    /// `ActionPreview.id`.
    pub preview: String,
}

/// `section.new`: a game-defined section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SectionNewParams {
    pub project: String,
    pub id: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// Sessions, terminals, processes, keys (doc 10, doc 11)

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct SessionStartParams {
    pub project: String,
    pub request: BriefRequest,
    #[serde(default)]
    pub title: Option<String>,
    /// The release task it works on.
    #[serde(default, alias = "card")]
    pub task: Option<String>,
    /// The item it's about: a dock conversation key, an art request id.
    #[serde(default)]
    pub item: Option<String>,
    /// The version of the item it makes (the art request's `v<n>` it draws).
    #[serde(default)]
    pub version: Option<u32>,
    /// The release task it makes something for from another tab (an `[art]` checklist item).
    #[serde(default, rename = "forTask")]
    #[ts(rename = "forTask")]
    pub for_task: Option<String>,
    #[serde(default)]
    pub parent: Option<String>,
    /// The session whose agent asked for this one (its `MOSIM_SESSION`).
    #[serde(default, rename = "spawnedBy")]
    #[ts(rename = "spawnedBy")]
    pub spawned_by: Option<String>,
    /// Open the agent's terminal and wait for the user to type (no first message).
    #[serde(default)]
    pub idle: Option<bool>,
    /// A media job (`image`, `video`, `sound`): runs with the agent Settings · Agent picks for it.
    #[serde(default)]
    pub media: Option<String>,
}

/// `here.set`: where the user is in Mosim, kept as one sentence for the agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HereSetParams {
    pub project: String,
    /// Where the user is; `prompts::here` words it.
    pub here: mosim_engine::prompts::here::Here,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct SessionIdParams {
    pub project: String,
    pub id: String,
    /// The agent session asking (`mosim session stop` from its terminal); unset is the user.
    #[serde(default)]
    pub by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionReplyParams {
    pub project: String,
    pub id: String,
    pub text: String,
    /// Items the user `@`-mentioned (`kind:id`): each is described out of sight.
    #[serde(default)]
    pub mentions: Vec<String>,
    /// What the agent needs beside the short `text` (a job's task, comments), added out of
    /// sight by the CLI's prompt hook (doc 31); typed after the text when the CLI has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub context: Option<String>,
}

/// A comment at a session's prompt (doc 32): what comment `n` (`[Comment n]`) is about, handed
/// to the agent with the message that keeps its tag. No `comment` takes it back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionCommentParams {
    pub project: String,
    pub id: String,
    pub n: u32,
    /// What it is about (`prompts::comments` words it for the agent); none takes it back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub comment: Option<mosim_engine::prompts::comments::CommentAbout>,
    /// Items it points at (`kind:id`): each is described with where it is.
    #[serde(default)]
    pub mentions: Vec<String>,
    /// Pictures of what the user saw (doc 33), kept with the comment; none keeps the ones it has.
    #[serde(default)]
    pub pictures: Vec<CommentPicture>,
    /// What the game reported as the comment was drawn (its objects, where each is, live
    /// values, logs), kept in a file beside the pictures for the agent to search.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub frame: Option<serde_json::Value>,
}

/// A picture of a comment (doc 33): `view` (the whole view, the box drawn on it) or `close`
/// (a close-up of the box).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CommentPicture {
    pub name: String,
    /// JPEG bytes, base64.
    pub jpeg: String,
}

/// How a comment's words reach the agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionContext {
    /// The CLI's prompt hook hands `text` over on the next Enter; false: type it with the line.
    pub hidden: bool,
    /// The whole of it, mentions described.
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct SessionUndoParams {
    pub project: String,
    pub id: String,
    /// Undo from this turn on; every turn when unset.
    #[serde(default)]
    pub turn: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct TaskRunParams {
    pub project: String,
    pub id: String,
    /// `build`, `fix`, `review`; `build` when unset.
    #[serde(default)]
    pub job: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProcParams {
    pub project: String,
    /// The `run` command's name in `project.json` (`client`).
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PtyOpenParams {
    /// Opens in the project's folder (home when unset).
    #[serde(default)]
    pub project: Option<String>,
    /// The user's shell when unset.
    #[serde(default)]
    pub command: Option<Vec<String>>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PtyResizeParams {
    pub id: String,
    pub cols: u16,
    pub rows: u16,
}

/// Text typed in a terminal for the user (`pty.type`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PtyTypeParams {
    pub id: String,
    pub text: String,
    /// Press Enter after it.
    #[serde(default)]
    pub submit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PtyIdParams {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct KeySetParams {
    pub name: String,
    /// Empty removes the key.
    pub value: String,
}

/// A tool Mosim uses, with its version (Settings · Tools).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolInfo {
    pub name: String,
    pub label: String,
    /// What Mosim needs it for.
    pub purpose: String,
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// How to install it.
    pub install: String,
}

/// An agent CLI with a newer version out (Settings · Tools).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolUpdate {
    /// The tool's `name` in [`ToolInfo`] (its binary).
    pub name: String,
    pub label: String,
    pub current: String,
    pub latest: String,
    /// What Update runs.
    pub command: String,
}

// ---------------------------------------------------------------------------------------------
// Intake (doc 15)

/// `intake.add`: free text (links in it become link sources, the rest the idea), more links,
/// and local files and folders to copy in (a study is mapped into the project). Browser drops upload through `PUT /upload/<project>` instead.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct IntakeAddParams {
    pub project: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub urls: Option<Vec<String>>,
    #[serde(default)]
    pub paths: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct IntakeScanParams {
    pub project: String,
    /// Sources to decode again; the ones waiting for a tool when unset. Never one still being
    /// copied in.
    #[serde(default)]
    pub sources: Option<Vec<String>>,
}

/// `intake.install`: installs a tool sources are waiting for (the user pressed Install).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IntakeInstallParams {
    pub project: String,
    /// A `NeededTool` id (`pdftotext`, `cpp2il`).
    pub tool: String,
}

/// `intake.study`: starts a fresh study session for one job (the message, the just-brought
/// sources) or, with neither, to study everything brought so far.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct IntakeStudyParams {
    pub project: String,
    #[serde(default)]
    pub message: Option<String>,
    /// Find games like the user's idea first (Bring's "Find games like it").
    #[serde(default)]
    pub find: Option<bool>,
    /// Sources the user just brought: the new session studies these.
    #[serde(default)]
    pub sources: Option<Vec<String>>,
}

/// `intake.copy`: starts a fresh session copying the game the user brought in as ours.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct IntakeCopyParams {
    pub project: String,
    #[serde(default)]
    pub message: Option<String>,
}

/// `intake.game`: one game's page (Study): screens, systems, feel, characters, picks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IntakeGameParams {
    pub project: String,
    pub source: String,
}

/// `intake.pick`: what the user wants from one area of a game (unset: no choice yet).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct IntakePickParams {
    pub project: String,
    pub source: String,
    pub area: String,
    #[serde(default)]
    pub pick: Option<mosim_intake::study::Pick>,
}

/// `intake.table`: a few rows of one decoded table, for a Scan card's sample.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct IntakeTableParams {
    pub project: String,
    pub source: String,
    /// Unset: the list of tables.
    #[serde(default)]
    pub table: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
    /// A word or number to find in every table and the game's text.
    #[serde(default)]
    pub find: Option<String>,
}

/// One table of a source's index.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IntakeTableInfo {
    pub name: String,
    pub rows: u32,
    pub kind: String,
    pub columns: u32,
}

/// Tables of a source, or rows of one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IntakeTable {
    pub tables: Vec<IntakeTableInfo>,
    #[ts(optional)]
    pub table: Option<String>,
    pub columns: Vec<String>,
    #[ts(type = "unknown[][]")]
    pub rows: Vec<Vec<serde_json::Value>>,
    /// Where `find` was found (`TbHat.name: Paper cap`).
    pub found: Vec<String>,
}

/// `build.target.create`: a new target from a platform's template (doc 16).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildTargetCreateParams {
    pub project: String,
    pub platform: mosim_build::PlatformId,
    /// Defaults to the platform (and store): `web`, `web-itch`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub store: Option<String>,
}

/// `build.target.save`: writes a target (the build number on disk is kept).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildTargetSaveParams {
    pub project: String,
    pub target: Box<mosim_build::Target>,
}

/// `build.platform.switch`: the active platform, and the target and profile used there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildSwitchParams {
    pub project: String,
    pub platform: mosim_build::PlatformId,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<mosim_build::Profile>,
}

/// A target of a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildTargetParams {
    pub project: String,
    pub target: String,
}

/// `build.run`: builds a target. Returns once the build has started, or when it ends with `wait`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildRunParams {
    pub project: String,
    pub target: String,
    /// Default `release`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<mosim_build::Profile>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<bool>,
    /// Who asked: `user` (default), `agent`, `cli`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// Run it on this device after it builds (install and launch; an emulator that is off is
    /// booted first).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
}

/// `build.agent`: starts a Build agent job on a target (doc 16, Agents in Build).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildAgentParams {
    pub project: String,
    pub target: String,
    pub job: mosim_build::agents::AgentJob,
    /// The build a fix or an optimization is about (default: the last failed or measured one).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<String>,
    /// What the user typed with it in Ask Mosim, added to the job's task.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// `build.apply`: a 0-token fix from a Ready row (`capabilities`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildApplyParams {
    pub project: String,
    pub target: String,
    pub fix: String,
}

/// `build.host.save`: a computer that builds what this one can't (a Mac for iOS), with its
/// token (kept in the keychain; empty keeps the one saved).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildHostSaveParams {
    pub host: mosim_build::remote::BuildHost,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

/// What `build.apply` changed, one line each.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildApplied {
    pub changes: Vec<String>,
}

/// One build of a target; no `build` means the latest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildGetParams {
    pub project: String,
    pub target: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<String>,
}

/// A build's log, and the `project/<id>/build/log` topic (the running or last build).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildLog {
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub running: bool,
    pub lines: Vec<String>,
}

/// A tool of the Toolchains list (`toolchain.install`, `toolchain.forget`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolParams {
    pub tool: String,
}

/// `toolchain.locate`: use the tool at `path` (a JDK home, an SDK folder).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolLocateParams {
    pub tool: String,
    pub path: String,
}

/// `toolchain.accept`: the licences the user accepted, each by a click.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LicenceAcceptParams {
    pub ids: Vec<String>,
}

/// `toolchain.repair`: re-checks every tool, and clears a target's build caches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RepairParams {
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

/// What Repair did, one line each.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RepairResult {
    pub done: Vec<String>,
}

/// `device.action`: a Device page button for a device (and a target's app).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceActionParams {
    pub device: String,
    pub action: mosim_build::devices::DeviceAction,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// The build to install (default: the newest APK).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceActionResult {
    pub message: String,
    /// A file it saved (project-relative when inside the project).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
}

/// `device.pair`: Wireless debugging › Pair with code. `connect` is the address shown above the
/// code on the phone (for phones that don't connect by themselves).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DevicePairParams {
    pub host: String,
    pub code: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connect: Option<String>,
}

/// `device.connect`: a phone already paired, at `addr` (`192.168.1.20:41235`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceConnectParams {
    pub addr: String,
}

/// `device.logs`: the recent log of a target's app on a device (the CLI's `mosim device log`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceLogsParams {
    pub project: String,
    pub target: String,
    pub device: String,
    /// Only the last N lines (default 200).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tail: Option<u32>,
    /// Only this level and above.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<mosim_build::devices::LogLevel>,
}

/// `gen.run`: one paid generation made by Mosim (`mosim gen`), priced and added to `session`.
/// Which provider's models to list, for which kind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GenModelsParams {
    pub provider: String,
    /// `image`, `video`, `sfx`…
    pub kind: String,
}

/// A service Mosim can call directly (Settings · Agent).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GenProvider {
    pub id: String,
    pub label: String,
    /// `image`, `video`, `sfx`, `music`, `voice`.
    pub kinds: Vec<String>,
    /// The key it uses (a name in `keys.state`).
    pub key: String,
    /// The model it uses per kind when none is picked; none when the model follows the kind.
    pub default_models: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GenParams {
    pub project: String,
    /// `sfx`, `music`, `voice` (ElevenLabs) or `video` (Seedance).
    pub kind: String,
    pub prompt: String,
    /// Project-relative output path; the extension is added when missing. With `count` > 1
    /// the files are `<name>-1.mp3`, `<name>-2.mp3`…
    pub out: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seconds: Option<f64>,
    /// Project-relative first-frame image (video).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    #[serde(default)]
    pub options: std::collections::BTreeMap<String, String>,
    /// The session it's for (`MOSIM_SESSION`): its cost goes up by what this cost.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GenResult {
    /// Project-relative files written.
    pub files: Vec<String>,
    pub usd: f64,
    pub estimated: bool,
    /// One line per file: what it was and its credits or tokens.
    pub details: Vec<String>,
}
