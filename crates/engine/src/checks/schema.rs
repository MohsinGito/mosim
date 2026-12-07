//! The schema check: content files and Mosim's own JSON against their schemas. A file that cannot
//! be read is an error; everything else about its shape is a note.

use mosim_project::content::{
    ContentFile, ContentKind, classify_content, classify_owned, is_valid_id,
};
use mosim_project::{Project, fsutil, schema};
use serde_json::Value;

use super::{Issue, Severity};

/// A note about the file's shape: Mosim reads what it can, so it never blocks.
fn issue(code: &str, message: String, path: &str) -> Issue {
    Issue {
        severity: Severity::Warning,
        code: code.to_owned(),
        message,
        path: Some(path.to_owned()),
        ..Issue::default()
    }
}

/// A file Mosim cannot read at all: the one real error here.
fn broken(code: &str, message: String, path: &str) -> Issue {
    Issue {
        severity: Severity::Error,
        ..issue(code, message, path)
    }
}

/// Validates one project-relative file. Files Mosim has no schema for yield nothing.
#[must_use]
pub fn check_file(project: &Project, rel: &str) -> Vec<Issue> {
    let content_prefix = format!("{}/", project.config.content);
    let (schema_name, item_id) = if let Some(inner) = rel.strip_prefix(&content_prefix) {
        let Some(file) = classify_content(inner) else {
            return Vec::new();
        };
        if std::path::Path::new(rel)
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("csv"))
        {
            return check_csv(project, rel, file.kind == ContentKind::Curve);
        }
        match file.kind {
            ContentKind::Ops => return check_ops(project, rel, file.id.as_deref().unwrap_or("")),
            ContentKind::OpsSchema => return check_ops_schema(project, rel),
            _ => {}
        }
        let Some(name) = file.kind.schema() else {
            return Vec::new();
        };
        (name, file.id)
    } else if let Some(file) = classify_owned(rel) {
        return check_owned(project, rel, &file);
    } else {
        match rel {
            ".mosim/project.json" => ("project", None),
            ".mosim/direction/goldens.json" => ("goldens", None),
            ".mosim/roadmap.json" => ("roadmap", None),
            _ if is_target_file(rel) => {
                let id = rel
                    .rsplit('/')
                    .next()
                    .and_then(|f| f.strip_suffix(".target.json"))
                    .map(str::to_owned);
                ("build-target", id)
            }
            _ if is_listing_file(rel) => ("store-listing", None),
            _ if character_file(rel) == Some("character") => ("character", None),
            _ if character_file(rel) == Some("body") => ("body", None),
            _ if character_file(rel) == Some("move") => {
                let name = rel
                    .rsplit('/')
                    .next()
                    .and_then(|f| f.strip_suffix(".move.json"))
                    .map(str::to_owned);
                return check_move(project, rel, name.as_deref().unwrap_or(""));
            }
            _ if is_publish_file(rel) => ("build-publish", None),
            _ if rel.starts_with(".mosim/sections/") && rel.ends_with("/section.json") => {
                return check_section(project, rel);
            }
            _ if is_view_file(rel) => return check_view(project, rel),
            _ => return Vec::new(),
        }
    };
    let Ok(path) = project.resolve(rel) else {
        return Vec::new();
    };
    let value: Value = match fsutil::read_json(&path) {
        Ok(v) => v,
        Err(err) => return vec![broken("schema.json", err.to_string(), rel)],
    };
    let mut issues = schema_issues(schema::validate(schema_name, &value), rel);
    if let Some(id) = item_id {
        issues.extend(id_issues(&id, &value, rel));
    }
    issues
}

