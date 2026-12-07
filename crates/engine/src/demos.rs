//! Demo characters (Characters → Demos): finished rigs that show what Mosim's animation runtime
//! plays. Each is a folder (made by `runtime/scripts/demo-pack.ts`): `demo.json`, `rig.json.gz`
//! (a Spine 4.2 skeleton with every move), `rig.atlas`, `images/*.png` and `thumb.png`.
//! Local demos live in `~/.mosim/demos/<game>/<id>/`, grouped by the game they came from (never in
//! git or the app: packs made from reference rigs, like Heroine); a pack straight in
//! `~/.mosim/demos/<id>/` has no game. A pack put in `crates/engine/demos/<id>/` is built into the core instead
//! (embedded by `build.rs`) and wins over a local one with the same id; none ship today.
//!
//! A pack also holds `character/` (`body.json`, `parts/`, `moves/`): the same rig turned into a
//! Mosim character by the runtime's converter (`runtime/src/core/rig/convert.ts`).
//!
//! Watching a demo reads it from the core (`/demo/<id>/<path>`). "Add to project" copies the
//! pack's character into `.mosim/characters/<id>/` as a `dim: "rig"` character that opens like any
//! other (scene, animate, outfits); an older pack without one is copied as a `dim: "rig-import"`
//! character instead. Demo characters never go in a game: `characters::register` refuses them.

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use mosim_project::Project;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use crate::anim::library_files::{DEMOS, DemoFile};
use crate::characters::{self, CharacterEntry};
use crate::error::{Error, Result};

/// The skeleton, gzipped in the pack and plain in a project.
const PACKED_RIG: &str = "rig.json.gz";
pub const RIG: &str = "rig.json";
/// The pack's rig as a Mosim character (`body.json`, `parts/`, `moves/`).
const CHARACTER: &str = "character/";
/// Written beside the character by the converter (names it chose, what it left out); not copied.
const IMPORT_NOTES: &str = "import.json";

/// A named outfit set and the moves that show it off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DemoLook {
    pub name: String,
    /// Outfits worn together.
    pub wear: Vec<String>,
    /// Moves played in turn by the showcase.
    pub highlights: Vec<String>,
}

/// What the rig holds, for the gallery.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DemoStats {
    pub joints: u32,
    pub dangles: u32,
    pub reaches: u32,
    pub pieces: u32,
    pub outfits: u32,
    pub moves: u32,
    pub fps: u32,
}

/// One demo character.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Demo {
    pub id: String,
    pub name: String,
    pub about: String,
    pub looks: Vec<DemoLook>,
    pub stats: DemoStats,
    /// Size of the pack.
    #[serde(default)]
    #[ts(type = "number")]
    pub bytes: u64,
    /// Characters in the open project made from it.
    #[serde(default)]
    pub added: Vec<String>,
    /// From the local demos folder (`~/.mosim/demos/`), not built into the core.
    #[serde(default)]
    pub local: bool,
    /// The game it came from: its folder in `~/.mosim/demos/<game>/`; empty when it has none.
    #[serde(default)]
    pub game: String,
}

/// Where a demo's files come from.
enum Pack {
    /// Built into the core.
    Embedded(&'static [DemoFile]),
    /// A pack folder in the local demos folder.
    Local(PathBuf),
}

/// `~/.mosim/demos`: demo packs kept on this machine only.
#[must_use]
pub fn local_root() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".mosim").join("demos"))
}

/// A relative path with plain parts only (no `..`, root or drive).
fn plain(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

fn pack(local: Option<&Path>, id: &str) -> Option<Pack> {
    if let Some((_, files)) = DEMOS.iter().find(|(d, _)| *d == id) {
        return Some(Pack::Embedded(files));
    }
    local_dir(local?, id).map(|(dir, _)| Pack::Local(dir))
}

/// Game folders in the local demos folder: folders that aren't packs themselves.
fn games(root: &Path) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir() && !e.path().join("demo.json").is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|g| !g.starts_with('.'))
        .collect();
    out.sort();
    out
}

/// A local pack's folder and game: `<root>/<id>/` (no game), else `<root>/<game>/<id>/`.
fn local_dir(root: &Path, id: &str) -> Option<(PathBuf, String)> {
    if !plain(id) || id.contains('/') {
        return None;
    }
    if root.join(id).join("demo.json").is_file() {
        return Some((root.join(id), String::new()));
    }
    games(root)
        .into_iter()
        .map(|g| (root.join(&g).join(id), g))
        .find(|(dir, _)| dir.join("demo.json").is_file())
}

