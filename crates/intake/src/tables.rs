//! `index/tables.db`: every decoded table of an app source in one SQLite file, the way agents
//! query it (`mosim ref sql|table|find|uses`), never reading tables whole.
//!
//! - One SQL table per decoded table, named as the game names it (`"TbItem"`); scalar cells keep
//!   their type, lists and objects are JSON text.
//! - `_tables`: name, producer, rows, columns and kind (`content`, `config`, `narrative`,
//!   `level`). Narrative tables are split out of digests: they are queried, not read.
//! - `_text`: localization recovered from text tables (`key`, `lang`, `text`); a column whose
//!   values are mostly text keys gets an English twin (`name` → `name_en`).
//! - `_coverage`: per table, rows decoded and bytes left over.
//! - `_meta`: counts for Scan (`english_share`, …).
//!
//! `overrides.json` (curation, never overwritten by a re-run) excludes, renames or forces the kind
//! of a table: `{ "exclude": ["TbDebug"], "rename": { "TbA": "Items" }, "kind": { "TbX": "config" } }`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use mosim_project::fsutil;
use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::app::Coverage;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Overrides {
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default)]
    pub rename: BTreeMap<String, String>,
    #[serde(default)]
    pub kind: BTreeMap<String, String>,
    /// System routing fixes: table → system id (wins over `routes.json`).
    #[serde(default)]
    pub system: BTreeMap<String, String>,
}

#[must_use]
pub fn overrides(source: &Path) -> Overrides {
    fsutil::read_json(&source.join("overrides.json")).unwrap_or_default()
}

#[must_use]
pub fn db_path(source: &Path) -> PathBuf {
    source.join("index/tables.db")
}

/// What the index holds, for Scan.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Summary {
    pub tables: u64,
    pub rows: u64,
    pub by_kind: BTreeMap<String, u64>,
    pub text_keys: u64,
    /// Share of narrative text that is English (0–1), when there is narrative text.
    pub english_share: Option<f64>,
    /// Columns that got an English twin.
    pub joined: u64,
}

/// One table as routing and digests see it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TableInfo {
    pub name: String,
    pub producer: String,
    pub rows: u64,
    pub columns: Vec<String>,
    pub kind: String,
}

fn kind_of(name: &str, rows: &[Value]) -> &'static str {
    let n = name.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    if has(&[
        "dialog", "story", "plot", "talk", "chat", "speech", "narrat", "cutscene", "subtitle",
        "voice",
    ]) {
        return "narrative";
    }
    if has(&[
        "level", "stage", "chapter", "wave", "mission", "dungeon", "map",
    ]) {
        return "level";
    }
    if has(&[
        "const", "config", "setting", "global", "param", "switch", "define",
    ]) && rows.len() < 400
    {
        return "config";
    }
    // Long prose in most rows: narrative even when the name doesn't say.
    let (mut strings, mut long) = (0, 0);
    for r in rows.iter().take(200) {
        for v in r.as_object().into_iter().flat_map(|o| o.values()) {
            if let Some(s) = v.as_str() {
                strings += 1;
                if s.chars().count() > 80 {
                    long += 1;
                }
            }
        }
    }
    if strings > 20 && long * 3 > strings {
        return "narrative";
    }
    "content"
}

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x3040..=0x30ff | 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xac00..=0xd7af | 0xf900..=0xfaff)
}

/// Language of a column name (`en`, `english`, `text_en` → `en`).
fn lang_of(col: &str) -> Option<&'static str> {
    let c = col.to_ascii_lowercase();
    let c = c
        .trim_start_matches("text_")
        .trim_start_matches("lang_")
        .trim_end_matches("_text");
    Some(match c {
        "en" | "en_us" | "en-us" | "english" | "eng" => "en",
        "zh" | "zh_cn" | "cn" | "chinese" | "zh-cn" | "zhcn" => "zh",
        "zh_tw" | "tw" | "zh-tw" => "zh-tw",
        "ja" | "jp" | "japanese" => "ja",
        "ko" | "kr" | "korean" => "ko",
        "de" | "german" => "de",
        "fr" | "french" => "fr",
        "es" | "spanish" => "es",
        "pt" | "portuguese" | "pt_br" => "pt",
        "ru" | "russian" => "ru",
        _ => return None,
    })
}

