//! Small filesystem helpers shared by the Mosim crates.

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::error::{Error, Result};

/// Every file under `dir`, folders followed (a link to one counts as one), in directory order.
/// `skip_dir` is given each folder's name; true leaves that folder out. A missing `dir` has none.
pub fn files_under(dir: &Path, skip_dir: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    fn go(dir: &Path, skip: &dyn Fn(&str) -> bool, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                if !skip(&entry.file_name().to_string_lossy()) {
                    go(&path, skip, out);
                }
            } else {
                out.push(path);
            }
        }
    }
    let mut out = Vec::new();
    go(dir, &skip_dir, &mut out);
    out
}

/// Reads a UTF-8 file, mapping errors to [`Error::Io`].
pub fn read_to_string(path: &Path) -> Result<String> {
    std::fs::read_to_string(path).map_err(|e| Error::io(path, e))
}

/// Reads and parses a JSON file.
pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let text = read_to_string(path)?;
    serde_json::from_str(&text).map_err(|source| Error::Json {
        path: path.to_owned(),
        source,
    })
}

/// Writes `contents` atomically: to a sibling temp file first, then renamed over `path`, so a
/// watcher (or the game's hot reload) never sees a half-written file. Each write has its own temp
/// file, so two writes of the same path at once can't rename each other's away.
pub fn write_atomic(path: &Path, contents: &[u8]) -> Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
    }
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_file_name(format!(".{file_name}.{}-{n}.mosim-tmp", std::process::id()));
    std::fs::write(&tmp, contents).map_err(|e| Error::io(&tmp, e))?;
    std::fs::rename(&tmp, path).map_err(|e| Error::io(path, e))
}

/// Serializes `value` as pretty JSON (2-space indent, trailing newline) and writes it atomically.
pub fn write_json<T: serde::Serialize + ?Sized>(path: &Path, value: &T) -> Result<()> {
    let mut text = serde_json::to_string_pretty(value).map_err(|source| Error::Json {
        path: path.to_owned(),
        source,
    })?;
    text.push('\n');
    write_atomic(path, text.as_bytes())
}

/// Joins a project-relative path onto `root`, refusing absolute paths and `..` components.
pub fn join_inside(root: &Path, relative: &str) -> Result<PathBuf> {
    let rel = Path::new(relative);
    let safe = rel
        .components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if !safe || relative.is_empty() {
        return Err(Error::OutsideProject(relative.to_owned()));
    }
    Ok(root.join(rel))
}

/// The path of `path` relative to `root`, with `/` separators on every OS.
#[must_use]
pub fn relative_slash(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let parts: Vec<_> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect();
    Some(parts.join("/"))
}

/// Line width [`format_json`] keeps inline arrays within (Biome's width).
const JSON_WIDTH: usize = 100;

/// Formats JSON the way content files are written by hand and by Biome: 2-space indent, objects
/// expanded, arrays of plain values on one line when they fit (`"size": [640, 960]`), and a
/// trailing newline. Mosim's own edits use it so a drag doesn't reformat the whole file.
#[must_use]
pub fn format_json(value: &serde_json::Value) -> String {
    let mut out = String::new();
    write_value(&mut out, value, 0, 0);
    out.push('\n');
    out
}

fn write_value(out: &mut String, value: &serde_json::Value, indent: usize, used: usize) {
    use serde_json::Value;
    match value {
        Value::Object(map) if !map.is_empty() => {
            out.push_str("{\n");
            let pad = " ".repeat(indent + 2);
            for (i, (key, v)) in map.iter().enumerate() {
                let key = serde_json::to_string(key).unwrap_or_default();
                out.push_str(&pad);
                out.push_str(&key);
                out.push_str(": ");
                write_value(out, v, indent + 2, indent + 2 + key.len() + 2);
                if i + 1 < map.len() {
                    out.push(',');
                }
                out.push('\n');
            }
            out.push_str(&" ".repeat(indent));
            out.push('}');
        }
        Value::Array(items) if !items.is_empty() => {
            let flat = items.iter().all(|v| !v.is_object() && !v.is_array());
            let inline = serde_json::to_string(value)
                .unwrap_or_default()
                .replace(',', ", ");
            // `", "` inside strings would be changed by the replace above; only inline plain
            // numbers, bools and strings without commas.
            let safe = items
                .iter()
                .all(|v| v.as_str().is_none_or(|s| !s.contains(',')));
            if flat && safe && used + inline.len() < JSON_WIDTH {
                out.push_str(&inline);
                return;
            }
            out.push_str("[\n");
            let pad = " ".repeat(indent + 2);
            for (i, v) in items.iter().enumerate() {
                out.push_str(&pad);
                write_value(out, v, indent + 2, indent + 2);
                if i + 1 < items.len() {
                    out.push(',');
                }
                out.push('\n');
            }
            out.push_str(&" ".repeat(indent));
            out.push(']');
        }
        other => out.push_str(&serde_json::to_string(other).unwrap_or_default()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_inside_rejects_escapes() {
        let root = Path::new("/game");
        assert!(join_inside(root, ".mosim/content/ui/shop.layout.json").is_ok());
        assert!(join_inside(root, "../etc/passwd").is_err());
        assert!(join_inside(root, "/etc/passwd").is_err());
        assert!(join_inside(root, ".mosim/content/../../x").is_err());
        assert!(join_inside(root, "").is_err());
    }
}
