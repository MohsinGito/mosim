//! Publish through the daemon (doc 16, B6): a pipeline previews, applies only from a passed
//! preview, pauses at its confirm step until the user answers, and shows on the topic. Applying
//! over `POST /rpc` (the CLI, so agents) is refused.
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

/// Waits until the topic's run is in `status`.
async fn until(daemon: &Arc<Daemon>, project: &str, run: &str, status: &str) -> Value {
    let started = Instant::now();
    loop {
        let state = daemon
            .snapshot(&format!("project/{project}/publish"))
            .await
            .unwrap();
        let found = state["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == run)
            .cloned();
        if let Some(r) = found.filter(|r| r["status"] == status) {
            return r;
        }
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "run {run} never got to {status}: {state:#}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn preview_apply_and_confirm() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let game = dir.path().join("game");
    std::fs::create_dir_all(&game).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": game.display().to_string(), "name": "Wren Hollow" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();
    let mut target = call(
        &daemon,
        "build.target.create",
        json!({ "project": project, "platform": "web" }),
    )
    .await
    .unwrap();
    target["settings"]["buildCmd"] =
        json!("mkdir -p dist && echo '<html></html>' > dist/index.html");
    call(
        &daemon,
        "build.target.save",
        json!({ "project": project, "target": target }),
    )
    .await
    .unwrap();

    // No pipeline yet: the Ready card offers the agent; the starter is one click.
    let state = daemon
        .snapshot(&format!("project/{project}/build"))
        .await
        .unwrap();
    let row = state["targets"][0]["ready"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "publish")
        .cloned()
        .unwrap();
    assert_eq!(row["fix"]["action"], "agent");
    assert_eq!(row["fix"]["arg"], "pipeline");

    let pipeline = json!({
        "target": "web",
        "ask": [{ "id": "bump", "type": "select", "options": ["patch", "minor"], "default": "minor" }],
        "steps": [
            { "use": "checks", "level": "dev" },
            { "use": "version.bump", "to": "{bump}", "confirm": true },
            { "use": "build" }
        ],
        "show": ["version"]
    });
    mosim_build::publish::save(
        &mosim_project::Project::open(&game).unwrap(),
        &serde_json::from_value(pipeline).unwrap(),
    )
    .unwrap();
    let plan = call(
        &daemon,
        "publish.plan",
        json!({ "project": project, "target": "web" }),
    )
    .await
    .unwrap();
    assert_eq!(plan["lines"][1]["text"], "Version 0.1.0 → 0.2.0");
    assert_eq!(plan["lines"][2]["text"], "Build release 0.2.0 (1)");

    // Apply without a preview is refused; the preview passes and changes nothing.
    assert!(
        call(
            &daemon,
            "publish.apply",
            json!({ "project": project, "target": "web", "preview": "nope" }),
        )
        .await
        .is_err()
    );
    let preview = call(
        &daemon,
        "publish.preview",
        json!({ "project": project, "target": "web" }),
    )
    .await
    .unwrap();
    let preview_id = preview["id"].as_str().unwrap().to_owned();
    let done = until(&daemon, &project, &preview_id, "done").await;
    assert_eq!(done["preview"], true);
    let t: Value = serde_json::from_str(
        &std::fs::read_to_string(game.join(".mosim/build/targets/web.target.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        t["identity"]["version"], "0.1.0",
        "a preview changes nothing"
    );

    // Apply: it stops at the confirm step until the user answers.
    let run = call(
        &daemon,
        "publish.apply",
        json!({ "project": project, "target": "web", "preview": preview_id }),
    )
    .await
    .unwrap();
    let run_id = run["id"].as_str().unwrap().to_owned();
    let waiting = until(&daemon, &project, &run_id, "confirm").await;
    assert_eq!(waiting["at"], 1);
    call(
        &daemon,
        "publish.confirm",
        json!({ "project": project, "yes": true }),
    )
    .await
    .unwrap();
    let finished = until(&daemon, &project, &run_id, "done").await;
    assert_eq!(finished["steps"][2]["status"], "ok", "{finished:#}");
    let t: Value = serde_json::from_str(
        &std::fs::read_to_string(game.join(".mosim/build/targets/web.target.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(t["identity"]["version"], "0.2.0");
    assert_eq!(t["identity"]["build"], 1);

    // Agents reach the daemon through POST /rpc: publishing and accounts are refused there.
    let app = mosim_core::server::router(
        Arc::clone(&daemon),
        &mosim_core::server::ServerOptions::default(),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    for method in ["publish.apply", "publish.account.set", "publish.retry"] {
        let out = tokio::process::Command::new("curl")
            .args([
                "-sS",
                "-X",
                "POST",
                "-H",
                "Content-Type: application/json",
                "--data",
                &json!({ "method": method, "params": {} }).to_string(),
                &format!("http://{addr}/rpc"),
            ])
            .output()
            .await
            .unwrap();
        let reply: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert!(
            reply["err"]["message"]
                .as_str()
                .unwrap()
                .contains("only Mosim's window"),
            "{method}: {reply}"
        );
    }
}
