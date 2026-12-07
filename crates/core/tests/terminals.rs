//! Terminals, tool detection and the harness list on a throwaway daemon.
#![cfg(unix)]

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

#[tokio::test(flavor = "multi_thread")]
async fn terminals_and_processes() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let pty = call(
        &daemon,
        "pty.open",
        json!({ "command": ["sh", "-c", "echo mosim-pty-ok; sleep 5"], "cols": 80, "rows": 20 }),
    )
    .await
    .unwrap();
    let id = pty["id"].as_str().unwrap().to_owned();
    let term = daemon.ptys.get(&id).unwrap();
    let started = Instant::now();
    while !String::from_utf8_lossy(&term.screen()).contains("mosim-pty-ok") {
        assert!(started.elapsed() < Duration::from_secs(10), "no pty output");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // Typing waits for the program's line editor (bracketed paste on), then pastes and submits.
    let typed = call(
        &daemon,
        "pty.open",
        json!({ "command": ["sh", "-c", "sleep 0.3; printf '\\033[?2004h> '; read line; echo \"got:$line\"; sleep 5"] }),
    )
    .await
    .unwrap();
    let typed_id = typed["id"].as_str().unwrap().to_owned();
    call(
        &daemon,
        "pty.type",
        json!({ "id": typed_id, "text": "hello", "submit": true }),
    )
    .await
    .unwrap();
    let typed_term = daemon.ptys.get(&typed_id).unwrap();
    let started = Instant::now();
    while !String::from_utf8_lossy(&typed_term.screen()).contains("got:") {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "typed line never submitted"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(String::from_utf8_lossy(&typed_term.screen()).contains("hello"));
    call(&daemon, "pty.close", json!({ "id": typed_id }))
        .await
        .unwrap();

    call(
        &daemon,
        "pty.resize",
        json!({ "id": id, "cols": 100, "rows": 30 }),
    )
    .await
    .unwrap();
    let closed = call(&daemon, "pty.close", json!({ "id": id }))
        .await
        .unwrap();
    assert_eq!(closed["ok"], true);
    assert_eq!(daemon.ptys.list().len(), 0);

    let tools = call(&daemon, "tools.detect", json!({})).await.unwrap();
    assert!(
        tools
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "node")
    );
    let harnesses = call(&daemon, "harness.list", json!({})).await.unwrap();
    let ids: Vec<&str> = harnesses
        .as_array()
        .unwrap()
        .iter()
        .map(|h| h["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["claude-code", "codex", "omp", "pi", "opencode"]);
    // Each says which roles it can fill; no models.
    assert_eq!(harnesses[0]["roles"], json!(["coding"]));
    assert_eq!(harnesses[1]["roles"], json!(["coding", "art"]));
    assert_eq!(harnesses[2]["roles"], json!(["coding"]));
    assert!(harnesses[0].get("models").is_none());
}
