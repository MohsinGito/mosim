//! One change path (doc 25 A4) on a throwaway daemon with a fake agent CLI: the user drags an
//! object the agent's code made while the session runs. The session hears it as one line with the
//! user's next message; when the agent then writes over the value, the task lands in Review with
//! the conflict, and "Keep mine" writes the user's value back.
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

async fn wait_for(what: &str, mut done: impl FnMut() -> Option<Value>) -> Value {
    let started = Instant::now();
    loop {
        if let Some(v) = done() {
            return v;
        }
        assert!(started.elapsed() < Duration::from_secs(30), "never: {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn a_hand_edit_reaches_the_session_and_an_overwrite_lands_in_review() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);

    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-hand.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Dino" }),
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
    let task = call(
        &daemon,
        "task.create",
        json!({ "project": project, "task": { "title": "Place the dino", "release": "v0-1" } }),
    )
    .await
    .unwrap();
    let task_id = task["id"].as_str().unwrap().to_owned();
    let session = call(
        &daemon,
        "task.run",
        json!({ "project": project, "id": task_id }),
    )
    .await
    .unwrap();
    let sid = session["id"].as_str().unwrap().to_owned();
    let record_path = root.join(format!(".mosim/local/sessions/{sid}/session.json"));

    // The agent wrote the scene and is still working.
    let file = "src/scenes/Level.ts";
    wait_for("the session touched the scene", || {
        let r = read_json(&record_path);
        r["touched"]
            .as_array()
            .is_some_and(|t| t.iter().any(|f| f == file))
            .then_some(r)
    })
    .await;

    // The user drags the dino: Mosim rewrites the literal.
    let line = std::fs::read_to_string(root.join(file))
        .unwrap()
        .lines()
        .nth(2)
        .unwrap()
        .to_owned();
    let col = line.find("this.add").unwrap() + 1;
    let edit = call(
        &daemon,
        "code.edit",
        json!({
            "project": project,
            "site": format!("{file}:3:{col}"),
            "changes": [{ "prop": "x", "before": 640, "after": 700, "code": { "ctorArg": 0 } }],
        }),
    )
    .await
    .unwrap();
    assert_eq!(edit["written"], json!(["x"]), "{edit:#}");
    let hand = read_json(&root.join(".mosim/hand-edits.json"));
    assert_eq!(hand["edits"][0]["value"], 700, "{hand:#}");
    std::fs::write(root.join(".go"), "").unwrap();

    // The agent is done and the task is in Review: nothing is sent to the agent for the edit.
    let task_file = root.join(format!(".mosim/releases/v0-1/tasks/{task_id}.md"));
    let in_review = || {
        std::fs::read_to_string(&task_file)
            .unwrap_or_default()
            .contains("status: review")
            .then_some(Value::Null)
    };
    wait_for("the task is in review", in_review).await;
    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap();
    assert_eq!(log.lines().count(), 1, "{log}");

    // The user's next message carries the notice, as one line. Mosim closes the finished agent
    // first, so the message starts it again.
    let events_path = root.join(format!(".mosim/local/sessions/{sid}/events.jsonl"));
    tokio::time::sleep(Duration::from_secs(5)).await;
    call(
        &daemon,
        "session.reply",
        json!({ "project": project, "id": sid, "text": "carry on" }),
    )
    .await
    .unwrap();
    wait_for("the agent's second turn is checked", || {
        std::fs::read_to_string(&events_path)
            .unwrap_or_default()
            .contains("Agent changed a value you set by hand")
            .then_some(Value::Null)
    })
    .await;
    wait_for("the task is back in review", in_review).await;
    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap();
    let lines: Vec<&str> = log.lines().collect();
    assert_eq!(lines.len(), 2, "{log}");
    let events = std::fs::read_to_string(&events_path).unwrap();
    assert!(
        events.contains("The user set Level.ts:3 x 640→700 by hand. Keep it."),
        "{events}"
    );
    assert!(
        std::fs::read_dir(root.join(format!(".mosim/local/sessions/{sid}")))
            .unwrap()
            .all(|e| e.unwrap().file_name() != "context.pending"),
        "the notice was handed over with the message"
    );

    // The agent wrote over it: a conflict for the user, named in the session.
    let hand = read_json(&root.join(".mosim/hand-edits.json"));
    let entry = &hand["edits"][0];
    assert_eq!(entry["agent"]["value"], 500, "{hand:#}");
    assert_eq!(entry["agent"]["task"], task_id.as_str(), "{hand:#}");
    assert_eq!(entry["agent"]["session"], sid.as_str(), "{hand:#}");
    let events =
        std::fs::read_to_string(root.join(format!(".mosim/local/sessions/{sid}/events.jsonl")))
            .unwrap();
    assert!(
        events.contains("Agent changed a value you set by hand: dino x 700→500"),
        "{events}"
    );
    // The agent's write is in the undo history, after the hand edit.
    let edits = call(&daemon, "content.undo", json!({ "project": project })).await;
    assert!(edits.is_ok(), "{edits:?}");
    assert!(
        std::fs::read_to_string(root.join(file))
            .unwrap()
            .contains("image(700, 288")
    );
    call(&daemon, "content.redo", json!({ "project": project }))
        .await
        .unwrap();

    // Keep mine: the user's value is back, the conflict settled.
    call(
        &daemon,
        "hand.resolve",
        json!({ "project": project, "id": entry["id"], "keep": "mine" }),
    )
    .await
    .unwrap();
    assert!(
        std::fs::read_to_string(root.join(file))
            .unwrap()
            .contains("image(700, 288")
    );
    let hand = read_json(&root.join(".mosim/hand-edits.json"));
    assert!(hand["edits"][0].get("agent").is_none(), "{hand:#}");
    daemon.shutdown();
}
