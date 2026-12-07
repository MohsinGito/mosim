//! The game's content files by id, wherever they live (doc 30): its own files anywhere in its
//! source (`<id>.screen.json`, `<id>.actor.json`, `<id>.feel.json`, `theme.json`) first, then the
//! content folder a game on `@mosim/runtime` keeps (`ui/<id>.layout.json`, `kit/tokens.json`…).
//! Paths are project-relative; [`name`] gives the name edits and the live link use.

use std::collections::BTreeMap;

use mosim_project::content::{ContentKind, classify_content, classify_owned};
use mosim_project::{Project, fsutil};
use serde_json::{Map, Value};

/// Project-relative paths of the game's own content files.
#[must_use]
pub fn owned(project: &Project) -> Vec<String> {
    let mut out = mosim_index::owned_content(
        project.root(),
        &mosim_index::ScanConfig {
            content: project.config.content.clone(),
        },
    );
    out.sort();
    out
}

/// Every content file of `kind` as `id → path`: the game's own first, then the content folder's
/// (an id the game's own files have wins).
#[must_use]
pub fn list(project: &Project, kind: ContentKind) -> BTreeMap<String, String> {
    list_in(project, &owned(project), kind)
}

/// [`list`] over an already walked set of the game's own files.
#[must_use]
pub fn list_in(project: &Project, owned: &[String], kind: ContentKind) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for rel in owned {
        if let Some(f) = classify_owned(rel).filter(|f| f.kind == kind)
            && let Some(id) = f.id
        {
            out.entry(id).or_insert_with(|| rel.clone());
        }
    }
    let content = project.content_dir();
    let prefix = &project.config.content;
    for dir in legacy_dirs(kind) {
        let Ok(rd) = std::fs::read_dir(content.join(dir)) else {
            continue;
        };
        for entry in rd.flatten() {
            let Some(file) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let inner = format!("{dir}/{file}");
            if let Some(f) = classify_content(&inner).filter(|f| f.kind == kind)
                && let Some(id) = f.id
            {
                out.entry(id).or_insert_with(|| format!("{prefix}/{inner}"));
            }
        }
    }
    out
}

/// Where the content folder keeps one kind.
fn legacy_dirs(kind: ContentKind) -> &'static [&'static str] {
    match kind {
        ContentKind::Layout => &["ui"],
        ContentKind::Actor => &["actors"],
        ContentKind::Component => &["kit/components"],
        ContentKind::Feel => &["feel"],
        _ => &[],
    }
}

/// The file for one id, or `None` when the game has none.
#[must_use]
pub fn find(project: &Project, kind: ContentKind, id: &str) -> Option<String> {
    list(project, kind).remove(id)
}

/// Whether `path` is one of the game's own files rather than the content folder's.
#[must_use]
pub fn is_owned(project: &Project, path: &str) -> bool {
    !path.starts_with(&format!("{}/", project.config.content))
}

/// The name edits and the live link use for a project-relative path: inside the content
/// folder, relative to it; the game's own files led by `/`.
#[must_use]
pub fn name(project: &Project, path: &str) -> String {
    path.strip_prefix(&format!("{}/", project.config.content))
        .map_or_else(|| format!("/{path}"), str::to_owned)
}

/// The project-relative path for a content name ([`name`]'s inverse).
#[must_use]
pub fn path_of(project: &Project, name: &str) -> String {
    name.strip_prefix('/').map_or_else(
        || format!("{}/{name}", project.config.content),
        str::to_owned,
    )
}

/// A game on `@mosim/runtime` keeps its content in the content folder.
#[must_use]
pub fn on_runtime(project: &Project) -> bool {
    crate::runtime_pkg::state(project).wired
}

/// The game's theme (colours, fonts, text styles, slices): its own `theme.json`, else the
/// content folder's `kit/tokens.json` when there is one.
#[must_use]
pub fn theme(project: &Project) -> Option<String> {
    theme_in(project, &owned(project))
}

/// [`theme`] over an already walked set of the game's own files.
#[must_use]
pub fn theme_in(project: &Project, owned: &[String]) -> Option<String> {
    owned
        .iter()
        .find(|rel| classify_owned(rel).is_some_and(|f| f.kind == ContentKind::Tokens))
        .cloned()
        .or_else(|| {
            let legacy = format!("{}/kit/tokens.json", project.config.content);
            project.root().join(&legacy).is_file().then_some(legacy)
        })
}

