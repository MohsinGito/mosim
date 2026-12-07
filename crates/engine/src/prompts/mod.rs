//! Every word Mosim adds to an agent's context, one file per situation. Each takes the details
//! in and returns the finished text; the long guides stay as text in `sections/`
//! (`core-brief.md`, `make-brief.md`, `draw-brief.md`, each tab's `skill.md`) and these fill in the
//! blanks. `docs/insights/scenarios/` shows what each one sends.
//!
//! Two layers:
//!
//! - **Base**, set once when a session starts and re-sent with every step (the system prompt):
//!   [`brief`] compiles it; [`start`] adds the task to it and picks the first message, also for a
//!   session that takes over ([`start::handoff`]). A release's tasks, plans and the roadmap are written by [`task`].
//! - **Per message**, out of sight through the CLI's prompt hook: where the user is ([`here`]),
//!   their comments ([`comments`]), values they set by hand ([`hand_edit`]). Mosim's own messages
//!   into a running session: when its build failed ([`checks`]), on a task ([`task_reply`]); a long one is typed as one line pointing at a file ([`note`]).
//!
//! The task of a job a button starts is written by its feature: the design board
//! (`design::board_task`), art (`art::draw_task`), intake (`mosim_intake::jobs`), build
//! (`mosim_build::agents`), and the editor's buttons (`apps/web`, a job's `task`).

pub mod brief;
pub mod checks;
pub mod comments;
pub mod hand_edit;
pub mod here;
pub mod note;
pub mod start;
pub mod task;
pub mod task_reply;

/// Problems listed in one message, at most.
pub const MAX_PROBLEMS: usize = 8;

/// `- a\n- b`, the first [`MAX_PROBLEMS`].
#[must_use]
pub fn problem_list(problems: &[String]) -> String {
    problems
        .iter()
        .take(MAX_PROBLEMS)
        .map(|p| format!("- {p}"))
        .collect::<Vec<_>>()
        .join("\n")
}
