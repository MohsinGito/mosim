//! The Mosim index (plan doc 02, part 1): what exists in a game and where, built by Mosim and
//! never by agents.
//!
//! [`Index::refresh`] walks the project, re-analyzes only files whose size or mtime changed,
//! and stores definitions (`ui:shop`), references with <file:line> (code calls like
//! `ui.open('shop')` and content refs like `style: "title"`), exported symbols, imports, folder
//! roles and assets in `.mosim/local/index.db`. The queries behind the editor's search, uses,
//! `missing` and `map` read from it.

mod code;
mod content;
mod facts;
mod markdown;
pub mod model;
mod scan;
pub mod sites;
pub mod skin;
mod store;
mod studio;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use rayon::prelude::*;
use rusqlite::{Connection, OptionalExtension, Row, params};
use thiserror::Error;

pub use code::{
    ACTIONS_DIR, ActionMeta, Lang, SCENARIOS_DIR, ScenarioMeta, action_id, action_meta, file_role,
    scenario_group, scenario_id, scenario_meta, scene_file_id,
};
pub use markdown::{frontmatter, inline_list};
pub use model::*;
pub use scan::{ScanConfig, owned_content, scene_files};

/// Errors from the index.
#[derive(Debug, Error)]
pub enum Error {
    #[error("index database: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("{path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Reference kinds whose missing definitions [`Index::missing`] reports.
const MISSING_KINDS: &str = "'ui','actor','component','scene','moment','sound','texture','product','placement','slice','style','color','font','bus','config','scenario','step','level','player'";
/// Definition kinds reported when nothing uses them.
const UNUSED_KINDS: &str = "'ui','actor','component','scene','moment','sound','product'";

/// A project's index.
pub struct Index {
    conn: Connection,
    root: PathBuf,
    cfg: ScanConfig,
}

impl std::fmt::Debug for Index {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Index")
            .field("root", &self.root)
            .finish_non_exhaustive()
    }
}

impl Index {
    /// Opens the index for `project`, at `.mosim/local/index.db`.
    pub fn open(project: &mosim_project::Project) -> Result<Self> {
        let db = project.local_dir().join("index.db");
        Self::open_at(project.root(), &project.config.content, &db)
    }

    /// Opens (or creates) an index database at `db` for the game at `root`.
    pub fn open_at(root: &Path, content: &str, db: &Path) -> Result<Self> {
        if let Some(dir) = db.parent() {
            std::fs::create_dir_all(dir).map_err(|source| Error::Io {
                path: dir.to_owned(),
                source,
            })?;
        }
        let conn = Connection::open(db)?;
        Self::with_connection(conn, root, content)
    }

