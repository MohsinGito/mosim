//! Design end to end on a throwaway daemon with a fake agent CLI: the board session draws on the
//! design board, what the user says on it goes into the same conversation, "This is my game"
//! writes the docs from the board, and later changes count.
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

async fn state(daemon: &Arc<Daemon>, project: &str) -> Value {
    call(daemon, "design.state", json!({ "project": project }))
        .await
        .unwrap()
}

async fn wait_for(
    daemon: &Arc<Daemon>,
    root: &Path,
    project: &str,
    what: &str,
    ok: impl Fn(&Value) -> bool,
) -> Value {
    let started = Instant::now();
    loop {
        let s = state(daemon, project).await;
        if ok(&s) {
            return s;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "timed out waiting for {what}: {:#}\n{}",
            json!({ "board": s["boardJob"], "docs": s["docsJob"] }),
            std::fs::read_to_string(root.join(".fake-log")).unwrap_or_default()
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn ids(s: &Value) -> Vec<String> {
    let mut out: Vec<String> = s["board"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap().to_owned())
        .collect();
    out.sort();
    out
}

fn log(root: &Path) -> String {
    std::fs::read_to_string(root.join(".fake-log")).unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn idea_to_board_to_docs() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);

    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-design.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Merge Tower" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();
    call(
        &daemon,
        "intake.add",
        json!({ "project": project, "text": "Merge heroes and auto-battle up a tower." }),
    )
    .await
    .unwrap();

    // The docs can't be written from an empty board.
    let err = call(
        &daemon,
        "design.start",
        json!({ "project": project, "job": "docs" }),
    )
    .await
    .unwrap_err();
    assert!(err.contains("draw the game"), "{err}");

    // "Draw my game": the board session draws on the design board.
    call(
        &daemon,
        "design.start",
        json!({ "project": project, "job": "board" }),
    )
    .await
    .unwrap();
    let s = wait_for(&daemon, &root, &project, "the board", |s| {
        s["boardJob"]["status"] == "done" && ids(s).len() == 2
    })
    .await;
    assert_eq!(ids(&s), vec!["home", "idea"]);
    assert_eq!(s["approved"], false);
    let session = s["boardJob"]["session"].as_str().unwrap().to_owned();

    // What the user says on the board, with what they pointed at, goes into the same session.
    call(
        &daemon,
        "board.send",
        json!({ "project": project, "board": "design", "words": "Add a shop", "pointed": ["home"] }),
    )
    .await
    .unwrap();
    let s = wait_for(&daemon, &root, &project, "the shop", |s| ids(s).len() == 3).await;
    assert_eq!(s["boardJob"]["session"], session);
    let said = log(&root);
    assert!(said.contains("Add a shop"), "{said}");
    assert!(said.contains("`home`"), "{said}");

    // "This is my game": the docs are written from the board, which is now what they come from.
    let s = call(
        &daemon,
        "design.start",
        json!({ "project": project, "job": "docs" }),
    )
    .await
    .unwrap();
    assert_eq!(s["approved"], true);
    assert_eq!(s["changes"], 0);
    wait_for(&daemon, &root, &project, "the docs", |s| {
        s["docsJob"]["status"] == "done"
    })
    .await;
    assert!(root.join("docs/brief.md").is_file());

    // A change after that shows as one change.
    call(
        &daemon,
        "board.write",
        json!({ "project": project, "board": "design",
            "item": { "id": "boss", "type": "note", "text": "A boss every ten floors", "by": "user" } }),
    )
    .await
    .unwrap();
    let s = state(&daemon, &project).await;
    assert_eq!(s["changes"], 1);
}
