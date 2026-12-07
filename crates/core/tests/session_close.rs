//! An agent CLI is closed once its session is done, or after it waited idle for the user; a reply
//! then resumes the same conversation. Runs a fake agent CLI.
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

/// Waits (20 s at most) until `ok` holds.
async fn until(what: &str, ok: impl Fn() -> bool) {
    let started = Instant::now();
    while !ok() {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "timed out waiting for {what}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn pid(root: &Path) -> Option<String> {
    std::fs::read_to_string(root.join(".fake-pid"))
        .ok()
        .map(|p| p.trim().to_owned())
        .filter(|p| !p.is_empty())
}

fn alive(pid: &str) -> bool {
    std::process::Command::new("kill")
        .args(["-0", pid])
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn starts(root: &Path) -> usize {
    std::fs::read_to_string(root.join(".fake-starts"))
        .map_or(0, |t| t.matches("=== end of start").count())
}

async fn status(daemon: &Arc<Daemon>, project: &str, id: &str) -> String {
    let view = call(
        daemon,
        "session.view",
        json!({ "project": project, "id": id }),
    )
    .await
    .unwrap();
    view["record"]["status"].as_str().unwrap().to_owned()
}

async fn wait_status(daemon: &Arc<Daemon>, project: &str, id: &str, want: &str) {
    let started = Instant::now();
    while status(daemon, project, id).await != want {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "never became {want}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn done_and_idle_sessions_close_their_cli_and_a_reply_resumes() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    daemon.set_agent_idle_close(Duration::from_secs(1));
    let fake =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-lifecycle.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Close" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    // A session that says `mosim done` ends done, and its CLI closes.
    let record = call(
        &daemon,
        "session.start",
        json!({
            "project": project,
            "request": { "section": "ui", "job": "tweak", "targets": [], "task": "bigger title",
                         "attachments": [], "checklist": [] },
        }),
    )
    .await
    .unwrap();
    let id = record["id"].as_str().unwrap().to_owned();
    wait_status(&daemon, &project, &id, "done").await;
    until("the first CLI to start", || pid(&root).is_some()).await;
    let first = pid(&root).unwrap();
    until("the done session's CLI to close", || !alive(&first)).await;
    assert_eq!(starts(&root), 1);

    // A reply resumes the same conversation in a new CLI.
    std::fs::write(root.join(".waiting"), "").unwrap();
    call(
        &daemon,
        "session.reply",
        json!({ "project": project, "id": id, "text": "make it red" }),
    )
    .await
    .unwrap();
    until("the CLI to start again", || starts(&root) == 2).await;
    let args = std::fs::read_to_string(root.join(".fake-starts")).unwrap();
    let second_start = args.split("=== end of start\n").nth(1).unwrap();
    assert!(second_start.contains("--resume\nfake-life\n"), "{args}");
    assert!(second_start.contains("make it red"), "{args}");

    // It asked a question: it waits, its CLI open, and closes after sitting idle.
    wait_status(&daemon, &project, &id, "waiting").await;
    let second = pid(&root).unwrap();
    assert_ne!(first, second);
    until("the idle CLI to close", || !alive(&second)).await;
    assert_eq!(status(&daemon, &project, &id).await, "waiting");

    // Answering resumes it again, and the turn ends done.
    std::fs::remove_file(root.join(".waiting")).unwrap();
    call(
        &daemon,
        "session.reply",
        json!({ "project": project, "id": id, "text": "red, then" }),
    )
    .await
    .unwrap();
    until("the third start", || starts(&root) == 3).await;
    wait_status(&daemon, &project, &id, "done").await;
    let third = pid(&root).unwrap();
    until("the finished CLI to close", || !alive(&third)).await;
}