/// Every file under `dir`, as `(path relative to dir, full path)`; hidden ones skipped.
fn walk(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                stack.push(path);
            } else if let Ok(rel) = path.strip_prefix(dir) {
                out.push((rel.to_string_lossy().replace('\\', "/"), path));
            }
        }
    }
    out.sort();
    out
}

impl Pack {
    fn get(&self, rel: &str) -> Option<Cow<'static, [u8]>> {
        match self {
            Pack::Embedded(files) => files
                .iter()
                .find(|(p, _)| *p == rel)
                .map(|(_, b)| Cow::Borrowed(*b)),
            Pack::Local(dir) => {
                if !plain(rel) {
                    return None;
                }
                std::fs::read(dir.join(rel)).ok().map(Cow::Owned)
            }
        }
    }

    /// Every file of the pack.
    fn files(&self) -> Result<Vec<(String, Cow<'static, [u8]>)>> {
        match self {
            Pack::Embedded(files) => Ok(files
                .iter()
                .map(|(p, b)| ((*p).to_string(), Cow::Borrowed(*b)))
                .collect()),
            Pack::Local(dir) => walk(dir)
                .into_iter()
                .map(|(rel, path)| {
                    let bytes = std::fs::read(&path).map_err(|e| io(&path, e))?;
                    Ok((rel, Cow::Owned(bytes)))
                })
                .collect(),
        }
    }

    fn bytes(&self) -> u64 {
        match self {
            Pack::Embedded(files) => files.iter().map(|(_, b)| b.len() as u64).sum(),
            Pack::Local(dir) => local_bytes(dir),
        }
    }
}

/// Local pack sizes, kept until the pack's `demo.json` changes: summing hundreds of thousands of
/// files on every gallery visit took tens of seconds.
static SIZES: LazyLock<Mutex<HashMap<PathBuf, (SystemTime, u64)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn local_bytes(dir: &Path) -> u64 {
    let stamp = std::fs::metadata(dir.join("demo.json"))
        .and_then(|m| m.modified())
        .ok();
    if let Some(stamp) = stamp
        && let Some((seen, bytes)) = SIZES.lock().ok().and_then(|m| m.get(dir).copied())
        && seen == stamp
    {
        return bytes;
    }
    let bytes = walk(dir)
        .iter()
        .filter_map(|(_, p)| p.metadata().ok())
        .map(|m| m.len())
        .sum();
    if let (Some(stamp), Ok(mut sizes)) = (stamp, SIZES.lock()) {
        sizes.insert(dir.to_path_buf(), (stamp, bytes));
    }
    bytes
}

fn read(local: Option<&Path>, id: &str) -> Option<Demo> {
    let pack = pack(local, id)?;
    let meta = pack.get("demo.json")?;
    let mut demo: Demo = match serde_json::from_slice(&meta) {
        Ok(d) => d,
        Err(e) => {
            tracing::warn!(demo = id, error = %e, "demo.json is not valid");
            return None;
        }
    };
    demo.bytes = pack.bytes();
    demo.local = matches!(pack, Pack::Local(_));
    if demo.local {
        demo.game = local
            .and_then(|root| local_dir(root, id))
            .map(|(_, g)| g)
            .unwrap_or_default();
    }
    Some(demo)
}

/// Packs straight in `dir`, by id.
fn packs_in(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("demo.json").is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|id| !id.starts_with('.'))
        .collect()
}

/// Ids of every demo: built-in first, then local ones by name (an id seen twice counts once).
fn ids(local: Option<&Path>) -> Vec<String> {
    let mut out: Vec<String> = DEMOS.iter().map(|(id, _)| (*id).to_string()).collect();
    let mut found: Vec<String> = local
        .map(|root| {
            let mut all = packs_in(root);
            for g in games(root) {
                all.extend(packs_in(&root.join(g)));
            }
            all
        })
        .unwrap_or_default();
    found.sort();
    found.dedup();
    found.retain(|id| !out.contains(id));
    out.extend(found);
    out
}

/// The demo a character was made from (`"demo": "<id>"` in its character.json).
#[must_use]
pub fn demo_of(data: &Value) -> Option<&str> {
    data.get("demo").and_then(Value::as_str)
}

/// Every demo, with the project's characters made from each.
#[must_use]
pub fn list(project: &Project) -> Vec<Demo> {
    list_in(project, local_root().as_deref())
}