    fn with_connection(conn: Connection, root: &Path, content: &str) -> Result<Self> {
        store::prepare(&conn)?;
        Ok(Self {
            conn,
            root: root.to_owned(),
            cfg: ScanConfig {
                content: content.trim_matches('/').to_owned(),
            },
        })
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Whether the game's `package.json` lists `@mosim/runtime`, so its runtime calls are Mosim's.
    fn on_runtime(&self) -> bool {
        std::fs::read_to_string(self.root.join("package.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .is_some_and(|pkg| {
                ["dependencies", "devDependencies", "optionalDependencies"]
                    .iter()
                    .any(|g| pkg.get(g).and_then(|d| d.get("@mosim/runtime")).is_some())
            })
    }

    /// Changes the content folder (after `project.json` changes) and rebuilds.
    pub fn set_content_dir(&mut self, content: &str) -> Result<ChangeSet> {
        content.trim_matches('/').clone_into(&mut self.cfg.content);
        self.rebuild()
    }

    /// Re-analyzes every file from scratch.
    pub fn rebuild(&mut self) -> Result<ChangeSet> {
        self.conn.execute("DELETE FROM files", [])?;
        self.refresh()
    }

    /// Like [`Index::refresh`] for a watcher batch: looks only at `rels` (project-relative
    /// paths) and gives the same result a full refresh would for them. A folder among them, or
    /// an ignore file, can change what the walk sees anywhere, so those take the full walk.
    pub fn refresh_paths(&mut self, rels: &[String]) -> Result<ChangeSet> {
        let started = Instant::now();
        let Some(seen) = scan::stat_paths(&self.root, &self.cfg, rels) else {
            return self.refresh();
        };
        let mut changed = Vec::new();
        let mut removed = Vec::new();
        for (rel, entry) in seen {
            let known: Option<(i64, i64)> = self
                .conn
                .prepare_cached("SELECT size, mtime FROM files WHERE path = ?1")?
                .query_row([&rel], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            match entry {
                Some(e) => {
                    let size = i64::try_from(e.size).unwrap_or(i64::MAX);
                    if known != Some((size, e.mtime)) {
                        changed.push(e);
                    }
                }
                None if known.is_some() => removed.push(rel),
                // Not a known file: a folder that is gone takes its files with it.
                None if self.has_files_under(&rel)? => return self.refresh(),
                None => {}
            }
        }
        self.apply(changed, removed, started)
    }

    fn has_files_under(&self, dir: &str) -> Result<bool> {
        Ok(self
            .conn
            .prepare_cached("SELECT 1 FROM files WHERE path > ?1 AND path < ?2 LIMIT 1")?
            .exists([format!("{dir}/"), format!("{dir}0")])?)
    }

    /// Brings the index up to date with the files on disk, analyzing only what changed.
    pub fn refresh(&mut self) -> Result<ChangeSet> {
        let started = Instant::now();
        let entries = scan::walk(&self.root, &self.cfg);
        let known: HashMap<String, (i64, i64)> = {
            let mut stmt = self
                .conn
                .prepare_cached("SELECT path, size, mtime FROM files")?;
            stmt.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?
                .collect::<rusqlite::Result<_>>()?
        };
        let present: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
        let removed: Vec<String> = known
            .keys()
            .filter(|p| !present.contains(p.as_str()))
            .cloned()
            .collect();
        let changed: Vec<_> = entries
            .into_iter()
            .filter(|e| {
                let size = i64::try_from(e.size).unwrap_or(i64::MAX);
                known.get(&e.path) != Some(&(size, e.mtime))
            })
            .collect();
        self.apply(changed, removed, started)
    }

    /// Analyzes `changed` and stores them, drops `removed`.
    fn apply(
        &mut self,
        changed: Vec<facts::FileEntry>,
        removed: Vec<String>,
        started: Instant,
    ) -> Result<ChangeSet> {
        let (root, cfg) = (&self.root, &self.cfg);
        let analyzed: Vec<_> = changed
            .par_iter()
            .map(|entry| (entry, scan::analyze(root, entry, cfg)))
            .collect();

        let tx = self.conn.transaction()?;
        for path in &removed {
            store::delete_file(&tx, path)?;
        }
        for (entry, facts) in &analyzed {
            store::write_file(&tx, entry, facts)?;
        }
        let elapsed = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_refresh_ms', ?1)",
            [elapsed.to_string()],
        )?;
        tx.commit()?;

        let outcome = ChangeSet {
            changed: changed.into_iter().map(|entry| entry.path).collect(),
            removed,
        };
        if !outcome.is_empty() {
            tracing::debug!(
                changed = outcome.changed.len(),
                removed = outcome.removed.len(),
                ms = elapsed,
                "index refreshed"
            );
        }
        Ok(outcome)
    }

    /// Items, uses, symbols, assets and files whose names contain `q`.
    pub fn where_is(&self, query: &str, limit: u32) -> Result<WhereResult> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(WhereResult::default());
        }
        let (bare, as_ref) = match q.parse::<mosim_project::ContentRef>() {
            Ok(r) => (r.id.clone(), r.key()),
            Err(_) => (q.to_owned(), String::new()),
        };
        let contains = format!("%{}%", like_escape(&bare));
        let prefix = format!("{}%", like_escape(&bare));
        let limit = i64::from(limit.max(1));