/// Text rows of a table that looks like localization: `(key, lang, text)`.
fn text_rows(name: &str, rows: &[Value]) -> Vec<(String, String, String)> {
    let Some(first) = rows.first().and_then(Value::as_object) else {
        return Vec::new();
    };
    let cols: Vec<&String> = first.keys().collect();
    let key_col = cols
        .iter()
        .find(|c| {
            matches!(
                c.to_ascii_lowercase().as_str(),
                "key" | "id" | "textid" | "text_id" | "k"
            )
        })
        .or_else(|| cols.first())
        .copied();
    let Some(key_col) = key_col else {
        return Vec::new();
    };
    let langs: Vec<(&String, &str)> = cols
        .iter()
        .filter_map(|c| lang_of(c).map(|l| (*c, l)))
        .collect();
    let n = name.to_ascii_lowercase();
    let named_text = ["lang", "i18n", "locali", "language", "text", "string"]
        .iter()
        .any(|w| n.contains(w));
    let pairs: Vec<(&String, &str)> = if !langs.is_empty() {
        langs
    } else if named_text && cols.len() == 2 {
        // `{ key, value }` in a table named for text: the language is in the name, or English.
        let lang = ["zh", "cn", "ja", "ko", "de", "fr", "es", "ru"]
            .iter()
            .find(|l| n.ends_with(&format!("_{l}")))
            .map_or("en", |l| if *l == "cn" { "zh" } else { l });
        cols.iter()
            .filter(|c| *c != &key_col)
            .map(|c| (*c, lang))
            .collect()
    } else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for r in rows {
        let Some(o) = r.as_object() else { continue };
        let key = match o.get(key_col) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => continue,
        };
        for (col, lang) in &pairs {
            if let Some(t) = o
                .get(*col)
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty())
            {
                out.push((key.clone(), (*lang).to_owned(), t.to_owned()));
            }
        }
    }
    out
}

fn key_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// Adds `<col>_en` to columns whose values are mostly English text keys.
fn join_english(rows: &mut [Value], english: &HashMap<String, String>) -> u64 {
    if english.is_empty() || rows.is_empty() {
        return 0;
    }
    let cols: Vec<String> = rows[0]
        .as_object()
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default();
    let mut joined = 0;
    for col in cols {
        if col.ends_with("_en") || lang_of(&col).is_some() {
            continue;
        }
        let sample: Vec<String> = rows
            .iter()
            .take(300)
            .filter_map(|r| r.get(&col).and_then(key_string))
            .collect();
        // Small integers are ids of everything; only join when the hit rate is high and varied.
        let distinct: HashSet<&String> = sample.iter().collect();
        if distinct.len() < 3 {
            continue;
        }
        let hits = distinct
            .iter()
            .filter(|k| english.contains_key(**k))
            .count();
        if hits * 10 < distinct.len() * 6 {
            continue;
        }
        let twin = format!("{col}_en");
        for r in rows.iter_mut() {
            let text = r
                .get(&col)
                .and_then(key_string)
                .and_then(|k| english.get(&k).cloned());
            if let (Some(o), Some(t)) = (r.as_object_mut(), text) {
                o.insert(twin.clone(), Value::String(t));
            }
        }
        joined += 1;
    }
    joined
}

