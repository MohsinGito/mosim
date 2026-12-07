//! Session cost is only what was measured: Mosim prices no tokens. Tokens still count as the
//! transcript streams (subagents included) and repeated lines never double count; a paid call
//! adds once; the CLI's own cost is added when it reports it, and until then the model's cost is
//! not measured. Runs a fake agent CLI.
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

async fn record_when(
    daemon: &Arc<Daemon>,
    project: &str,
    id: &str,
    what: &str,
    ok: impl Fn(&Value) -> bool,
) -> Value {
    let started = Instant::now();
    loop {
        let view = call(
            daemon,
            "session.view",
            json!({ "project": project, "id": id }),
        )
        .await
        .unwrap();
        if ok(&view["record"]) {
            return view;
        }
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "timed out waiting for {what}: {:#}",
            view["record"]
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[tokio::test(flavor = "multi_thread")]
async fn cost_is_live_and_counted_once() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-cost.sh");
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

    // Tokens count (the last of a message's repeated lines, plus the subagent's), but nothing
    // is priced: only the sound's $0.01, once.
    let expected = 0.01;
    let view = record_when(&daemon, &project, &id, "the tokens", |r| {
        r["tokens"]["output"] == 1500 && close(r["cost"].as_f64().unwrap_or(0.0), expected)
    })
    .await;
    let r = &view["record"];
    assert_eq!(r["status"], "running", "{r:#}");
    assert_eq!(r["turns"], 0);
    assert_eq!(r["costKnown"], false);
    let spends: Vec<&Value> = view["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "spend")
        .collect();
    assert_eq!(spends.len(), 1, "{:#}", view["entries"]);
    assert_eq!(spends[0]["source"], "elevenlabs");
    // Saved too, so the cost report (status bar, Agents · Cost) shows it before the turn ends.
    let report = call(&daemon, "cost.report", json!({ "project": project }))
        .await
        .unwrap();
    assert!(
        close(report["today"].as_f64().unwrap(), expected),
        "{report:#}"
    );

    // The turn ends: nothing more is added.
    std::fs::write(root.join(".release"), "").unwrap();
    let view = record_when(&daemon, &project, &id, "the turn end", |r| r["turns"] == 1).await;
    let r = &view["record"];
    assert!(close(r["cost"].as_f64().unwrap(), expected), "{r:#}");
    assert_eq!(r["tokens"]["input"], 11_000);
    let turn = view["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "turn")
        .unwrap();
    assert!(close(turn["cost"].as_f64().unwrap(), 0.0), "{turn:#}");

    // Claude Code's own figure for its conversation is the model's cost; the paid call stays on
    // top.
    std::fs::write(root.join(".status"), "").unwrap();
    let view = record_when(&daemon, &project, &id, "the CLI's own cost", |r| {
        close(r["cost"].as_f64().unwrap_or(0.0), 0.05 + 0.01)
    })
    .await;
    assert_eq!(view["record"]["costKnown"], true);
    call(
        &daemon,
        "session.stop",
        json!({ "project": project, "id": id }),
    )
    .await
    .unwrap();
}