/// One of the game's own content files (doc 30), as the loader reads it: the file name is the
/// id, so `id` and `kind` may be left out. The theme is the tokens plus `slices` and `design`.
fn check_owned(project: &Project, rel: &str, file: &ContentFile) -> Vec<Issue> {
    let Ok(path) = project.resolve(rel) else {
        return Vec::new();
    };
    let mut value: Value = match fsutil::read_json(&path) {
        Ok(v) => v,
        Err(err) => return vec![broken("schema.json", err.to_string(), rel)],
    };
    let Some(name) = file.kind.schema() else {
        return Vec::new();
    };
    let mut issues = Vec::new();
    if let Some(id) = &file.id {
        issues.extend(id_issues(id, &value, rel));
        if let Some(map) = value.as_object_mut() {
            map.entry("id").or_insert_with(|| Value::String(id.clone()));
            let kind = match file.kind {
                ContentKind::Layout => Some("layout"),
                ContentKind::Actor => Some("actor"),
                _ => None,
            };
            if let Some(kind) = kind {
                map.entry("kind").or_insert_with(|| kind.into());
            }
        }
    }
    issues.extend(schema_issues(schema::validate(name, &value), rel));
    if file.kind == ContentKind::Tokens
        && let Some(slices) = value.get("slices")
    {
        issues.extend(schema_issues(schema::validate("slices", slices), rel));
    }
    issues
}

/// Economy CSVs and curves: a header, the same number of cells on every row, and for curves
/// numbers in every cell after the first column's header.
fn check_csv(project: &Project, rel: &str, curve: bool) -> Vec<Issue> {
    let Ok(path) = project.resolve(rel) else {
        return Vec::new();
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return vec![broken(
            "schema.csv",
            "not readable as UTF-8 text".to_owned(),
            rel,
        )];
    };
    let mut lines = text.lines().filter(|l| !l.trim().is_empty()).enumerate();
    let Some((_, head)) = lines.next() else {
        return vec![issue(
            "schema.csv",
            "empty: needs a header row".to_owned(),
            rel,
        )];
    };
    let cols = head.split(',').count();
    if cols < 2 {
        return vec![issue(
            "schema.csv",
            "the header needs at least two columns".to_owned(),
            rel,
        )];
    }
    let mut issues = Vec::new();
    let mut prev_x: Option<f64> = None;
    for (i, line) in lines {
        let cells: Vec<&str> = line.split(',').collect();
        // Curves are read by their first column (level, day): it has to go up row by row.
        let x = cells.first().and_then(|c| c.trim().parse::<f64>().ok());
        if curve
            && let (Some(x), Some(prev)) = (x, prev_x)
            && x <= prev
        {
            issues.push(issue(
                "schema.csv",
                format!(
                    "row {}: the first column goes from {prev} to {x}; it has to go up row by row",
                    i + 1
                ),
                rel,
            ));
        }
        if x.is_some() {
            prev_x = x;
        }
        if cells.len() != cols && !line.contains('"') {
            issues.push(issue(
                "schema.csv",
                format!(
                    "row {}: {} cells, the header has {cols}",
                    i + 1,
                    cells.len()
                ),
                rel,
            ));
        } else if curve && cells.iter().any(|c| c.trim().parse::<f64>().is_err()) {
            issues.push(issue(
                "schema.csv",
                format!("row {}: curves hold numbers only", i + 1),
                rel,
            ));
        }
        if issues.len() >= 5 {
            break;
        }
    }
    issues
}

/// `.mosim/sections/<section>/views/<id>.json`.
fn is_view_file(rel: &str) -> bool {
    rel.strip_prefix(".mosim/sections/")
        .and_then(|r| r.split_once("/views/"))
        .is_some_and(|(section, file)| {
            !section.contains('/')
                && !file.contains('/')
                && std::path::Path::new(file)
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("json"))
        })
}

fn check_section(project: &Project, rel: &str) -> Vec<Issue> {
    let value = match read(project, rel) {
        None => return Vec::new(),
        Some(Err(e)) => return vec![e],
        Some(Ok(v)) => v,
    };
    let mut issues = schema_issues(schema::validate("section", &value), rel);
    let id = value.get("id").and_then(Value::as_str).unwrap_or_default();
    if crate::sections::Registry::builtin().get(id).is_none() {
        for key in ["name", "group", "owns", "jobs"] {
            if value.get(key).is_none() {
                issues.push(issue(
                    "schema.invalid",
                    format!("a game section needs {key:?} (only an overlay of a built-in section can leave it out)"),
                    rel,
                ));
            }
        }
    }
    let folder = rel
        .trim_start_matches(".mosim/sections/")
        .trim_end_matches("/section.json");
    if !id.is_empty() && id != folder {
        issues.push(issue(
            "schema.id-mismatch",
            format!("id {id:?} does not match the folder name ({folder:?})"),
            rel,
        ));
    }
    issues
}