fn list_in(project: &Project, local: Option<&Path>) -> Vec<Demo> {
    let characters = characters::list(project);
    ids(local)
        .par_iter()
        .filter_map(|id| read(local, id))
        .map(|mut d| {
            d.added = characters
                .iter()
                .filter(|c| demo_of(&c.data) == Some(d.id.as_str()))
                .map(|c| c.id.clone())
                .collect();
            d
        })
        .collect()
}

/// One demo by id, without the project's copies of it.
#[must_use]
pub fn find(id: &str) -> Option<Demo> {
    read(local_root().as_deref(), id)
}

/// Where a local demo's pack is on disk; `None` for a built-in or unknown one.
#[must_use]
pub fn dir(id: &str) -> Option<PathBuf> {
    match pack(local_root().as_deref(), id)? {
        Pack::Local(dir) => Some(dir),
        Pack::Embedded(_) => None,
    }
}

/// A file of a demo, as the core serves it: `(bytes, gzipped)`. `rig.json` comes gzipped.
#[must_use]
pub fn file(id: &str, path: &str) -> Option<(Cow<'static, [u8]>, bool)> {
    file_in(local_root().as_deref(), id, path)
}

fn file_in(local: Option<&Path>, id: &str, path: &str) -> Option<(Cow<'static, [u8]>, bool)> {
    let pack = pack(local, id)?;
    if path == RIG {
        pack.get(PACKED_RIG).map(|b| (b, true))
    } else {
        pack.get(path).map(|b| (b, false))
    }
}

fn io(path: &Path, e: std::io::Error) -> Error {
    mosim_project::Error::io(path, e).into()
}

/// Copies a demo into `.mosim/characters/<id>/` (`demo-<demo>`, then `-2`, `-3`… when taken):
/// its Mosim character when the pack has one, else the imported rig wearing its first look.
pub fn add(project: &Project, demo_id: &str) -> Result<CharacterEntry> {
    let entry = add_in(project, local_root().as_deref(), demo_id)?;
    // Demo characters stay out of git.
    crate::git_ignore::sync(project);
    Ok(entry)
}

