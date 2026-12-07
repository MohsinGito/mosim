//! Nested actors may not loop (plan doc 25 C2, Part F): `hero` holding `sword` holding `hero`
//! would build forever. The actors are a list of edges (actor → the actors its tree names) plus a
//! loop check. A loop is a Refs error, and a content save that would make one is refused.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use mosim_project::{Project, fsutil};
use serde_json::Value;

use super::{Issue, Severity};

/// Actor id → the actor refs its tree names (`sword`, `kit/button`).
pub type Graph = BTreeMap<String, BTreeSet<String>>;

/// The ref an actor file is named by: `actors/hero.actor.json` → `hero`,
/// `kit/components/button.actor.json` → `kit/button`. `None` for other files.
#[must_use]
pub fn actor_key(file: &str) -> Option<String> {
    if let Some(id) = file
        .strip_prefix("actors/")
        .and_then(|f| f.strip_suffix(".actor.json"))
    {
        return (!id.contains('/')).then(|| id.to_owned());
    }
    file.strip_prefix("kit/components/")
        .and_then(|f| f.strip_suffix(".actor.json"))
        .filter(|id| !id.contains('/'))
        .map(|id| format!("kit/{id}"))
}

/// Every actor ref a file's tree names (`actor` on nodes, `repeat.actor`).
#[must_use]
pub fn refs_in(json: &Value) -> BTreeSet<String> {
    fn walk(v: &Value, out: &mut BTreeSet<String>) {
        match v {
            Value::Object(o) => {
                if let Some(Value::String(a)) = o.get("actor") {
                    if !a.is_empty() {
                        out.insert(a.clone());
                    }
                }
                for child in o.values() {
                    walk(child, out);
                }
            }
            Value::Array(a) => a.iter().for_each(|c| walk(c, out)),
            _ => {}
        }
    }
    let mut out = BTreeSet::new();
    if let Some(root) = json.get("root") {
        walk(root, &mut out);
    }
    out
}

/// The actor graph of a content folder.
#[must_use]
pub fn graph(content_dir: &Path) -> Graph {
    let mut graph = Graph::new();
    for (folder, prefix) in [("actors", "actors/"), ("kit/components", "kit/components/")] {
        let Ok(entries) = std::fs::read_dir(content_dir.join(folder)) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(key) = actor_key(&format!("{prefix}{name}")) else {
                continue;
            };
            let Ok(json) = fsutil::read_json::<Value>(&entry.path()) else {
                continue;
            };
            graph.insert(key, refs_in(&json));
        }
    }
    graph
}

/// A loop through `start`, as the path `start → … → start`.
#[must_use]
pub fn loop_through(graph: &Graph, start: &str) -> Option<Vec<String>> {
    fn dfs(
        graph: &Graph,
        at: &str,
        start: &str,
        path: &mut Vec<String>,
        seen: &mut BTreeSet<String>,
    ) -> bool {
        for next in graph.get(at).into_iter().flatten() {
            if next == start {
                path.push(next.clone());
                return true;
            }
            if seen.insert(next.clone()) {
                path.push(next.clone());
                if dfs(graph, next, start, path, seen) {
                    return true;
                }
                path.pop();
            }
        }
        false
    }
    let mut path = vec![start.to_owned()];
    let mut seen = BTreeSet::from([start.to_owned()]);
    dfs(graph, start, start, &mut path, &mut seen).then_some(path)
}

/// Every distinct loop, each once (named from its smallest actor).
#[must_use]
pub fn loops(graph: &Graph) -> Vec<Vec<String>> {
    let mut found: Vec<Vec<String>> = Vec::new();
    let mut covered = BTreeSet::new();
    for key in graph.keys() {
        if covered.contains(key) {
            continue;
        }
        if let Some(path) = loop_through(graph, key) {
            covered.extend(path.iter().cloned());
            found.push(path);
        }
    }
    found
}

/// `hero → sword → hero`.
#[must_use]
pub fn describe(path: &[String]) -> String {
    path.join(" → ")
}

/// The loop saving `candidate` as content file `file` would make, if any.
#[must_use]
pub fn would_loop(content_dir: &Path, file: &str, candidate: &Value) -> Option<Vec<String>> {
    let key = actor_key(file)?;
    let refs = refs_in(candidate);
    if refs.is_empty() {
        return None;
    }
    let mut graph = graph(content_dir);
    graph.insert(key.clone(), refs);
    loop_through(&graph, &key)
}

/// Refs findings: one error per actor loop.
#[must_use]
pub fn findings(project: &Project) -> Vec<Issue> {
    let content = project.config.content.clone();
    loops(&graph(&project.content_dir()))
        .into_iter()
        .map(|path| {
            let first = &path[0];
            let file = match first.strip_prefix("kit/") {
                Some(id) => format!("{content}/kit/components/{id}.actor.json"),
                None => format!("{content}/actors/{first}.actor.json"),
            };
            Issue {
                severity: Severity::Error,
                code: "actor.loop".into(),
                message: format!("actors nest in a loop: {}", describe(&path)),
                path: Some(file),
                r#ref: Some(format!("actor:{first}")),
                ..Issue::default()
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn write(dir: &Path, file: &str, json: &Value) {
        let path = dir.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, json.to_string()).unwrap();
    }

    #[test]
    fn finds_and_refuses_loops() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        write(
            d,
            "actors/hero.actor.json",
            &json!({ "id": "hero", "root": { "type": "group", "children": [{ "actor": "sword" }] } }),
        );
        write(
            d,
            "actors/sword.actor.json",
            &json!({ "id": "sword", "root": { "type": "sprite", "children": [{ "actor": "kit/gem" }] } }),
        );
        write(
            d,
            "kit/components/gem.actor.json",
            &json!({ "id": "gem", "root": { "type": "sprite" } }),
        );
        assert_eq!(loops(&graph(d)), Vec::<Vec<String>>::new());
        assert_eq!(
            actor_key("kit/components/gem.actor.json").as_deref(),
            Some("kit/gem")
        );
        assert_eq!(actor_key("scenes/a.scene.json"), None);

        // Saving the gem with a hero inside would close the loop.
        let bad = json!({ "id": "gem", "root": { "actor": "hero" } });
        let path = would_loop(d, "kit/components/gem.actor.json", &bad).unwrap();
        assert_eq!(describe(&path), "kit/gem → hero → sword → kit/gem");
        assert!(would_loop(d, "scenes/a.scene.json", &bad).is_none());

        // On disk, it's a finding (named once).
        write(d, "kit/components/gem.actor.json", &bad);
        let found = loops(&graph(d));
        assert_eq!(found.len(), 1);
        assert_eq!(describe(&found[0]), "hero → sword → kit/gem → hero");

        // An actor naming itself.
        let me = json!({ "id": "me", "root": { "repeat": { "each": "@x", "actor": "me" } } });
        assert_eq!(
            describe(&would_loop(d, "actors/me.actor.json", &me).unwrap()),
            "me → me"
        );
    }
}
