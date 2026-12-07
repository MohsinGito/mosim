//! A job runs as a role and Settings says which agent CLI fills it, on a throwaway daemon with
//! fake CLIs (never a paid one): with OMP as the coding agent a release task runs on OMP (its own
//! cost read from its log), a drawing it asks for still goes to the art agent (Codex), and with
//! Codex as the coding agent the same kind of task runs on Codex. Mosim passes no model.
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

async fn set_agents(daemon: &Arc<Daemon>, coding: &str) {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut settings = call(daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({
        "omp": fixtures.join("fake-omp.sh").display().to_string(),
        "codex": fixtures.join("fake-codex-art.sh").display().to_string(),
    });
    settings["agents"] = json!({ "coding": coding, "art": "codex" });
    call(daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
}

async fn run_task(daemon: &Arc<Daemon>, project: &str, title: &str) -> Value {
    let task = call(
        daemon,
        "task.create",
        json!({ "project": project, "task": { "title": title, "release": "v0-1" } }),
    )
    .await
    .unwrap();
    call(
        daemon,
        "task.run",
        json!({ "project": project, "id": task["id"] }),
    )
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn each_role_runs_on_the_agent_settings_pick() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    set_agents(&daemon, "omp").await;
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

    // OMP is the coding agent: the task runs on it, with Mosim's files and no model.
    let session = run_task(&daemon, &project, "Ask").await;
    assert_eq!(session["harness"], "omp", "{session:#}");
    let sid = session["id"].as_str().unwrap().to_owned();
    let record = wait_session(&root, &sid, |r| {
        r["status"] == "waiting" && r["costKnown"] == true
    })
    .await;
    assert_eq!(record["cliSession"], "fake-omp", "{record:#}");
    // OMP's own cost from its log (the reply and the side call), never a guess.
    let cost = record["cost"].as_f64().unwrap();
    assert!((cost - 0.021).abs() < 1e-9, "{record:#}");
    assert_eq!(record["tokens"]["input"], 1050, "{record:#}");
    let args = std::fs::read_to_string(root.join(".omp-args.txt")).unwrap();
    for flag in [
        "--session-dir",
        "--config",
        "--append-system-prompt",
        "--no-extensions",
    ] {
        assert!(args.lines().any(|l| l == flag), "{flag}: {args}");
    }
    assert!(
        !args.contains("--model") && !args.contains("--thinking"),
        "{args}"
    );

    // A drawing it asks for (`mosim art start` from its terminal) goes to the art agent.
    let art = call(
        &daemon,
        "session.start",
        json!({
            "project": project,
            "title": "Art · Gem",
            "spawnedBy": sid,
            "request": { "section": "art", "job": "generate", "targets": [],
                         "task": "Draw a gem.", "attachments": [], "checklist": [] }
        }),
    )
    .await
    .unwrap();
    assert_eq!(art["harness"], "codex", "{art:#}");
    let art_id = art["id"].as_str().unwrap().to_owned();
    wait_session(&root, &art_id, |r| r["status"] == "done").await;

    // Codex as the coding agent: the next task runs on Codex.
    set_agents(&daemon, "codex").await;
    let session = run_task(&daemon, &project, "Shop").await;
    assert_eq!(session["harness"], "codex", "{session:#}");
    daemon.shutdown();
}
