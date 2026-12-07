//! What goes into a task's session when the user acts on the task from Mosim.

/// What Continue types into a stopped session.
pub const CONTINUE: &str = "Continue where you left off.";

/// The user unblocked the task, with their `answer` when they gave one.
#[must_use]
pub fn unblocked(blockers: &[String], answer: &str) -> String {
    let list = blockers
        .iter()
        .map(|b| format!("- {b}"))
        .collect::<Vec<_>>()
        .join("\n");
    let answer = answer.trim();
    if answer.is_empty() {
        format!(
            "The user says they fixed what blocked this task:\n{list}\n\nCheck the fix is in place and finish what it held back, then run `mosim done`. If you can't see the fix, don't search for it or guess: record the blocker again with `mosim task block` and end."
        )
    } else {
        format!(
            "The user answered what blocked this task:\n{list}\n\nTheir answer: {answer}\n\nFinish what it held back, then run `mosim done`."
        )
    }
}

/// The user commented on the task.
#[must_use]
pub fn task_comment(text: &str) -> String {
    format!("Comment on the task: {text}")
}