fn sql_value(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as S;
    match v {
        Value::Null => S::Null,
        Value::Bool(b) => S::Integer(i64::from(*b)),
        Value::Number(n) => n
            .as_i64()
            .map_or_else(|| S::Real(n.as_f64().unwrap_or(0.0)), S::Integer),
        Value::String(s) => S::Text(s.clone()),
        other => S::Text(other.to_string()),
    }
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Builds `index/tables.db` from every `raw/<producer>/tables/*.json`. Returns what it holds.
#[allow(clippy::too_many_lines)]
pub fn build(source: &Path, coverage: &[Coverage]) -> Result<Summary, String> {
    let ov = overrides(source);
    let raw = source.join("raw");
    let mut inputs: Vec<(String, String, PathBuf)> = Vec::new();
    let Ok(producers) = std::fs::read_dir(&raw) else {
        return Ok(Summary::default());
    };
    let mut producers: Vec<PathBuf> = producers.flatten().map(|e| e.path()).collect();
    producers.sort();
    let mut seen = HashSet::new();
    // Engine producers first: a table they decoded wins over the generic copy of the same name.
    producers.sort_by_key(|p| p.file_name().is_some_and(|n| n == "generic"));
    for p in producers {
        let producer = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let Ok(files) = std::fs::read_dir(p.join("tables")) else {
            continue;
        };
        let mut files: Vec<PathBuf> = files.flatten().map(|e| e.path()).collect();
        files.sort();
        for f in files {
            if f.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let stem = f
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            if stem.starts_with('_') || ov.exclude.contains(&stem) {
                continue;
            }
            let name = ov.rename.get(&stem).cloned().unwrap_or(stem);
            if seen.insert(name.to_ascii_lowercase()) {
                inputs.push((name, producer.clone(), f));
            }
        }
    }
    let db = db_path(source);
    if let Some(dir) = db.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = db.with_extension("db.tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut conn = Connection::open(&tmp).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
         CREATE TABLE _tables(name TEXT PRIMARY KEY, producer TEXT, rows INTEGER, cols TEXT, kind TEXT);
         CREATE TABLE _text(key TEXT, lang TEXT, text TEXT);
         CREATE INDEX _text_key ON _text(key, lang);
         CREATE TABLE _coverage(name TEXT, rows INTEGER, bytes_left INTEGER, ok INTEGER);
         CREATE TABLE _meta(key TEXT PRIMARY KEY, value TEXT);",
    )
    .map_err(|e| e.to_string())?;

    // Pass 1: load, find localization.
    let mut loaded: Vec<(String, String, Vec<Value>, bool)> = Vec::new();
    let mut texts: Vec<(String, String, String)> = Vec::new();
    for (name, producer, file) in inputs {
        let Ok(bytes) = std::fs::read(&file) else {
            continue;
        };
        let Ok(Value::Array(rows)) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        let rows: Vec<Value> = rows
            .into_iter()
            .map(|r| {
                if r.is_object() {
                    r
                } else {
                    serde_json::json!({ "value": r })
                }
            })
            .collect();
        let found = text_rows(&name, &rows);
        let is_text = !found.is_empty();
        texts.extend(found);
        loaded.push((name, producer, rows, is_text));
    }
    let english: HashMap<String, String> = texts
        .iter()
        .filter(|(_, l, _)| l == "en")
        .map(|(k, _, t)| (k.clone(), t.clone()))
        .collect();

    let mut summary = Summary::default();
    let (mut narrative_strings, mut narrative_english) = (0u64, 0u64);
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for (name, producer, mut rows, is_text) in loaded {
        if !is_text {
            summary.joined += join_english(&mut rows, &english);
        }
        let mut cols: Vec<String> = Vec::new();
        let mut col_set = HashSet::new();
        for r in &rows {
            for k in r.as_object().into_iter().flat_map(|o| o.keys()) {
                if col_set.insert(k.clone()) {
                    cols.push(k.clone());
                }
            }
        }
        if cols.is_empty() {
            continue;
        }
        let kind = ov
            .kind
            .get(&name)
            .map_or_else(|| kind_of(&name, &rows).to_owned(), Clone::clone);
        if kind == "narrative" {
            for r in rows.iter().take(2000) {
                for s in r
                    .as_object()
                    .into_iter()
                    .flat_map(|o| o.values())
                    .filter_map(Value::as_str)
                {
                    if s.chars().any(char::is_alphabetic) {
                        narrative_strings += 1;
                        if !s.chars().any(is_cjk) {
                            narrative_english += 1;
                        }
                    }
                }
            }
        }
        let col_defs: Vec<String> = cols.iter().map(|c| quote(c)).collect();
        tx.execute_batch(&format!(
            "CREATE TABLE {}({});",
            quote(&name),
            col_defs.join(", ")
        ))
        .map_err(|e| format!("{name}: {e}"))?;
        {
            let placeholders = vec!["?"; cols.len()].join(", ");
            let mut stmt = tx
                .prepare(&format!(
                    "INSERT INTO {} VALUES ({placeholders})",
                    quote(&name)
                ))
                .map_err(|e| e.to_string())?;
            for r in &rows {
                let values: Vec<rusqlite::types::Value> = cols
                    .iter()
                    .map(|c| r.get(c).map_or(rusqlite::types::Value::Null, sql_value))
                    .collect();
                stmt.execute(rusqlite::params_from_iter(values))
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.execute(
            "INSERT INTO _tables VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                name,
                producer,
                i64::try_from(rows.len()).unwrap_or(i64::MAX),
                serde_json::to_string(&cols).unwrap_or_default(),
                kind
            ],
        )
        .map_err(|e| e.to_string())?;
        summary.tables += 1;
        summary.rows += rows.len() as u64;
        *summary.by_kind.entry(kind).or_default() += 1;
    }
    {
        let mut stmt = tx
            .prepare("INSERT INTO _text VALUES (?1, ?2, ?3)")
            .map_err(|e| e.to_string())?;
        for (k, l, t) in &texts {
            stmt.execute(params![k, l, t]).map_err(|e| e.to_string())?;
        }
        let mut stmt = tx
            .prepare("INSERT INTO _coverage VALUES (?1, ?2, ?3, ?4)")
            .map_err(|e| e.to_string())?;
        for c in coverage {
            stmt.execute(params![
                c.table,
                i64::try_from(c.rows).unwrap_or(i64::MAX),
                i64::try_from(c.bytes_left).unwrap_or(i64::MAX),
                c.ok
            ])
            .map_err(|e| e.to_string())?;
        }
    }
    summary.text_keys = english.len() as u64;
    #[allow(clippy::cast_precision_loss)]
    if narrative_strings > 0 {
        summary.english_share = Some(narrative_english as f64 / narrative_strings as f64);
    }
    tx.execute(
        "INSERT INTO _meta VALUES ('summary', ?1)",
        params![serde_json::to_string(&summary).unwrap_or_default()],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    drop(conn);
    std::fs::rename(&tmp, &db).map_err(|e| e.to_string())?;
    Ok(summary)
}

/// Opens a source's index read-only (agents' queries can't change it).
pub fn open(source: &Path) -> Result<Connection, String> {
    let path = db_path(source);
    if !path.is_file() {
        return Err(format!(
            "{} has no tables (scan the source first)",
            source.display()
        ));
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA query_only = 1;")
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

/// Every table but the `_` ones.
pub fn tables(conn: &Connection) -> Vec<TableInfo> {
    let Ok(mut stmt) =
        conn.prepare("SELECT name, producer, rows, cols, kind FROM _tables ORDER BY name")
    else {
        return Vec::new();
    };
    stmt.query_map([], |r| {
        let cols: String = r.get(3)?;
        Ok(TableInfo {
            name: r.get(0)?,
            producer: r.get(1)?,
            rows: u64::try_from(r.get::<_, i64>(2)?).unwrap_or(0),
            columns: serde_json::from_str(&cols).unwrap_or_default(),
            kind: r.get(4)?,
        })
    })
    .map(|rows| rows.flatten().collect())
    .unwrap_or_default()
}

/// The summary written at build time.
#[must_use]
pub fn summary(conn: &Connection) -> Summary {
    conn.query_row("SELECT value FROM _meta WHERE key = 'summary'", [], |r| {
        r.get::<_, String>(0)
    })
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or_default()
}

/// Rows of a query as JSON objects, with the column names. At most `limit` rows.
pub fn query(
    conn: &Connection,
    sql: &str,
    limit: usize,
) -> Result<(Vec<String>, Vec<Vec<Value>>), String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    if !stmt.readonly() {
        return Err("only SELECT queries".to_owned());
    }
    let cols: Vec<String> = stmt.column_names().map(str::to_owned).collect();
    let n = cols.len();
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        if out.len() >= limit {
            break;
        }
        let mut row = Vec::with_capacity(n);
        for i in 0..n {
            use rusqlite::types::ValueRef;
            row.push(match r.get_ref(i).map_err(|e| e.to_string())? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(x) => Value::from(x),
                ValueRef::Real(x) => Value::from(x),
                ValueRef::Text(t) => {
                    let s = String::from_utf8_lossy(t).into_owned();
                    // JSON cells come back as JSON.
                    if s.starts_with(['[', '{']) {
                        serde_json::from_str(&s).unwrap_or(Value::String(s))
                    } else {
                        Value::String(s)
                    }
                }
                ValueRef::Blob(b) => Value::String(format!("<{} bytes>", b.len())),
            });
        }
        out.push(row);
    }
    Ok((cols, out))
}

/// Rows of one table, `limit` of them.
pub fn sample(
    conn: &Connection,
    table: &str,
    limit: usize,
) -> Result<(Vec<String>, Vec<Vec<Value>>), String> {
    query(
        conn,
        &format!("SELECT * FROM {} LIMIT {limit}", quote(table)),
        limit,
    )
}

/// The table names matching `name` (exact, then case-insensitive).
#[must_use]
pub fn resolve_table(conn: &Connection, name: &str) -> Option<String> {
    let all = tables(conn);
    all.iter()
        .find(|t| t.name == name)
        .or_else(|| all.iter().find(|t| t.name.eq_ignore_ascii_case(name)))
        .map(|t| t.name.clone())
}

/// Whether a value (as text) appears in a table (any column). Used to verify `table:` cites.
#[must_use]
pub fn contains(conn: &Connection, table: &str, needle: &str) -> bool {
    let Some(info) = tables(conn).into_iter().find(|t| t.name == table) else {
        return false;
    };
    let needle = crate::text::normalize(needle);
    if needle.is_empty() {
        return true;
    }
    if info
        .columns
        .iter()
        .any(|c| crate::text::normalize(c) == needle)
    {
        return true;
    }
    let Ok((_, rows)) = query(conn, &format!("SELECT * FROM {}", quote(table)), 200_000) else {
        return false;
    };
    rows.iter().flatten().any(|v| {
        let s = match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let s = crate::text::normalize(&s);
        s == needle || (needle.len() > 3 && s.contains(&needle))
    })
}

/// Free-text search over table names, columns and text cells.
pub fn find(conn: &Connection, text: &str, limit: usize) -> Vec<String> {
    let needle = text.to_lowercase();
    let mut out = Vec::new();
    for t in tables(conn) {
        if t.name.to_lowercase().contains(&needle) {
            out.push(format!("table {} ({} rows, {})", t.name, t.rows, t.kind));
        }
        let cols: Vec<&String> = t
            .columns
            .iter()
            .filter(|c| c.to_lowercase().contains(&needle))
            .collect();
        if !cols.is_empty() {
            out.push(format!(
                "columns {}.{}",
                t.name,
                cols.iter()
                    .map(|c| c.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        if out.len() >= limit {
            break;
        }
        // Text cells: one LIKE per text column, first hit per column.
        for c in &t.columns {
            let sql = format!(
                "SELECT {c}, rowid FROM {t} WHERE CAST({c} AS TEXT) LIKE ?1 LIMIT 1",
                c = quote(c),
                t = quote(&t.name)
            );
            let hit: Option<(String, i64)> = conn
                .query_row(&sql, [format!("%{text}%")], |r| {
                    Ok((
                        r.get::<_, rusqlite::types::Value>(0).map(|v| match v {
                            rusqlite::types::Value::Text(s) => s,
                            rusqlite::types::Value::Integer(i) => i.to_string(),
                            rusqlite::types::Value::Real(f) => f.to_string(),
                            _ => String::new(),
                        })?,
                        r.get(1)?,
                    ))
                })
                .ok();
            if let Some((v, row)) = hit {
                out.push(format!(
                    "{}.{} row {row}: {}",
                    t.name,
                    c,
                    crate::sources::clip(&v, 100)
                ));
                if out.len() >= limit {
                    return out;
                }
            }
        }
    }
    let mut stmt = conn
        .prepare("SELECT key, text FROM _text WHERE lang = 'en' AND text LIKE ?1 LIMIT 5")
        .ok();
    if let Some(stmt) = stmt.as_mut()
        && let Ok(rows) = stmt.query_map([format!("%{text}%")], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
    {
        for (k, t) in rows.flatten() {
            out.push(format!("text {k}: {}", crate::sources::clip(&t, 100)));
        }
    }
    out.truncate(limit);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tables_index_with_text_joined_and_kinds() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path();
        let t = src.join("raw/generic/tables");
        std::fs::create_dir_all(&t).unwrap();
        let w = |name: &str, v: Value| {
            std::fs::write(t.join(format!("{name}.json")), v.to_string()).unwrap();
        };
        w(
            "TbItem",
            json!([{"id":1,"name":"item_1","price":100},{"id":2,"name":"item_2","price":250},{"id":3,"name":"item_3","price":900}]),
        );
        w(
            "Language",
            json!([{"key":"item_1","en":"Sword","zh":"剑"},{"key":"item_2","en":"Shield","zh":"盾"},{"key":"item_3","en":"Bow","zh":"弓"}]),
        );
        w(
            "TbDialog",
            json!([{"id":1,"line":"Hello there"},{"id":2,"line":"你好"}]),
        );
        w("TbDebug", json!([{"a":1},{"a":2}]));
        std::fs::write(src.join("overrides.json"), r#"{"exclude":["TbDebug"]}"#).unwrap();
        let s = build(src, &[]).unwrap();
        assert_eq!(s.tables, 3);
        assert_eq!(s.joined, 1);
        assert_eq!(s.by_kind["narrative"], 1);
        assert!((s.english_share.unwrap() - 0.5).abs() < 1e-9);
        let conn = open(src).unwrap();
        let (_, rows) = query(&conn, "select name_en, price from TbItem where id = 2", 10).unwrap();
        assert_eq!(rows[0], [json!("Shield"), json!(250)]);
        assert!(query(&conn, "delete from TbItem", 10).is_err());
        assert!(contains(&conn, "TbItem", "250"));
        assert!(!contains(&conn, "TbItem", "9999"));
        assert!(
            find(&conn, "Shield", 10)
                .iter()
                .any(|l| l.contains("TbItem"))
        );
    }
}
