//! Build RPCs on a throwaway daemon (doc 16, B1): create a target, run a build that starts and
//! returns, cancel a slow one, read the topic and the log.
#![cfg(unix)]

use std::sync::Arc;

use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use serde_json::{Value, json};

/// The Ready rows `mosim build doctor` prints, read the way the CLI reads them.
fn doctor(root: &std::path::Path, target: &str) -> Value {
    let project = mosim_project::Project::open(root).unwrap();
    let target = mosim_build::target::load(&project, target).unwrap();
    let mut index = mosim_index::Index::open(&project).unwrap();
    index.refresh().unwrap();
    let facts = mosim_build::CodeFacts {
        capabilities: index.capabilities().unwrap_or_default(),
    };
    serde_json::to_value(mosim_build::doctor::doctor(&project, &target, &facts)).unwrap()
}

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
}

async fn build_state(daemon: &Arc<Daemon>, project: &str) -> Value {
    daemon
        .snapshot(&format!("project/{project}/build"))
        .await
        .unwrap()
}

/// A daemon with one new project; returns its id.
async fn setup() -> (tempfile::TempDir, Arc<Daemon>, String) {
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
    (dir, daemon, project)
}

#[tokio::test(flavor = "multi_thread")]
async fn targets_builds_and_logs() {
    let (dir, daemon, project) = setup().await;
    let empty = build_state(&daemon, &project).await;
    assert_eq!(empty["targets"].as_array().unwrap().len(), 0);
    assert_eq!(empty["platforms"][0]["id"], "web");
    assert_eq!(empty["platforms"][0]["available"], true);
    assert_eq!(empty["platforms"][1]["id"], "android");
    assert_eq!(empty["platforms"][1]["available"], true);
    // Every platform is available since B4: iOS and the three desktops follow.
    let ids: Vec<&str> = empty["platforms"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["web", "android", "ios", "macos", "windows", "linux"]);

    let mut target = call(
        &daemon,
        "build.target.create",
        json!({ "project": project, "platform": "web" }),
    )
    .await
    .unwrap();
    assert_eq!(target["id"], "web");
    // No package.json: the Ready card says the build command is missing.
    let rows = doctor(&dir.path().join("game"), "web");
    let row = |id: &str| {
        rows.as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .cloned()
    };
    assert_eq!(row("build-command").unwrap()["status"], "error");

    target["settings"]["buildCmd"] =
        json!("mkdir -p dist && echo '<html></html>' > dist/index.html && echo built");
    target["budget"] = json!({ "downloadMB": 5 });
    call(
        &daemon,
        "build.target.save",
        json!({ "project": project, "target": target }),
    )
    .await
    .unwrap();

    let done = call(
        &daemon,
        "build.run",
        json!({ "project": project, "target": "web", "wait": true }),
    )
    .await
    .unwrap();
    assert_eq!(done["status"], "ok", "{done}");
    assert_eq!(done["build"], 1);
    let log = call(
        &daemon,
        "build.log",
        json!({ "project": project, "target": "web" }),
    )
    .await
    .unwrap();
    assert!(
        log["lines"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l == "built")
    );
    let state = build_state(&daemon, &project).await;
    assert_eq!(state["targets"][0]["readyOk"], true);
    assert_eq!(state["targets"][0]["builds"][0]["status"], "ok");
}