/// Where a theme edit goes when the game has none yet: the content folder for a game on the
/// runtime, else `theme.json` in the game's source folder.
#[must_use]
pub fn theme_to_write(project: &Project) -> String {
    if let Some(found) = theme(project) {
        return found;
    }
    if on_runtime(project) {
        return format!("{}/kit/tokens.json", project.config.content);
    }
    if project.root().join("src").is_dir() {
        "src/theme.json".to_owned()
    } else {
        "theme.json".to_owned()
    }
}

/// Reads a project-relative JSON file (`Null` when missing or broken).
#[must_use]
pub fn read(project: &Project, path: &str) -> Value {
    fsutil::read_json::<Value>(&project.root().join(path)).unwrap_or(Value::Null)
}

/// The slices by name, from every kit file that has them ([`kit`]).
#[must_use]
pub fn slices(project: &Project) -> Map<String, Value> {
    kit(project)
        .tokens
        .get("slices")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// A screen's sample states and the file they are in: a screen file's own `states`, or the
/// content folder's `<id>.states.json` beside its layout.
#[must_use]
pub fn screen_states(project: &Project, screen: &str) -> (Option<Map<String, Value>>, String) {
    if let Some(base) = screen.strip_suffix(".layout.json") {
        let path = format!("{base}.states.json");
        let states = read(project, &path).as_object().cloned();
        return (states, path);
    }
    let states = read(project, screen)
        .get("states")
        .and_then(Value::as_object)
        .cloned();
    (states, screen.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".mosim/content/ui")).unwrap();
        std::fs::create_dir_all(root.join("src/ui")).unwrap();
        std::fs::write(
            root.join(".mosim/project.json"),
            r#"{"name":"t","engine":"phaser","content":".mosim/content"}"#,
        )
        .unwrap();
        let project = Project::open(root).unwrap();
        (dir, project)
    }

    #[test]
    fn finds_the_games_own_files_first_and_the_content_folders_after() {
        let (dir, project) = game();
        let root = dir.path();
        std::fs::write(
            root.join("src/ui/shop.screen.json"),
            r#"{"states":{"default":{}},"root":{"type":"group"}}"#,
        )
        .unwrap();
        std::fs::write(root.join(".mosim/content/ui/old.layout.json"), "{}").unwrap();
        std::fs::write(
            root.join(".mosim/content/ui/old.states.json"),
            r#"{"default":{}}"#,
        )
        .unwrap();
        let screens = list(&project, ContentKind::Layout);
        assert_eq!(screens["shop"], "src/ui/shop.screen.json");
        assert_eq!(screens["old"], ".mosim/content/ui/old.layout.json");
        assert_eq!(name(&project, &screens["shop"]), "/src/ui/shop.screen.json");
        assert_eq!(name(&project, &screens["old"]), "ui/old.layout.json");
        assert_eq!(
            path_of(&project, "/src/ui/shop.screen.json"),
            screens["shop"]
        );
        let (states, at) = screen_states(&project, &screens["shop"]);
        assert!(states.unwrap().contains_key("default"));
        assert_eq!(at, "src/ui/shop.screen.json");
        let (states, at) = screen_states(&project, &screens["old"]);
        assert!(states.unwrap().contains_key("default"));
        assert_eq!(at, ".mosim/content/ui/old.states.json");
    }
}

/// The kit split by kind (`kit/colors.json`, `kit/texts.json`, `kit/fonts.json`, `kit/sizes.json`,
/// `kit/slices/<folder>/<id>.slice.json`), merged over the one-file theme like the runtime does.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Kit {
    /// Colours (`color`), fonts (`font`, families), text styles (`text`), sizes and `slices`.
    pub tokens: Value,
    /// The kit folder (project-relative), when the game has split kit files.
    pub folder: Option<String>,
    /// Token group (`color`, `text`, `font`, `sizes`) → the split file holding it.
    pub parts: BTreeMap<String, String>,
    /// Slice id → its own file and the folder it is arranged in (`""` at the top).
    pub slice_files: BTreeMap<String, (String, String)>,
    /// Font name → its font file (project-relative), from `fonts.json` `{ family, file }`.
    pub font_files: BTreeMap<String, String>,
}

