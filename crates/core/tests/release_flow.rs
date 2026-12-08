//! A release from plan to ship on a throwaway daemon with a fake agent CLI (doc 23): one plan
//! session writes the release's tasks and nothing builds until Build; the Board then runs the
//! task in its own session to Review; accepting it writes the release log and, as the last task,
//! moves the release to Ship.
#![cfg(unix)]

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use serde_json::{Value, json};

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap_or_default()).unwrap_or(Value::Null)
}

/// Waits until `done` holds for the session record, failing with its events after 30 s.
async fn wait_session(root: &Path, id: &str, done: impl Fn(&Value) -> bool) -> Value {
    let path = root.join(format!(".mosim/local/sessions/{id}/session.json"));
    let started = Instant::now();
    loop {
        let r = read_json(&path);
        if done(&r) {
            return r;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "session {id} never got there: {r:#}\n{}",
            std::fs::read_to_string(root.join(format!(".mosim/local/sessions/{id}/events.jsonl")))
                .unwrap_or_default()
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// The first release as the Releases view sees it.
fn release(root: &Path) -> Value {
    let project = mosim_project::Project::open(root.to_owned()).unwrap();
    let state = mosim_engine::releases::load(&project).unwrap();
    serde_json::to_value(&state.releases[0]).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn a_release_goes_from_plan_to_ship() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);

    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-release.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Frost" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    let created = call(
        &daemon,
        "release.create",
        json!({ "project": project, "release": { "text": "v0.1 First hour", "goal": "Is the first hour fun?" } }),
    )
    .await
    .unwrap();
    assert_eq!(created["id"], "v0-1");
    call(
        &daemon,
        "release.feature.add",
        json!({ "project": project, "release": "v0-1", "title": "Notes", "why": "Players keep notes." }),
    )
    .await
    .unwrap();

    // Plan: one session writes the tasks; nothing builds yet.
    let plan = call(
        &daemon,
        "release.plan",
        json!({ "project": project, "id": "v0-1" }),
    )
    .await
    .unwrap();
    assert_eq!(plan["section"], "release");
    assert_eq!(plan["job"], "plan");
    let plan_id = plan["id"].as_str().unwrap().to_owned();
    wait_session(&root, &plan_id, |r| r["status"] == "done").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let r = release(&root);
    assert_eq!(r["status"], "planning", "{r:#}");
    assert_eq!(r["tasks"][0]["id"], "notes", "{r:#}");
    assert_eq!(r["tasks"][0]["status"], "todo", "{r:#}");

    // Build: the Board runs the task in its own session, to Review.
    let queue = call(
        &daemon,
        "release.build",
        json!({ "project": project, "id": "v0-1" }),
    )
    .await
    .unwrap();
    assert_eq!(queue["running"], true);
    let started = Instant::now();
    let task = loop {
        let r = release(&root);
        if r["tasks"][0]["status"] == "review" {
            break r["tasks"][0].clone();
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "the task never reached Review: {r:#}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_eq!(task["checklist"][0]["done"], true, "{task:#}");
    let build_id = task["sessions"][0].as_str().unwrap().to_owned();
    assert_ne!(build_id, plan_id, "a task gets a fresh session");
    let build = wait_session(&root, &build_id, |r| r["status"] == "done").await;
    assert_eq!(build["task"], "notes");
    assert_eq!(build["job"], "build");

    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap();
    let lines: Vec<&str> = log.lines().collect();
    assert_eq!(lines.len(), 2, "{log}");
    assert!(
        lines[0].contains("Plan release v0.1 \"First hour\""),
        "{log}"
    );
    assert!(
        lines[0].contains("notes · Notes: Players keep notes."),
        "{log}"
    );
    assert!(lines[1].contains("Task notes: Notes module"), "{log}");
    assert!(lines[1].contains("mosim task tick notes"), "{log}");

    // Accept: Done, a log line, and the release moves to Ship.
    call(
        &daemon,
        "task.accept",
        json!({ "project": project, "id": "notes" }),
    )
    .await
    .unwrap();
    let r = release(&root);
    assert_eq!(r["status"], "shipping", "{r:#}");
    let line = r["log"][0].as_str().unwrap_or_default();
    // The line is the build session's final note.
    assert!(line.contains("notes · Added src/notes.ts"), "{r:#}");
    daemon.shutdown();
}

/// A task that touches a direction gets a brief naming that direction's skill and its recipe;
/// every session has the skill; and what the agent built from the recipe is noted with the
/// recipe's version.
#[tokio::test(flavor = "multi_thread")]
async fn a_task_gets_its_directions_and_recipes() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-release.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Frost" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();
    let recipes = root.join(".mosim/direction/recipes/feel");
    std::fs::create_dir_all(&recipes).unwrap();
    std::fs::write(
        recipes.join("run-attack.recipe.json"),
        r#"{ "name": "Run attack", "effort": "showpiece", "words": "Dash in and hit.",
             "steps": [{ "id": "cast-ring" }, { "id": "punch" }] }"#,
    )
    .unwrap();
    call(
        &daemon,
        "release.create",
        json!({ "project": project, "release": { "text": "v0.1 First hour" } }),
    )
    .await
    .unwrap();
    let tasks = root.join(".mosim/releases/v0-1/tasks");
    std::fs::create_dir_all(&tasks).unwrap();
    std::fs::write(
        tasks.join("hit.md"),
        "---\nid: hit\ntitle: hit\nkind: feature\norder: 1\nstatus: todo\ndirections: [feel]\nrecipes: [feel/run-attack]\n---\n## Why\nHits matter.\n\n## Checklist\n- [ ] The hit\n",
    )
    .unwrap();

    call(
        &daemon,
        "release.build",
        json!({ "project": project, "id": "v0-1" }),
    )
    .await
    .unwrap();
    let started = Instant::now();
    let session = loop {
        let r = release(&root);
        if let Some(id) = r["tasks"][0]["sessions"][0].as_str() {
            break id.to_owned();
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "the task never started: {r:#}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    wait_session(&root, &session, |r| r["status"] == "done").await;
    call(&daemon, "release.pause", json!({ "project": project }))
        .await
        .unwrap();

    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap();
    assert!(log.contains("skill `mosim-feel`"), "{log}");
    assert!(
        log.contains("`recipe:feel/run-attack` is Run attack, showpiece, 2 steps"),
        "{log}"
    );
    assert!(
        log.contains("mosim board status recipe:feel/run-attack"),
        "{log}"
    );
    // Every session has the directions in their skills, made from the cards and recipes; Feel's
    // is inside the Feel tab's skill.
    let skill =
        std::fs::read_to_string(root.join(".mosim/local/agents/skills/mosim-feel/SKILL.md"))
            .unwrap();
    assert!(skill.contains("`recipe:feel/run-attack`"), "{skill}");
    assert!(
        !root
            .join(".mosim/local/agents/skills/direction-done")
            .exists()
    );
    // What the agent made names the recipe; Mosim noted the version it was made from.
    let started = Instant::now();
    loop {
        let made = read_json(&root.join(".mosim/direction/made.json"));
        if made["src/fx/hit.feel.json"]["recipe"] == "feel/run-attack" {
            assert_eq!(made["src/fx/hit.feel.json"]["session"], session.as_str());
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "made.json never named the hit: {made:#}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    daemon.shutdown();
}

/// The queue moves on only once a built task is in Review: a task waiting on
/// it (`after:`) goes next, not a later independent one.
#[tokio::test(flavor = "multi_thread")]
async fn the_queue_waits_for_review_before_picking_the_next_task() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-release.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Frost" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    call(
        &daemon,
        "release.create",
        json!({ "project": project, "release": { "text": "v0.1 First hour" } }),
    )
    .await
    .unwrap();
    let tasks = root.join(".mosim/releases/v0-1/tasks");
    std::fs::create_dir_all(&tasks).unwrap();
    for (id, order, after, touches) in [
        ("engine", 1, "", ""),
        ("screen", 2, "engine", "ui:screen"),
        ("hotel", 3, "", "ui:hotel"),
    ] {
        std::fs::write(
            tasks.join(format!("{id}.md")),
            format!(
                "---\nid: {id}\ntitle: {id}\nkind: feature\nafter: [{after}]\norder: {order}\nstatus: todo\ntouches: [{touches}]\n---\n## Why\nIt matters.\n"
            ),
        )
        .unwrap();
    }

    call(
        &daemon,
        "release.build",
        json!({ "project": project, "id": "v0-1" }),
    )
    .await
    .unwrap();
    let started = Instant::now();
    loop {
        let r = release(&root);
        let task = |id: &str| {
            r["tasks"]
                .as_array()
                .and_then(|t| t.iter().find(|t| t["id"] == id).cloned())
                .unwrap_or(Value::Null)
        };
        let has_session = |id: &str| {
            task(id)["sessions"]
                .as_array()
                .is_some_and(|s| !s.is_empty())
        };
        assert!(!has_session("hotel"), "hotel started before screen: {r:#}");
        if has_session("screen") {
            assert_eq!(task("engine")["status"], "review", "{r:#}");
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "screen never started: {r:#}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    call(&daemon, "release.pause", json!({ "project": project }))
        .await
        .unwrap();
    daemon.shutdown();
}

/// A task whose agent hits something only the user can fix doesn't hold the release: its
/// blockers go under Blocked, the queue starts the next task, and "Fixed" resumes the session.
#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn a_blocked_task_is_listed_and_the_queue_goes_on() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-release.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Frost" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();
    call(
        &daemon,
        "release.create",
        json!({ "project": project, "release": { "text": "v0.1 First hour" } }),
    )
    .await
    .unwrap();
    let tasks = root.join(".mosim/releases/v0-1/tasks");
    std::fs::create_dir_all(&tasks).unwrap();
    for (id, order) in [("jam", 1), ("next", 2)] {
        std::fs::write(
            tasks.join(format!("{id}.md")),
            format!(
                "---\nid: {id}\ntitle: {id}\nkind: feature\norder: {order}\nstatus: todo\ntouches: [ui:{id}]\n---\n## Why\nIt matters.\n"
            ),
        )
        .unwrap();
    }

    call(
        &daemon,
        "release.build",
        json!({ "project": project, "id": "v0-1" }),
    )
    .await
    .unwrap();
    let task = |r: &Value, id: &str| {
        r["tasks"]
            .as_array()
            .and_then(|t| t.iter().find(|t| t["id"] == id).cloned())
            .unwrap_or(Value::Null)
    };
    let started = Instant::now();
    let r = loop {
        let r = release(&root);
        if task(&r, "next")["status"] == "review" {
            break r;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "next never reached Review: {r:#}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let jam = task(&r, "jam");
    assert_eq!(jam["status"], "building", "{r:#}");
    assert_eq!(jam["step"], "blocked", "{r:#}");
    assert_eq!(
        jam["blocked"],
        json!([{ "text": "No ElevenLabs key: the hit sound", "fix": "add it in Settings" }])
    );
    let session = jam["sessions"][0].as_str().unwrap().to_owned();
    let record = wait_session(&root, &session, |r| r["status"] == "done").await;
    assert!(record["question"].is_null(), "{record:#}");

    // The user fixed it: the blockers clear and the same session goes on to Review.
    let unblocked = call(
        &daemon,
        "task.unblock",
        json!({ "project": project, "id": "jam" }),
    )
    .await
    .unwrap();
    assert_eq!(unblocked["blocked"], json!([]));
    let started = Instant::now();
    loop {
        let r = release(&root);
        if task(&r, "jam")["status"] == "review" {
            assert_eq!(task(&r, "jam")["sessions"], json!([session]), "{r:#}");
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "jam never reached Review: {r:#}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap_or_default();
    assert!(
        log.contains("The user says they fixed what blocked this task"),
        "{log}"
    );
    daemon.shutdown();
}

/// Continue on a stopped task goes on in its session, not a new one.
#[tokio::test]
async fn continue_resumes_a_stopped_task() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-release.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Frost" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();
    call(
        &daemon,
        "release.create",
        json!({ "project": project, "release": { "text": "v0.1 First hour" } }),
    )
    .await
    .unwrap();
    let id = "s20260101-000000-aaaa";
    let session = root.join(".mosim/local/sessions").join(id);
    std::fs::create_dir_all(&session).unwrap();
    std::fs::write(
        session.join("session.json"),
        json!({
            "id": id,
            "harness": "claude-code",
            "section": "release",
            "job": "build",
            "task": "map",
            "status": "stopped",
            "cliSession": "c1",
        })
        .to_string(),
    )
    .unwrap();
    let tasks = root.join(".mosim/releases/v0-1/tasks");
    std::fs::create_dir_all(&tasks).unwrap();
    std::fs::write(
        tasks.join("map.md"),
        format!(
            "---\nid: map\ntitle: map\nkind: feature\nstatus: building\nstep: stopped\nsessions: [{id}]\n---\n## Why\nIt matters.\n"
        ),
    )
    .unwrap();

    call(
        &daemon,
        "task.resume",
        json!({ "project": project, "id": "map" }),
    )
    .await
    .unwrap();
    let started = Instant::now();
    loop {
        let log = std::fs::read_to_string(root.join(".fake-log")).unwrap_or_default();
        if log.contains("Continue where you left off") {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "nothing went on: {log}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(release(&root)["tasks"][0]["sessions"], json!([id]));
    daemon.shutdown();
}