        let items = self.collect(
            "SELECT ref, kind, id, path, line, category, title FROM items
             WHERE id LIKE ?1 ESCAPE '\\' OR ref = ?2
             ORDER BY ref = ?2 DESC, id = ?3 DESC, id LIKE ?4 ESCAPE '\\' DESC, length(id), kind
             LIMIT ?5",
            params![contains, as_ref, bare, prefix, limit],
            item_from_row,
        )?;
        let usages = self.collect(
            "SELECT to_ref, from_path, line, col, source, from_ref, snippet FROM refs
             WHERE (id LIKE ?1 ESCAPE '\\' OR to_ref = ?2) AND kind != 'asset'
             ORDER BY source = 'code' DESC, to_ref = ?2 DESC, to_ref, from_path, line
             LIMIT ?3",
            params![contains, as_ref, limit * 2],
            usage_from_row,
        )?;
        let symbols = self.collect(
            "SELECT path, name, kind, line FROM symbols WHERE name LIKE ?1 ESCAPE '\\'
             ORDER BY name = ?2 DESC, length(name), path LIMIT ?3",
            params![contains, bare, limit],
            symbol_from_row,
        )?;
        let assets = self.collect(
            "SELECT path, kind, bytes, width, height FROM assets WHERE path LIKE ?1 ESCAPE '\\'
             ORDER BY length(path) LIMIT ?2",
            params![contains, limit],
            asset_from_row,
        )?;
        let files = self.collect(
            "SELECT path FROM files WHERE class = 'code' AND path LIKE ?1 ESCAPE '\\'
             ORDER BY length(path) LIMIT ?2",
            params![contains, limit],
            |r| r.get(0),
        )?;
        Ok(WhereResult {
            query: q.to_owned(),
            items,
            usages,
            symbols,
            assets,
            files,
        })
    }

    /// The `@` picker: items whose id or title has every word of `query` (`kind:` narrows the
    /// kind), best first: exact, then starts with, then a word starts with, then contains.
    /// An empty query lists items, the kinds people mention most first.
    pub fn search(&self, query: &str, kinds: &[String], limit: u32) -> Result<Vec<Item>> {
        let mut q = query.trim().to_lowercase();
        let mut kinds: Vec<String> = kinds.to_vec();
        if let Some((kind, rest)) = q.split_once(':')
            && kind.parse::<mosim_project::content::RefKind>().is_ok()
        {
            kinds = vec![kind.to_owned()];
            q = rest.to_owned();
        }
        let words: Vec<&str> = q.split_whitespace().collect();
        let first = format!("%{}%", like_escape(words.first().copied().unwrap_or("")));
        let all = self.collect(
            "SELECT ref, kind, id, path, line, category, title FROM items
             WHERE lower(id) LIKE ?1 ESCAPE '\\' OR lower(coalesce(title, '')) LIKE ?1 ESCAPE '\\'",
            params![first],
            item_from_row,
        )?;
        let mut scored: Vec<(u8, usize, usize, Item)> = all
            .into_iter()
            .filter(|i| kinds.is_empty() || kinds.contains(&i.kind))
            .filter_map(|item| {
                let id = item.id.to_lowercase();
                let title = item.title.as_deref().unwrap_or_default().to_lowercase();
                let mut score = 0;
                for w in &words {
                    score = score.max(match_score(&id, w).min(match_score(&title, w)));
                }
                // A config's value paths come after whole files and everything else.
                let path = item.kind == "config" && item.category.as_deref() == Some("path");
                (score < u8::MAX).then(|| {
                    let rank = kind_rank(&item.kind) + usize::from(path) * 100;
                    (score, rank, item.id.len(), item)
                })
            })
            .collect();
        scored.sort_by(|a, b| (a.0, a.1, a.2, &a.3.r#ref).cmp(&(b.0, b.1, b.2, &b.3.r#ref)));
        // A character registered for the game and the one being made are the same character:
        // the best match of the two stays.
        let mut seen = HashSet::new();
        scored.retain(|s| seen.insert(s.3.r#ref.clone()));
        Ok(scored
            .into_iter()
            .take(usize::try_from(limit.max(1)).unwrap_or(usize::MAX))
            .map(|s| s.3)
            .collect())
    }

    /// Every place that references it.
    pub fn uses(&self, reference: &str) -> Result<Vec<Usage>> {
        let key = reference
            .parse::<mosim_project::ContentRef>()
            .map_or_else(|_| reference.to_owned(), |r| r.key());
        // A config file is also read through its paths (`config.get('player.jump.height')`).
        let paths = if key.starts_with("config:") && !key.contains('.') {
            format!("{}.%", like_escape(&key))
        } else {
            String::new()
        };
        self.collect(
            "SELECT to_ref, from_path, line, col, source, from_ref, snippet FROM refs
             WHERE to_ref = ?1 OR (?2 != '' AND to_ref LIKE ?2 ESCAPE '\\')
             ORDER BY source = 'code' DESC, from_path, line",
            params![key, paths],
            usage_from_row,
        )
    }

    /// The references a file makes, optionally of one kind (`config` reads in `src/player.ts`).
    pub fn refs_in(&self, path: &str, kind: Option<&str>) -> Result<Vec<Usage>> {
        self.collect(
            "SELECT to_ref, from_path, line, col, source, from_ref, snippet FROM refs
             WHERE from_path = ?1 AND (?2 IS NULL OR kind = ?2) ORDER BY line, col",
            params![path, kind],
            usage_from_row,
        )
    }

    /// The definition of `reference`, if it exists.
    pub fn item(&self, reference: &str) -> Result<Option<Item>> {
        Ok(self
            .conn
            .prepare_cached(
                "SELECT ref, kind, id, path, line, category, title FROM items WHERE ref = ?1 LIMIT 1",
            )?
            .query_row([reference], item_from_row)
            .optional()?)
    }

    /// References with no definition, definitions nothing uses, layouts with
    /// no states.
    pub fn missing(&self) -> Result<MissingReport> {
        // Runtime calls (`moment('crit')`) only mean Mosim's content in a game on the runtime; a
        // plain game's own `push.moment('arena')` is its code, not a missing ref (doc 29).
        let skip = if self.on_runtime() {
            "'doc', 'key'"
        } else {
            "'doc', 'key', 'code'"
        };
        let rows = self.collect(
            &format!(
                "SELECT to_ref, from_path, line, col, source, from_ref, snippet, kind, id FROM refs r
                 WHERE kind IN ({MISSING_KINDS})
                   AND source NOT IN ({skip})
                   AND instr(r.id, '*') = 0
                   AND NOT EXISTS (SELECT 1 FROM items i WHERE i.ref = r.to_ref
                                   OR (i.kind = r.kind AND instr(i.id, '*') > 0 AND r.id GLOB i.id))
                   AND NOT (r.kind = 'moment' AND EXISTS (SELECT 1 FROM items i WHERE i.ref = 'sound:' || r.id))
                 ORDER BY to_ref, source = 'code' DESC, from_path, line"
            ),
            [],
            |r| Ok((usage_from_row(r)?, r.get::<_, String>(7)?, r.get::<_, String>(8)?)),
        )?;
        let mut grouped: BTreeMap<String, MissingRef> = BTreeMap::new();
        for (usage, kind, id) in rows {
            grouped
                .entry(usage.to_ref.clone())
                .or_insert_with(|| MissingRef {
                    r#ref: usage.to_ref.clone(),
                    kind,
                    id,
                    uses: Vec::new(),
                })
                .uses
                .push(usage);
        }
        let unused = self.collect(
            &format!(
                "SELECT ref, kind, id, path, line, category, title FROM items i
                 WHERE kind IN ({UNUSED_KINDS})
                   AND NOT EXISTS (SELECT 1 FROM files f WHERE f.path = i.path AND f.class = 'code')
                   AND NOT EXISTS (SELECT 1 FROM refs r WHERE r.to_ref = i.ref AND r.source != 'doc')
                   AND NOT (i.kind = 'moment' AND EXISTS (SELECT 1 FROM refs r WHERE r.to_ref = 'sound:' || i.id AND r.source = 'code'))
                   AND NOT (i.kind = 'sound' AND EXISTS (SELECT 1 FROM refs r WHERE r.to_ref = 'moment:' || i.id AND r.source != 'doc'))
                   AND NOT EXISTS (SELECT 1 FROM refs r WHERE r.source = 'code' AND instr(r.id, '*') > 0
                                   AND (r.kind = i.kind OR (r.kind = 'sound' AND i.kind = 'moment')
                                        OR (r.kind = 'moment' AND i.kind = 'sound'))
                                   AND i.id GLOB r.id)
                 ORDER BY kind, id"
            ),
            [],
            item_from_row,
        )?;
        let layouts_without_states = self.collect(
            "SELECT id FROM items i WHERE kind = 'ui'
               AND NOT EXISTS (SELECT 1 FROM states s WHERE s.layout = i.id)
             ORDER BY id",
            [],
            |r| r.get(0),
        )?;
        // Ids built at run time: each pattern with the definitions it can reach.
        let rows = self.collect(
            "SELECT to_ref, from_path, line, col, source, from_ref, snippet, kind, id,
                    (SELECT count(*) FROM items i
                      WHERE (i.kind = r.kind OR (r.kind = 'moment' AND i.kind = 'sound'))
                        AND i.id GLOB r.id) AS matches
               FROM refs r
              WHERE source = 'code' AND instr(r.id, '*') > 0 AND ?1
              ORDER BY to_ref, from_path, line",
            [self.on_runtime()],
            |r| {
                Ok((
                    usage_from_row(r)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, u32>(9)?,
                ))
            },
        )?;
        let mut dynamic: BTreeMap<String, DynamicRef> = BTreeMap::new();
        for (usage, kind, pattern, matches) in rows {
            dynamic
                .entry(usage.to_ref.clone())
                .or_insert_with(|| DynamicRef {
                    r#ref: usage.to_ref.clone(),
                    kind,
                    pattern,
                    matches,
                    uses: Vec::new(),
                })
                .uses
                .push(usage);
        }
        Ok(MissingReport {
            missing: grouped.into_values().collect(),
            unused,
            layouts_without_states,
            dynamic: dynamic.into_values().collect(),
        })
    }

    /// Folder roles and each code file's role and key exports.
    pub fn map(&self, dir: &str) -> Result<MapReport> {
        let dir = dir.trim().trim_matches('/').trim_start_matches("./");
        let dir = if dir == "." { "" } else { dir };
        let pattern = if dir.is_empty() {
            "%".to_owned()
        } else {
            format!("{}/%", like_escape(dir))
        };
        let files: Vec<(String, Option<String>)> = self.collect(
            "SELECT path, role FROM files WHERE class = 'code' AND path LIKE ?1 ESCAPE '\\'
             ORDER BY path LIMIT 400",
            params![pattern],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let readmes: HashMap<String, String> = self
            .collect(
                "SELECT path, role FROM files WHERE class = 'doc' AND role IS NOT NULL",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )?
            .into_iter()
            .map(|(path, role)| (parent_of(&path).to_owned(), role))
            .collect();

        let mut exports_stmt = self
            .conn
            .prepare_cached("SELECT name FROM symbols WHERE path = ?1 ORDER BY line LIMIT 8")?;
        let mut folders: BTreeMap<String, MapFolder> = BTreeMap::new();
        for (path, role) in files {
            let exports = exports_stmt
                .query_map([&path], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let folder = parent_of(&path).to_owned();
            folders
                .entry(folder.clone())
                .or_insert_with(|| MapFolder {
                    role: readmes.get(&folder).cloned(),
                    path: folder,
                    files: Vec::new(),
                })
                .files
                .push(MapFile {
                    path,
                    role,
                    exports,
                });
        }
        Ok(MapReport {
            dir: dir.to_owned(),
            folders: folders.into_values().collect(),
        })
    }

    /// Every definition of the given kinds (all kinds when empty), with use counts and states.
    pub fn items(&self, kinds: &[&str]) -> Result<Vec<ItemSummary>> {
        let filter = if kinds.is_empty() {
            String::new()
        } else {
            let list: Vec<String> = kinds
                .iter()
                .map(|k| format!("'{}'", k.replace('\'', "")))
                .collect();
            format!("WHERE i.kind IN ({})", list.join(","))
        };
        let mut states: HashMap<String, Vec<String>> = HashMap::new();
        for (layout, state) in self.collect(
            "SELECT layout, state FROM states ORDER BY layout, ord",
            [],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )? {
            states.entry(layout).or_default().push(state);
        }
        self.collect(
            &format!(
                "SELECT i.ref, i.kind, i.id, i.path, i.line, i.category, i.title,
                   (SELECT count(*) FROM refs r WHERE r.to_ref = i.ref),
                   (SELECT count(*) FROM refs r WHERE r.to_ref = i.ref AND r.source = 'code'),
                   (SELECT r.id FROM refs r WHERE r.from_ref = i.ref AND r.kind = 'scenario' LIMIT 1)
                 FROM items i {filter} ORDER BY i.kind, i.id"
            ),
            [],
            |r| {
                let item = item_from_row(r)?;
                Ok(ItemSummary {
                    states: if item.kind == "ui" {
                        states.get(&item.id).cloned().unwrap_or_default()
                    } else {
                        Vec::new()
                    },
                    item,
                    uses: r.get(7)?,
                    code_uses: r.get(8)?,
                    see: r.get(9)?,
                })
            },
        )
    }

    /// State names of a layout, in file order.
    pub fn states(&self, layout: &str) -> Result<Vec<String>> {
        self.collect(
            "SELECT state FROM states WHERE layout = ?1 ORDER BY ord",
            params![layout],
            |r| r.get(0),
        )
    }

    /// Every asset file.
    pub fn assets(&self) -> Result<Vec<Asset>> {
        self.collect(
            "SELECT path, kind, bytes, width, height FROM assets ORDER BY path",
            [],
            asset_from_row,
        )
    }

    /// Every device capability call in the game's code (doc 16): what the platform must
    /// declare (permissions, usage strings), and what a declared permission is used by.
    pub fn capabilities(&self) -> Result<Vec<CapabilityUse>> {
        self.collect(
            "SELECT cap, path, line, snippet FROM caps ORDER BY cap, path, line",
            [],
            |r| {
                Ok(CapabilityUse {
                    cap: r.get(0)?,
                    path: r.get(1)?,
                    line: r.get(2)?,
                    snippet: r.get(3)?,
                })
            },
        )
    }

    /// Whether code or content defines `kind:id`, counting definitions made at run time
    /// (`this.load.image(`tile.${k}`)` defines every `tile.*`).
    pub fn defined(&self, kind: &str, id: &str) -> Result<bool> {
        Ok(self
            .conn
            .prepare_cached(
                "SELECT 1 FROM items WHERE kind = ?1
                   AND (id = ?2 OR (instr(id, '*') > 0 AND ?2 GLOB id)) LIMIT 1",
            )?
            .query_row(params![kind, id], |_| Ok(()))
            .optional()?
            .is_some())
    }

    /// The names a file exports.
    pub fn exports(&self, path: &str) -> Result<Vec<String>> {
        self.collect(
            "SELECT name FROM symbols WHERE path = ?1 ORDER BY line",
            params![path],
            |r| r.get(0),
        )
    }

    /// Scene, sound and image keys plain code uses that no code loads or defines (doc 29), one
    /// use each. Warnings: a key can be loaded in ways a scan can't see.
    pub fn missing_keys(&self) -> Result<Vec<Usage>> {
        self.collect(
            "SELECT to_ref, from_path, line, col, source, from_ref, snippet FROM refs r
             WHERE source = 'key' AND instr(r.id, '*') = 0
               AND NOT EXISTS (SELECT 1 FROM items i WHERE i.kind = r.kind
                               AND (i.id = r.id OR (instr(i.id, '*') > 0 AND r.id GLOB i.id)))
             GROUP BY to_ref ORDER BY to_ref",
            [],
            usage_from_row,
        )
    }

    /// The line of the first syntax error in a code file, when it doesn't parse.
    pub fn parse_error(&self, path: &str) -> Result<Option<u32>> {
        Ok(self
            .conn
            .prepare_cached("SELECT error_line FROM files WHERE path = ?1")?
            .query_row([path], |r| r.get::<_, Option<u32>>(0))
            .optional()?
            .flatten())
    }

    /// Code files a file reaches (doc 29): itself, what it imports (relative imports, followed
    /// through), and the files defining the scenes it starts by key (`scene.start("Level")`).
    /// This is how Mosim knows which Scenarios a change can affect.
    pub fn reach(&self, from: &str) -> Result<BTreeSet<String>> {
        Ok(self.code_graph()?.reach(from))
    }

    /// How the game's code links up, read in a few queries, for asking [`CodeGraph::reach`]
    /// of many files at once.
    pub fn code_graph(&self) -> Result<CodeGraph> {
        let pairs = |sql: &str| {
            self.collect(sql, [], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
        };
        let code: HashSet<String> = self.code_files()?.into_iter().collect();
        let scenes: HashMap<String, String> = pairs(
            "SELECT i.id, i.path FROM items i JOIN files f ON f.path = i.path
             WHERE i.kind = 'scene' AND f.class = 'code'",
        )?
        .into_iter()
        .collect();
        let mut links: HashMap<String, Vec<String>> = HashMap::new();
        for (path, spec) in pairs("SELECT path, spec FROM imports")? {
            if let Some(to) = resolve_import(&path, &spec, &code) {
                links.entry(path).or_default().push(to);
            }
        }
        for (path, key) in
            pairs("SELECT from_path, id FROM refs WHERE kind = 'scene' AND source = 'key'")?
        {
            if let Some(to) = scenes.get(&key) {
                links.entry(path).or_default().push(to.clone());
            }
        }
        let errors = self
            .collect(
                "SELECT path, error_line FROM files WHERE error_line IS NOT NULL",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?)),
            )?
            .into_iter()
            .collect();
        Ok(CodeGraph {
            code,
            links,
            errors,
        })
    }

    /// Every indexed game source file (project-relative), for checks that read code.
    pub fn code_files(&self) -> Result<Vec<String>> {
        self.collect(
            "SELECT path FROM files WHERE class = 'code' ORDER BY path",
            [],
            |r| r.get(0),
        )
    }

    /// Every behavior class in the game's code (doc 25 C3) with the file it is in, read from
    /// the files as they are now. Files that never mention `Behavior` aren't parsed.
    pub fn behaviors(&self) -> Result<Vec<(String, sites::BehaviorDef)>> {
        let mut out = Vec::new();
        for file in self.code_files()? {
            let Some(lang) = Lang::from_path(&file) else {
                continue;
            };
            let Ok(text) = std::fs::read_to_string(self.root.join(&file)) else {
                continue;
            };
            if !text.contains("Behavior") {
                continue;
            }
            out.extend(
                sites::behaviors(lang, &text)
                    .into_iter()
                    .map(|b| (file.clone(), b)),
            );
        }
        Ok(out)
    }

    /// Colours and player-facing words written straight in the game's code (doc 28): what a
    /// reskin of the kit and layouts won't reach. Read from the files as they are now.
    pub fn hardcoded(&self) -> Result<Vec<skin::Hardcoded>> {
        let mut out = Vec::new();
        for file in self.code_files()? {
            let Some(lang) = Lang::from_path(&file) else {
                continue;
            };
            let Ok(text) = std::fs::read_to_string(self.root.join(&file)) else {
                continue;
            };
            let lines: Vec<&str> = text.lines().collect();
            for (kind, line, found) in skin::scan(lang, &text) {
                let snippet = lines
                    .get(line.saturating_sub(1) as usize)
                    .map(|l| l.trim().chars().take(160).collect())
                    .unwrap_or_default();
                out.push(skin::Hardcoded {
                    kind,
                    path: file.clone(),
                    line,
                    text: found,
                    snippet,
                });
            }
        }
        Ok(out)
    }

    /// Counts for status displays.
    pub fn stats(&self) -> Result<IndexStats> {
        let count = |sql: &str| -> Result<u32> { Ok(self.conn.query_row(sql, [], |r| r.get(0))?) };
        let last_refresh_ms = self
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'last_refresh_ms'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        Ok(IndexStats {
            files: count("SELECT count(*) FROM files")?,
            code_files: count("SELECT count(*) FROM files WHERE class = 'code'")?,
            content_files: count("SELECT count(*) FROM files WHERE class = 'content'")?,
            assets: count("SELECT count(*) FROM assets")?,
            items: count("SELECT count(*) FROM items")?,
            usages: count("SELECT count(*) FROM refs WHERE source = 'code'")?,
            symbols: count("SELECT count(*) FROM symbols")?,
            last_refresh_ms,
        })
    }

    fn collect<T, P: rusqlite::Params>(
        &self,
        sql: &str,
        params: P,
        map: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
    ) -> Result<Vec<T>> {
        let mut stmt = self.conn.prepare_cached(sql)?;
        let rows = stmt.query_map(params, map)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

/// The game's code files and how they link (imports and scenes started by key), plus the
/// files that don't parse. From [`Index::code_graph`].
pub struct CodeGraph {
    code: HashSet<String>,
    /// The code files each file imports or starts a scene in.
    links: HashMap<String, Vec<String>>,
    errors: HashMap<String, u32>,
}

impl CodeGraph {
    /// See [`Index::reach`].
    #[must_use]
    pub fn reach(&self, from: &str) -> BTreeSet<String> {
        let mut seen = BTreeSet::new();
        let mut todo = vec![from];
        while let Some(path) = todo.pop() {
            if !self.code.contains(path) || !seen.insert(path.to_owned()) {
                continue;
            }
            todo.extend(
                self.links
                    .get(path)
                    .into_iter()
                    .flatten()
                    .map(String::as_str),
            );
        }
        seen
    }

    /// The line of the first syntax error in a code file, when it doesn't parse.
    #[must_use]
    pub fn parse_error(&self, path: &str) -> Option<u32> {
        self.errors.get(path).copied()
    }
}

/// The code file a relative import names (`./level` from `src/main.ts` → `src/level.ts`), if the
/// game has it. Package imports are outside the game.
fn resolve_import(from: &str, spec: &str, code: &HashSet<String>) -> Option<String> {
    if !spec.starts_with('.') {
        return None;
    }
    let mut parts: Vec<&str> = parent_of(from)
        .split('/')
        .filter(|p| !p.is_empty())
        .collect();
    for part in spec.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    let base = parts.join("/");
    // TypeScript's ESM style imports `./level.js` for `level.ts`.
    let stem = base
        .strip_suffix(".js")
        .or_else(|| base.strip_suffix(".mjs"))
        .unwrap_or(&base);
    let candidates = [
        base.clone(),
        format!("{stem}.ts"),
        format!("{stem}.tsx"),
        format!("{base}.ts"),
        format!("{base}.tsx"),
        format!("{base}.js"),
        format!("{base}.mjs"),
        format!("{base}.jsx"),
        format!("{base}/index.ts"),
        format!("{base}/index.tsx"),
        format!("{base}/index.js"),
    ];
    candidates.into_iter().find(|c| code.contains(c))
}

fn parent_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

/// How well `word` matches `text`: 0 exact, 1 starts with, 2 a word starts with, 3 contains,
/// `u8::MAX` not at all.
fn match_score(text: &str, word: &str) -> u8 {
    if text == word {
        0
    } else if text.starts_with(word) {
        1
    } else if text
        .match_indices(word)
        .any(|(at, _)| text[..at].ends_with([' ', '-', '_', '.', '/', ':']))
    {
        2
    } else if text.contains(word) {
        3
    } else {
        u8::MAX
    }
}

/// The kinds people mention most come first when scores tie.
fn kind_rank(kind: &str) -> usize {
    const ORDER: [&str; 19] = [
        "request",
        "task",
        "feature",
        "release",
        "ui",
        "character",
        "move",
        "moment",
        "scene",
        "actor",
        "component",
        "flow",
        "art",
        "direction",
        "doc",
        "sound",
        "config",
        "scenario",
        "ops",
    ];
    ORDER.iter().position(|k| *k == kind).unwrap_or(ORDER.len())
}

fn like_escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn item_from_row(r: &Row<'_>) -> rusqlite::Result<Item> {
    Ok(Item {
        r#ref: r.get(0)?,
        kind: r.get(1)?,
        id: r.get(2)?,
        path: r.get(3)?,
        line: r.get(4)?,
        category: r.get(5)?,
        title: r.get(6)?,
    })
}

fn usage_from_row(r: &Row<'_>) -> rusqlite::Result<Usage> {
    Ok(Usage {
        to_ref: r.get(0)?,
        path: r.get(1)?,
        line: r.get(2)?,
        col: r.get(3)?,
        source: RefSource::parse(&r.get::<_, String>(4)?),
        from_ref: r.get(5)?,
        snippet: r.get(6)?,
    })
}

fn symbol_from_row(r: &Row<'_>) -> rusqlite::Result<Symbol> {
    Ok(Symbol {
        path: r.get(0)?,
        name: r.get(1)?,
        kind: r.get(2)?,
        line: r.get(3)?,
    })
}

fn asset_from_row(r: &Row<'_>) -> rusqlite::Result<Asset> {
    Ok(Asset {
        path: r.get(0)?,
        kind: AssetKind::parse(&r.get::<_, String>(1)?),
        bytes: u64::try_from(r.get::<_, i64>(2)?).unwrap_or(0),
        width: r.get(3)?,
        height: r.get(4)?,
    })
}
