//! What one file contributes to the index. Produced by the analyzers, written by the store.

use crate::model::{Asset, FileClass, RefSource};

/// A definition found in a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemFact {
    pub kind: &'static str,
    pub id: String,
    pub line: Option<u32>,
    pub category: Option<String>,
    pub title: Option<String>,
}

/// A reference found in a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefFact {
    pub kind: &'static str,
    pub id: String,
    pub from_ref: Option<String>,
    pub line: Option<u32>,
    pub col: Option<u32>,
    pub source: RefSource,
    pub snippet: Option<String>,
}

/// A device capability the code uses (`navigator.vibrate(…)` → `vibrate`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapFact {
    pub cap: &'static str,
    pub line: u32,
    pub snippet: Option<String>,
}

/// An exported symbol.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SymbolFact {
    pub name: String,
    pub kind: &'static str,
    pub line: u32,
}

/// Everything the index stores for one file.
#[derive(Debug, Clone, Default)]
pub struct FileFacts {
    pub role: Option<String>,
    pub items: Vec<ItemFact>,
    pub refs: Vec<RefFact>,
    pub symbols: Vec<SymbolFact>,
    pub imports: Vec<String>,
    /// Device capabilities the code calls (stores ask for a permission per capability).
    pub caps: Vec<CapFact>,
    pub asset: Option<Asset>,
    /// `(layout id, state names)` for `.states.json` files.
    pub states: Option<(String, Vec<String>)>,
    /// 1-based line of the first syntax error in a code file that doesn't parse.
    pub parse_error: Option<u32>,
}

/// A file found by the walker, with what the store needs to detect changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEntry {
    pub path: String,
    pub class: FileClass,
    pub size: u64,
    pub mtime: i64,
}

/// 1-based line of the first occurrence of `needle` in `text`.
#[must_use]
pub fn line_of(text: &str, needle: &str) -> Option<u32> {
    let at = text.find(needle)?;
    let line = text[..at].bytes().filter(|b| *b == b'\n').count() + 1;
    u32::try_from(line).ok()
}

/// 1-based line of the first occurrence of `"value"` (a JSON string or key).
#[must_use]
pub fn line_of_json_string(text: &str, value: &str) -> Option<u32> {
    line_of(text, &format!("\"{value}\""))
}
