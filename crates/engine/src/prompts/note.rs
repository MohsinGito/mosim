//! Mosim's own message into a running session is typed as one line, so the CLI doesn't take it
//! as pasted text; a long one is kept in a file and the line points at it.

/// The longest note typed whole.
pub const LINE_MAX: usize = 240;

/// The line typed for a long note whose first line is `first`, kept at `path`.
#[must_use]
pub fn pointer(first: &str, path: &str) -> String {
    format!("Mosim: {first}. The full note is in `{path}`; read it and do what it says.")
}
