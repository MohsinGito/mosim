//! Task order may not loop (plan doc 25 Part F): `after:` names the tasks that must be built
//! first, so `Streaks → Push opt-in → Streaks` would never run. The tasks are a list of edges
//! plus the same loop check nested actors use. Saving a loop is refused and names it; a loop an
//! agent wrote into the files is a Refs error.

use mosim_project::Project;

use super::Task;
use crate::checks::nesting::{Graph, loop_through, loops};
use crate::checks::{Issue, Severity};

/// Task id → the ids in its `after:`.
#[must_use]
pub fn graph(tasks: &[Task]) -> Graph {
    tasks
        .iter()
        .map(|t| (t.id.clone(), t.after.iter().cloned().collect()))
        .collect()
}

/// The loop giving task `id` this `after:` would make, as `id → … → id`.
#[must_use]
pub fn would_loop(tasks: &[Task], id: &str, after: &[String]) -> Option<Vec<String>> {
    let mut graph = graph(tasks);
    graph.insert(id.to_owned(), after.iter().cloned().collect());
    loop_through(&graph, id)
}

/// `Streaks → Push opt-in → Streaks`: the loop by task titles.
#[must_use]
pub fn describe(tasks: &[Task], path: &[String]) -> String {
    path.iter()
        .map(|id| {
            tasks
                .iter()
                .find(|t| &t.id == id)
                .map_or(id.as_str(), |t| t.title.as_str())
        })
        .collect::<Vec<_>>()
        .join(" → ")
}

/// Refs findings: one error per loop in the task files.
#[must_use]
pub fn findings(project: &Project) -> Vec<Issue> {
    let tasks = super::load_tasks(project);
    loops(&graph(&tasks))
        .into_iter()
        .map(|path| {
            let first = tasks.iter().find(|t| t.id == path[0]);
            Issue {
                severity: Severity::Error,
                code: "task.loop".into(),
                message: format!("tasks wait for each other: {}", describe(&tasks, &path)),
                path: first.map(|t| t.path.clone()),
                r#ref: Some(format!("task:{}", path[0])),
                ..Issue::default()
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str, title: &str, after: &[&str]) -> Task {
        let mut t = super::super::parse_task(
            id,
            "v0-1",
            &format!("---\ntitle: {title}\n---\n"),
            String::new(),
        );
        t.after = after.iter().map(|s| (*s).to_owned()).collect();
        t
    }

    #[test]
    fn refuses_a_loop_and_names_it() {
        let tasks = vec![
            task("streaks", "Streaks", &[]),
            task("push", "Push opt-in", &["streaks"]),
            task("shop", "Shop", &["push"]),
        ];
        assert!(would_loop(&tasks, "shop", &["push".into()]).is_none());
        let path = would_loop(&tasks, "streaks", &["shop".into()]).unwrap();
        assert_eq!(
            describe(&tasks, &path),
            "Streaks → Shop → Push opt-in → Streaks"
        );
        assert!(would_loop(&tasks, "streaks", &["streaks".into()]).is_some());
    }
}
