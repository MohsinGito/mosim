//! Starting a session: what goes in the base besides the brief, and the first message.
//!
//! Where the CLI can take hidden text (CLIs with hidden context), the task rides in the base and the
//! terminal's first line is only the session's title. In the rest the task is the first message.

/// The base with the task under it.
#[must_use]
pub fn base_with_task(system: &str, task: &str) -> String {
    if task.trim().is_empty() {
        system.to_owned()
    } else {
        format!("{system}\n\n{}", task.trim())
    }
}

/// The first message when the task rides in the base: the session's title.
#[must_use]
pub fn first_message(title: &str) -> String {
    let title = title.trim();
    if title.is_empty() {
        "Go ahead.".to_owned()
    } else {
        title.to_owned()
    }
}

/// The task with something added under it (a handoff note).
#[must_use]
pub fn task_with(task: &str, extra: Option<&str>) -> String {
    match extra.map(str::trim).filter(|e| !e.is_empty()) {
        Some(extra) => format!("{task}\n\n{extra}"),
        None => task.to_owned(),
    }
}

/// Under the task of a session that takes over from one whose context ran long.
#[must_use]
pub fn handoff(note: &str) -> String {
    format!("Handoff note from the previous session:\n\n{}", note.trim())
}