/// Token group of a split kit file kind.
fn part_of(kind: ContentKind) -> Option<&'static str> {
    Some(match kind {
        ContentKind::KitColors => "color",
        ContentKind::KitTexts => "text",
        ContentKind::KitFonts => "font",
        ContentKind::KitSizes => "sizes",
        _ => return None,
    })
}

/// The kit's split files: the game's own (a `kit/` folder in its source), else the content
/// folder's `kit/`. Paths are project-relative.
fn kit_paths(project: &Project, owned: &[String]) -> Vec<(String, ContentKind, Option<String>)> {
    let mut out: Vec<(String, ContentKind, Option<String>)> = owned
        .iter()
        .filter_map(|rel| {
            let f = classify_owned(rel)?;
            (part_of(f.kind).is_some() || f.kind == ContentKind::Slice)
                .then(|| (rel.clone(), f.kind, f.id))
        })
        .collect();
    if !out.is_empty() {
        return out;
    }
    let content = project.content_dir();
    let kit = content.join("kit");
    for path in files_under(&kit) {
        let Some(inner) = fsutil::relative_slash(&content, &path) else {
            continue;
        };
        if let Some(f) = classify_content(&inner)
            && (part_of(f.kind).is_some() || f.kind == ContentKind::Slice)
        {
            out.push((format!("{}/{inner}", project.config.content), f.kind, f.id));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// The game's kit: [`Kit`].
#[must_use]
pub fn kit(project: &Project) -> Kit {
    kit_in(project, &owned(project))
}

/// [`kit`] over an already walked set of the game's own files.
#[must_use]
pub fn kit_in(project: &Project, owned: &[String]) -> Kit {
    let mut tokens = theme_in(project, owned)
        .map(|p| read(project, &p))
        .filter(Value::is_object)
        .unwrap_or_else(|| Value::Object(Map::new()));
    let mut slices = slices_of(project, &tokens);
    let mut out = Kit::default();
    for (path, kind, id) in kit_paths(project, owned) {
        let value = read(project, &path);
        if out.folder.is_none() {
            let at = path.rfind("/kit/").map_or(0, |i| i + 1);
            out.folder = Some(format!("{}kit", &path[..at]));
        }
        if let Some(part) = part_of(kind) {
            out.parts.insert(part.to_owned(), path.clone());
            let Some(map) = value.as_object() else {
                continue;
            };
            let obj = tokens.as_object_mut().expect("tokens is an object");
            if part == "sizes" {
                for (k, v) in map {
                    obj.insert(k.clone(), v.clone());
                }
                continue;
            }
            let group = obj.entry(part).or_insert_with(|| Value::Object(Map::new()));
            if !group.is_object() {
                *group = Value::Object(Map::new());
            }
            let group = group.as_object_mut().expect("just made an object");
            for (k, v) in map {
                let v = if part == "font" {
                    if let Some(file) = v.get("file").and_then(Value::as_str) {
                        out.font_files.insert(k.clone(), file.to_owned());
                    }
                    v.get("family").cloned().unwrap_or_else(|| v.clone())
                } else {
                    v.clone()
                };
                group.insert(k.clone(), v);
            }
        } else if let Some(id) = id
            && value.is_object()
        {
            let folder = path
                .rsplit_once("/kit/slices/")
                .and_then(|(_, rest)| rest.rsplit_once('/'))
                .map_or_else(String::new, |(f, _)| f.to_owned());
            out.slice_files.insert(id.clone(), (path.clone(), folder));
            slices.insert(id, value);
        }
    }
    tokens
        .as_object_mut()
        .expect("tokens is an object")
        .insert("slices".into(), Value::Object(slices));
    out.tokens = tokens;
    out
}

/// The one-file slices: the theme's `slices`, then the content folder's `kit/slices.json`.
fn slices_of(project: &Project, theme: &Value) -> Map<String, Value> {
    let mut out = theme
        .get("slices")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let legacy = read(
        project,
        &format!("{}/kit/slices.json", project.config.content),
    );
    for (k, v) in legacy.as_object().into_iter().flatten() {
        out.entry(k.clone()).or_insert_with(|| v.clone());
    }
    out.retain(|k, _| !k.starts_with('$'));
    out
}

/// Every file under `dir`, at any depth.
fn files_under(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(files_under(&path));
        } else {
            out.push(path);
        }
    }
    out
}