/// A view spec: its schema, then refs inside it (layout cells, widgets, adapter exports).
fn check_view(project: &Project, rel: &str) -> Vec<Issue> {
    let value = match read(project, rel) {
        None => return Vec::new(),
        Some(Err(e)) => return vec![e],
        Some(Ok(v)) => v,
    };
    let errors = schema::validate("view", &value);
    if !errors.is_empty() {
        return schema_issues(errors, rel);
    }
    let section_id = rel
        .trim_start_matches(".mosim/sections/")
        .split('/')
        .next()
        .unwrap_or_default();
    let registry = crate::sections::Registry::load(project);
    let Some(section) = registry.get(section_id) else {
        return Vec::new();
    };
    crate::run::views(project, section)
        .into_iter()
        .filter(|v| v.path == rel)
        .flat_map(|v| v.problems)
        .map(|message| issue("view.invalid", message, rel))
        .collect()
}

fn schema_issues(errors: Vec<schema::SchemaIssue>, rel: &str) -> Vec<Issue> {
    errors
        .into_iter()
        .map(|e| {
            let at = if e.pointer.is_empty() {
                String::new()
            } else {
                format!("{}: ", e.pointer)
            };
            issue("schema.invalid", format!("{at}{}", e.message), rel)
        })
        .collect()
}

fn read(project: &Project, rel: &str) -> Option<Result<Value, Issue>> {
    let path = project.resolve(rel).ok().filter(|p| p.is_file())?;
    Some(fsutil::read_json(&path).map_err(|err| broken("schema.json", err.to_string(), rel)))
}

/// `ops/<id>.json` validates against the game's own `ops/<id>.schema.json` beside it.
fn check_ops(project: &Project, rel: &str, id: &str) -> Vec<Issue> {
    let value = match read(project, rel) {
        None => return Vec::new(),
        Some(Err(e)) => return vec![e],
        Some(Ok(v)) => v,
    };
    let mut issues = id_issues(id, &value, rel);
    let schema_rel = format!("{}.schema.json", rel.trim_end_matches(".json"));
    match read(project, &schema_rel) {
        Some(Ok(schema_json)) => {
            // A broken schema is reported on the schema file itself.
            if let Ok(validator) = schema::compile_custom(&schema_json) {
                issues.extend(schema_issues(
                    schema::validate_with(&validator, &value),
                    rel,
                ));
            }
        }
        Some(Err(_)) => {}
        None => issues.push(Issue {
            severity: Severity::Warning,
            ..issue(
                "ops.no-schema",
                format!(
                    "add {id}.schema.json beside it so Mosim can check it and edit it as a form"
                ),
                rel,
            )
        }),
    }
    issues
}

fn check_ops_schema(project: &Project, rel: &str) -> Vec<Issue> {
    match read(project, rel) {
        None => Vec::new(),
        Some(Err(e)) => vec![e],
        Some(Ok(value)) => match schema::compile_custom(&value) {
            Ok(_) => Vec::new(),
            Err(message) => vec![issue("schema.bad-schema", message, rel)],
        },
    }
}

fn id_issues(id: &str, value: &Value, rel: &str) -> Vec<Issue> {
    let mut issues = Vec::new();
    if !is_valid_id(id) {
        issues.push(issue(
            "schema.bad-id",
            format!("file name id {id:?} must be lowercase letters, digits, '.', '-' or '_'"),
            rel,
        ));
    }
    match value.get("id").and_then(Value::as_str) {
        Some(inner) if inner != id => issues.push(issue(
            "schema.id-mismatch",
            format!("id {inner:?} does not match the file name ({id:?})"),
            rel,
        )),
        _ => {}
    }
    issues
}

