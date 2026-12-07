//! Values the user set by hand (doc 25): in a task's brief, and to a session that touched them.

/// The line a running session gets: `The user set Level.ts:2 x 640→700 by hand. Keep it.`
#[must_use]
pub fn notice(what: &str, was: &str, value: &str) -> String {
    format!("The user set {what} {was}→{value} by hand. Keep it.")
}

/// Under a task: the values set by hand in the files it touches, one `- Level.ts:2 dino x = 700`
/// line each. Empty when none.
#[must_use]
pub fn brief_lines(lines: &[String]) -> String {
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "Values the user set by hand (keep them unless the task says otherwise):\n{}",
        lines.join("\n")
    )
}
