//! A session opened and left without a message has no saved CLI conversation (the CLI writes it
//! only once it's sent one): opening its terminal again starts a fresh conversation instead of
//! resuming one that isn't there ("No conversation found with session ID").
#![cfg(unix)]

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use serde_json::{Value, json};

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
}

/// How the fake CLI was started, once it has.
async fn args(root: &Path) -> String {
    for _ in 0..100 {
        if let Ok(a) = std::fs::read_to_string(root.join(".fake-args")) {
            return a;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the fake CLI never started");
}

async fn open_with_log(saved: bool) -> (String, Value) {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-args.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Fresh" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    let id = "s20260101-000000-abcd";
    let session = root.join(".mosim/local/sessions").join(id);
    std::fs::create_dir_all(&session).unwrap();
    std::fs::write(
        session.join("session.json"),
        json!({
            "id": id,
            "harness": "claude-code",
            "section": "game",
            "job": "roadmap",
            "status": "waiting",
            "cliSession": "c1",
        })
        .to_string(),
    )
    .unwrap();
    // Where the CLI said it keeps the conversation.
    let log = dir.path().join("c1.jsonl");
    if saved {
        std::fs::write(&log, "{}\n").unwrap();
    }
    std::fs::write(
        session.join("tail.json"),
        json!({ "log": log.display().to_string() }).to_string(),
    )
    .unwrap();

    call(
        &daemon,
        "session.terminal",
        json!({ "project": project, "id": id }),
    )
    .await
    .unwrap();
    let args = args(&root).await;
    let record: Value =
        serde_json::from_str(&std::fs::read_to_string(session.join("session.json")).unwrap())
            .unwrap();
    let _ = call(
        &daemon,
        "session.stop",
        json!({ "project": project, "id": id }),
    )
    .await;
    (args, record)
}

#[tokio::test(flavor = "multi_thread")]
async fn saved_conversation_resumes() {
    let (args, _) = open_with_log(true).await;
    assert!(args.contains("--resume\nc1\n"), "{args}");
}