/// Validates every file Mosim has a schema for.
#[must_use]
pub fn check_project(project: &Project) -> Vec<Issue> {
    let mut files = vec![
        ".mosim/project.json".to_owned(),
        ".mosim/direction/goldens.json".to_owned(),
        ".mosim/roadmap.json".to_owned(),
    ];
    collect_json(project, &project.content_dir(), &mut files);
    files.extend(mosim_index::owned_content(
        project.root(),
        &mosim_index::ScanConfig {
            content: project.config.content.clone(),
        },
    ));
    collect_json(project, &project.sections_dir(), &mut files);
    collect_json(
        project,
        &project.meta_dir().join("build/targets"),
        &mut files,
    );
    collect_json(project, &project.meta_dir().join("build/store"), &mut files);
    collect_json(project, &project.meta_dir().join("characters"), &mut files);
    collect_json(
        project,
        &project.meta_dir().join("build/publish"),
        &mut files,
    );
    files
        .iter()
        .filter(|rel| project.resolve(rel).is_ok_and(|p| p.is_file()))
        .flat_map(|rel| check_file(project, rel))
        .collect()
}

/// Which character file a path is (doc 19): `.mosim/characters/<id>/character.json`,
/// `body.json` or `moves/<name>.move.json`.
fn character_file(rel: &str) -> Option<&'static str> {
    let rest = rel.strip_prefix(".mosim/characters/")?;
    let (id, file) = rest.split_once('/')?;
    if id.is_empty() {
        return None;
    }
    match file {
        "character.json" => Some("character"),
        "body.json" => Some("body"),
        _ => file
            .strip_prefix("moves/")
            .filter(|f| !f.contains('/') && f.ends_with(".move.json"))
            .map(|_| "move"),
    }
}

/// A move validates against its schema and its `name` matches the file.
fn check_move(project: &Project, rel: &str, name: &str) -> Vec<Issue> {
    let Ok(path) = project.resolve(rel) else {
        return Vec::new();
    };
    let value: Value = match fsutil::read_json(&path) {
        Ok(v) => v,
        Err(err) => return vec![broken("schema.json", err.to_string(), rel)],
    };
    let mut issues = schema_issues(schema::validate("move", &value), rel);
    if let Some(found) = value.get("name").and_then(Value::as_str)
        && found != name
    {
        issues.push(issue(
            "schema.id",
            format!("name is {found:?} but the file is {name}.move.json"),
            rel,
        ));
    }
    issues
}

/// `.mosim/build/store/<target>/<locale>.json` (doc 16, store listings).
fn is_listing_file(rel: &str) -> bool {
    rel.strip_prefix(".mosim/build/store/")
        .and_then(|r| r.split_once('/'))
        .is_some_and(|(_, f)| {
            !f.contains('/')
                && std::path::Path::new(f)
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("json"))
        })
}

/// `.mosim/build/publish/<target>.publish.json` (doc 16, Publish).
fn is_publish_file(rel: &str) -> bool {
    rel.strip_prefix(".mosim/build/publish/")
        .is_some_and(|f| !f.contains('/') && f.ends_with(".publish.json"))
}

/// `.mosim/build/targets/<id>.target.json` (doc 16).
fn is_target_file(rel: &str) -> bool {
    rel.strip_prefix(".mosim/build/targets/")
        .is_some_and(|f| !f.contains('/') && f.ends_with(".target.json"))
}

fn collect_json(project: &Project, dir: &std::path::Path, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            collect_json(project, &path, out);
        } else if path.extension().is_some_and(|e| e == "json" || e == "csv") {
            if let Some(rel) = project.relative(&path) {
                out.push(rel);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curves_go_up_and_hold_numbers() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".mosim")).unwrap();
        std::fs::create_dir_all(root.join(".mosim/content/economy/curves")).unwrap();
        std::fs::write(
            root.join(".mosim/project.json"),
            r#"{ "name": "T", "content": ".mosim/content" }"#,
        )
        .unwrap();
        let project = Project::open(root).unwrap();
        let curve = |text: &str| {
            std::fs::write(root.join(".mosim/content/economy/curves/xp.csv"), text).unwrap();
            check_file(&project, ".mosim/content/economy/curves/xp.csv")
                .into_iter()
                .map(|i| i.message)
                .collect::<Vec<_>>()
        };
        assert_eq!(curve("level,xp\n1,100\n2,180\n"), Vec::<String>::new());
        assert_eq!(
            curve("level,xp\n1,100\n3,180\n2,300\n"),
            ["row 4: the first column goes from 3 to 2; it has to go up row by row"]
        );
        assert_eq!(
            curve("level,xp\n1,lots\n"),
            ["row 2: curves hold numbers only"]
        );
    }
}
