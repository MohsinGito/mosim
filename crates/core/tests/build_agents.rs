//! Agents in Build (doc 16, B5) on a throwaway daemon with a fake Claude Code: a broken Gradle
//! config is fixed by the agent in one nudge (Mosim rebuilds after each `mosim done`), and an
//! unused permission is flagged from the index and removed by the Ready row's fix.
#![cfg(unix)]

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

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

async fn snapshot(daemon: &Arc<Daemon>, topic: &str) -> Value {
    daemon.snapshot(topic).await.unwrap()
}

/// What a fake Gradle prints for the game's `android/app/build.gradle`.
const GRADLE: &str = r#"#!/bin/sh
f=android/app/build.gradle
echo "> Task :app:preBuild"
if grep -q 'com.android.aplication' "$f"; then
  printf 'FAILURE: Build failed with an exception.\n\n* What went wrong:\nA problem occurred evaluating project %s.\n> Plugin with id %s not found.\n' "':app'" "'com.android.aplication'"
  exit 1
fi
if grep -q '^ *compile ' "$f"; then
  printf 'FAILURE: Build failed with an exception.\n\n* What went wrong:\nA problem occurred evaluating project %s.\n> Could not find method compile() for arguments [com.example:haptics:1.0]\n' "':app'"
  exit 1
fi
mkdir -p dist && echo '<html></html>' > dist/index.html && echo 'BUILD SUCCESSFUL'
"#;

const BROKEN: &str = "apply plugin: \"com.android.aplication\"\n\ndependencies {\n    compile 'com.example:haptics:1.0'\n}\n";

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn fix_build_in_one_nudge_and_flag_unused_permissions() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(root.join("android/app")).unwrap();
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("gradle.sh"), GRADLE).unwrap();
    std::fs::write(root.join("android/app/build.gradle"), BROKEN).unwrap();
    std::fs::write(
        root.join("src/feel.js"),
        "// Haptics for hits.\nexport function hit() {\n  navigator.vibrate(20);\n}\n",
    )
    .unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-build.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Wren Hollow" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    // A target whose build runs the (fake) Gradle; it fails on the broken config.
    let mut target = call(
        &daemon,
        "build.target.create",
        json!({ "project": project, "platform": "web" }),
    )
    .await
    .unwrap();
    target["settings"]["buildCmd"] = json!("sh gradle.sh");
    target["signing"] = json!({ "release": "secret:upload-key" });
    call(
        &daemon,
        "build.target.save",
        json!({ "project": project, "target": target }),
    )
    .await
    .unwrap();
    let failed = call(
        &daemon,
        "build.run",
        json!({ "project": project, "target": "web", "wait": true }),
    )
    .await
    .unwrap();
    assert_eq!(failed["status"], "failed", "{failed}");
    assert!(
        failed["error"]
            .as_str()
            .unwrap()
            .contains("com.android.aplication"),
        "{failed}"
    );

    // Fix with agent: the brief has the first error and the step.
    let session = call(
        &daemon,
        "build.agent",
        json!({ "project": project, "target": "web", "job": "fix" }),
    )
    .await
    .unwrap();
    assert_eq!(session["section"], "build");
    assert_eq!(session["item"], "build:fix:web:release");
    let id = session["id"].as_str().unwrap().to_owned();
    // A second job on the same target waits for this one.
    assert!(
        call(
            &daemon,
            "build.agent",
            json!({ "project": project, "target": "web", "job": "setup" }),
        )
        .await
        .is_err()
    );

    let deadline = Instant::now() + Duration::from_secs(120);
    let record = loop {
        let list = snapshot(&daemon, &format!("project/{project}/sessions")).await;
        let record = list
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id.as_str())
            .cloned()
            .unwrap();
        if matches!(
            record["status"].as_str(),
            Some("done" | "waiting" | "failed" | "stopped")
        ) {
            break record;
        }
        assert!(Instant::now() < deadline, "session never settled: {record}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    assert_eq!(record["status"], "done", "{record}");
    let brief = std::fs::read_to_string(root.join(".fix-brief.txt")).unwrap();
    assert!(brief.contains("Plugin with id"), "{brief}");
    assert!(brief.contains("failed in step"), "{brief}");
    assert!(
        std::fs::read_to_string(root.join("android/app/build.gradle"))
            .unwrap()
            .contains("implementation 'com.example:haptics:1.0'")
    );
    // Mosim rebuilt twice (one still failing, one ok), as the agent.
    let state = snapshot(&daemon, &format!("project/{project}/build")).await;
    let builds = state["targets"][0]["builds"].as_array().unwrap().clone();
    assert_eq!(builds[0]["status"], "ok", "{builds:#?}");
    assert_eq!(builds[0]["by"], "agent");
    assert_eq!(builds[1]["status"], "failed");
    assert_eq!(builds[1]["by"], "agent");
    // Signing is the user's and untouched.
    assert_eq!(
        state["targets"][0]["target"]["signing"]["release"],
        "secret:upload-key"
    );

    // Capabilities: the index sees navigator.vibrate; the Android target declares CAMERA.
    let mut android = call(
        &daemon,
        "build.target.create",
        json!({ "project": project, "platform": "android" }),
    )
    .await
    .unwrap();
    android["settings"]["permissions"] = json!(["INTERNET", "CAMERA"]);
    call(
        &daemon,
        "build.target.save",
        json!({ "project": project, "target": android }),
    )
    .await
    .unwrap();
    let rows = doctor(&root, "android");
    let caps = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "capabilities")
        .cloned()
        .unwrap();
    assert_eq!(caps["status"], "warn", "{caps}");
    let detail = caps["detail"].as_str().unwrap();
    assert!(detail.contains("declared, never used: CAMERA"), "{detail}");
    assert!(detail.contains("VIBRATE (src/feel.js:3)"), "{detail}");
    assert_eq!(caps["fix"]["action"], "apply");

    let applied = call(
        &daemon,
        "build.apply",
        json!({ "project": project, "target": "android", "fix": "capabilities" }),
    )
    .await
    .unwrap();
    assert_eq!(applied["changes"].as_array().unwrap().len(), 2, "{applied}");
    let rows = doctor(&root, "android");
    let caps = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "capabilities")
        .cloned()
        .unwrap();
    assert_eq!(caps["status"], "ok", "{caps}");
}
