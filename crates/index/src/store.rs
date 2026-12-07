//! The SQLite schema and writes. Everything is keyed by file path, so updating a file is
//! "delete its rows, insert its new facts" inside one transaction.

use std::fmt::Write as _;

use rusqlite::{Connection, Transaction, params};

use crate::facts::{FileEntry, FileFacts};

/// Bump when the schema or what analyzers extract changes; the index then rebuilds itself.
pub const SCHEMA_VERSION: i32 = 22;

const SCHEMA: &str = "
CREATE TABLE files (
  path  TEXT PRIMARY KEY,
  class TEXT NOT NULL,
  size  INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  role  TEXT,
  error_line INTEGER
);
CREATE TABLE items (
  ref      TEXT NOT NULL,
  kind     TEXT NOT NULL,
  id       TEXT NOT NULL,
  path     TEXT NOT NULL,
  line     INTEGER,
  category TEXT,
  title    TEXT
);
CREATE INDEX items_ref ON items(ref);
CREATE INDEX items_path ON items(path);
CREATE TABLE refs (
  to_ref    TEXT NOT NULL,
  kind      TEXT NOT NULL,
  id        TEXT NOT NULL,
  from_path TEXT NOT NULL,
  from_ref  TEXT,
  line      INTEGER,
  col       INTEGER,
  source    TEXT NOT NULL,
  snippet   TEXT
);
CREATE INDEX refs_to ON refs(to_ref);
CREATE INDEX refs_path ON refs(from_path);
CREATE TABLE symbols (
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL
);
CREATE INDEX symbols_path ON symbols(path);
CREATE TABLE imports (
  path TEXT NOT NULL,
  spec TEXT NOT NULL
);
CREATE INDEX imports_path ON imports(path);
CREATE TABLE assets (
  path   TEXT PRIMARY KEY,
  kind   TEXT NOT NULL,
  bytes  INTEGER NOT NULL,
  width  INTEGER,
  height INTEGER
);
CREATE TABLE states (
  layout TEXT NOT NULL,
  state  TEXT NOT NULL,
  path   TEXT NOT NULL,
  ord    INTEGER NOT NULL
);
CREATE INDEX states_path ON states(path);
CREATE INDEX states_layout ON states(layout);
CREATE TABLE caps (
  path    TEXT NOT NULL,
  cap     TEXT NOT NULL,
  line    INTEGER NOT NULL,
  snippet TEXT
);
CREATE INDEX caps_path ON caps(path);
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
";

const TABLES: [&str; 9] = [
    "files", "items", "refs", "symbols", "imports", "assets", "states", "caps", "meta",
];

/// Opens or creates the database, rebuilding the schema when its version is stale.
pub fn prepare(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF;",
    )?;
    let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version != SCHEMA_VERSION {
        let mut sql = String::new();
        for table in TABLES {
            let _ = write!(sql, "DROP TABLE IF EXISTS {table};");
        }
        sql.push_str(SCHEMA);
        let _ = write!(sql, "PRAGMA user_version = {SCHEMA_VERSION};");
        conn.execute_batch(&sql)?;
    }
    Ok(())
}

/// Removes every row a file contributed.
pub fn delete_file(tx: &Transaction<'_>, path: &str) -> rusqlite::Result<()> {
    for sql in [
        "DELETE FROM files WHERE path = ?1",
        "DELETE FROM items WHERE path = ?1",
        "DELETE FROM refs WHERE from_path = ?1",
        "DELETE FROM symbols WHERE path = ?1",
        "DELETE FROM imports WHERE path = ?1",
        "DELETE FROM assets WHERE path = ?1",
        "DELETE FROM states WHERE path = ?1",
        "DELETE FROM caps WHERE path = ?1",
    ] {
        tx.prepare_cached(sql)?.execute([path])?;
    }
    Ok(())
}

/// Replaces a file's rows with `facts`.
pub fn write_file(
    tx: &Transaction<'_>,
    entry: &FileEntry,
    facts: &FileFacts,
) -> rusqlite::Result<()> {
    delete_file(tx, &entry.path)?;
    tx.prepare_cached(
        "INSERT INTO files (path, class, size, mtime, role, error_line) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?
    .execute(params![
        entry.path,
        entry.class.as_str(),
        i64::try_from(entry.size).unwrap_or(i64::MAX),
        entry.mtime,
        facts.role,
        facts.parse_error
    ])?;
    let mut items = tx.prepare_cached(
        "INSERT INTO items (ref, kind, id, path, line, category, title) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )?;
    for item in &facts.items {
        items.execute(params![
            format!("{}:{}", item.kind, item.id),
            item.kind,
            item.id,
            entry.path,
            item.line,
            item.category,
            item.title
        ])?;
    }
    let mut refs = tx.prepare_cached(
        "INSERT INTO refs (to_ref, kind, id, from_path, from_ref, line, col, source, snippet)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )?;
    for r in &facts.refs {
        refs.execute(params![
            format!("{}:{}", r.kind, r.id),
            r.kind,
            r.id,
            entry.path,
            r.from_ref,
            r.line,
            r.col,
            r.source.as_str(),
            r.snippet
        ])?;
    }
    let mut symbols =
        tx.prepare_cached("INSERT INTO symbols (path, name, kind, line) VALUES (?1, ?2, ?3, ?4)")?;
    for s in &facts.symbols {
        symbols.execute(params![entry.path, s.name, s.kind, s.line])?;
    }
    let mut imports = tx.prepare_cached("INSERT INTO imports (path, spec) VALUES (?1, ?2)")?;
    for spec in &facts.imports {
        imports.execute(params![entry.path, spec])?;
    }
    let mut caps =
        tx.prepare_cached("INSERT INTO caps (path, cap, line, snippet) VALUES (?1, ?2, ?3, ?4)")?;
    for c in &facts.caps {
        caps.execute(params![entry.path, c.cap, c.line, c.snippet])?;
    }
    if let Some(asset) = &facts.asset {
        tx.prepare_cached(
            "INSERT INTO assets (path, kind, bytes, width, height) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?
        .execute(params![
            asset.path,
            asset.kind.as_str(),
            i64::try_from(asset.bytes).unwrap_or(i64::MAX),
            asset.width,
            asset.height
        ])?;
    }
    if let Some((layout, names)) = &facts.states {
        let mut states = tx.prepare_cached(
            "INSERT INTO states (layout, state, path, ord) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for (ord, name) in names.iter().enumerate() {
            states.execute(params![
                layout,
                name,
                entry.path,
                i64::try_from(ord).unwrap_or(i64::MAX)
            ])?;
        }
    }
    Ok(())
}