fn add_in(project: &Project, local: Option<&Path>, demo_id: &str) -> Result<CharacterEntry> {
    let demo = read(local, demo_id).ok_or_else(|| Error::NotFound(format!("demo {demo_id}")))?;
    let files = pack(local, demo_id)
        .ok_or_else(|| Error::NotFound(format!("demo {demo_id}")))?
        .files()?;
    let root = project.meta_dir().join("characters");
    let base = format!("demo-{demo_id}");
    let id = (1..1000)
        .map(|n| {
            if n == 1 {
                base.clone()
            } else {
                format!("{base}-{n}")
            }
        })
        .find(|id| !root.join(id).exists())
        .ok_or_else(|| Error::Invalid(format!("too many copies of demo {demo_id}")))?;
    let native = files
        .iter()
        .any(|(rel, _)| rel.strip_prefix(CHARACTER) == Some("body.json"));
    // Written beside, then moved in, so a half-copied demo never shows as a character.
    let staging = root.join(format!(".{id}.adding"));
    if staging.exists() {
        std::fs::remove_dir_all(&staging).map_err(|e| io(&staging, e))?;
    }
    let result = (|| -> Result<()> {
        if native {
            for (rel, bytes) in &files {
                let Some(name) = rel.strip_prefix(CHARACTER) else {
                    continue;
                };
                if name == IMPORT_NOTES || !plain(name) {
                    continue;
                }
                let path = staging.join(name);
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| io(dir, e))?;
                }
                std::fs::write(&path, bytes).map_err(|e| io(&path, e))?;
            }
            for sub in ["parts", "moves"] {
                let dir = staging.join(sub);
                std::fs::create_dir_all(&dir).map_err(|e| io(&dir, e))?;
            }
            let dest = root.join(&id);
            return std::fs::rename(&staging, &dest).map_err(|e| io(&dest, e));
        }
        for (rel, bytes) in &files {
            if rel.starts_with(CHARACTER) {
                continue;
            }
            let (name, data): (&str, Cow<'_, [u8]>) = match rel.as_str() {
                "demo.json" => continue,
                PACKED_RIG => {
                    let mut out = Vec::new();
                    flate2::read::GzDecoder::new(bytes.as_ref())
                        .read_to_end(&mut out)
                        .map_err(|e| io(&staging.join(RIG), e))?;
                    (RIG, out.into())
                }
                other => (other, Cow::Borrowed(bytes.as_ref())),
            };
            let path = staging.join(name);
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| io(dir, e))?;
            }
            std::fs::write(&path, &data).map_err(|e| io(&path, e))?;
        }
        let dest = root.join(&id);
        std::fs::rename(&staging, &dest).map_err(|e| io(&dest, e))
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }
    // character.json last: until it exists the folder isn't a character.
    let character = if native {
        json!({
            "id": id,
            "name": demo.name,
            "dim": "rig",
            "source": "body.json",
            "demo": demo.id,
        })
    } else {
        let wear = demo
            .looks
            .first()
            .map(|l| l.wear.clone())
            .unwrap_or_default();
        json!({
            "id": id,
            "name": demo.name,
            "dim": "rig-import",
            "source": RIG,
            "demo": demo.id,
            "wear": wear,
        })
    };
    characters::save(project, &id, &character).inspect_err(|_| {
        let _ = std::fs::remove_dir_all(root.join(&id));
    })
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;

    use super::*;

    /// A minimal pack in `root/<id>/`: a one-bone rig with one move.
    fn fixture(root: &Path, id: &str) {
        let dir = root.join(id);
        std::fs::create_dir_all(dir.join("images")).unwrap();
        let meta = json!({
            "id": id,
            "name": "Fixture",
            "about": "A one-bone rig.",
            "looks": [{ "name": "Default", "wear": [], "highlights": ["idle"] }],
            "stats": {
                "joints": 1, "dangles": 0, "reaches": 0, "pieces": 0,
                "outfits": 0, "moves": 1, "fps": 30
            }
        });
        std::fs::write(dir.join("demo.json"), meta.to_string()).unwrap();
        let rig = json!({
            "skeleton": { "spine": "4.2.28" },
            "bones": [{ "name": "root" }],
            "skins": [{ "name": "default", "attachments": {} }],
            "animations": { "idle": {} }
        });
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(rig.to_string().as_bytes()).unwrap();
        std::fs::write(dir.join(PACKED_RIG), gz.finish().unwrap()).unwrap();
        std::fs::write(dir.join("rig.atlas"), "page.png\n\tsize: 1, 1\n").unwrap();
        std::fs::write(dir.join("images/page.png"), b"png").unwrap();
        std::fs::write(dir.join("thumb.png"), b"png").unwrap();
    }

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (dir, project)
    }

    #[test]
    fn built_in_demos_are_valid() {
        for (id, files) in DEMOS {
            let demo = read(None, id).unwrap_or_else(|| panic!("{id}: demo.json"));
            assert_eq!(demo.id, *id);
            assert!(!demo.local);
            assert!(!demo.looks.is_empty(), "{id}: no looks");
            for name in [PACKED_RIG, "rig.atlas", "thumb.png"] {
                assert!(files.iter().any(|(p, _)| *p == name), "{id}: no {name}");
            }
            assert!(file_in(None, id, RIG).is_some_and(|(_, gz)| gz));
        }
    }

    #[test]
    fn add_copies_and_stays_out_of_games() {
        let (_dir, project) = project();
        let local = tempfile::tempdir().unwrap();
        let root = local.path();
        fixture(root, "ant");
        let first = add_in(&project, Some(root), "ant").unwrap();
        assert_eq!(first.id, "demo-ant");
        assert!(first.error.is_none(), "{:?}", first.error);
        let folder = project.meta_dir().join("characters").join(&first.id);
        let rig: Value = mosim_project::fsutil::read_json(&folder.join(RIG)).unwrap();
        assert!(rig.get("animations").is_some());
        assert!(folder.join("rig.atlas").is_file());
        assert!(folder.join("images/page.png").is_file());
        assert!(!folder.join("demo.json").exists());
        assert_eq!(
            add_in(&project, Some(root), "ant").unwrap().id,
            "demo-ant-2"
        );
        let ant = list_in(&project, Some(root))
            .into_iter()
            .find(|d| d.id == "ant")
            .unwrap();
        assert_eq!(ant.added.len(), 2);

        let refused = characters::register(&project, &first.id).unwrap_err();
        assert!(refused.to_string().contains("demo character"), "{refused}");
        assert!(!characters::is_registered(&project, &first.id));
        assert!(matches!(
            add_in(&project, Some(root), "nope"),
            Err(Error::NotFound(_))
        ));
    }
}
