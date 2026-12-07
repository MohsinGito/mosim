//! Art through the art agent (doc 08, doc 20), set to Codex, on a throwaway daemon with a fake
//! Codex (never a paid CLI):
//! a request with a reference image is sent the way `mosim art start` sends it, Codex is the only
//! harness that runs (the `generate` job), the reference reaches it as an attached image, and the
//! results come back as the request's current version, ready to use. A change asked in the Art
//! tab's dock (`art.change`) then goes straight to Codex with the open image attached.
#![cfg(unix)]

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use serde_json::{Value, json};

/// The brief a job starts with, compiled the way a session start compiles it.
fn brief_for(root: &std::path::Path, request: Value) -> Value {
    let project = mosim_project::Project::open(root).unwrap();
    let mut index = mosim_index::Index::open(&project).unwrap();
    index.refresh().unwrap();
    let registry = mosim_engine::sections::Registry::load(&project);
    let settings = mosim_engine::settings::Settings::default();
    let cx = mosim_engine::brief::BriefContext {
        project: &project,
        index: &index,
        registry: &registry,
        settings: &settings,
    };
    let request: mosim_engine::brief::BriefRequest = serde_json::from_value(request).unwrap();
    serde_json::to_value(mosim_engine::brief::compile(&cx, &request).unwrap()).unwrap()
}

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn the_coding_agent_sends_a_request_and_the_art_agent_draws_it() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-codex-art.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "codex": fake.display().to_string() });
    settings["agents"] = json!({ "coding": "claude-code", "art": "codex" });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Gem Shop", "engine": "phaser" }),
    )
    .await
    .unwrap();
    let project_id = summary["id"].as_str().unwrap().to_owned();

    // Every job a user can pick runs on the coding agent; the art agent only draws and changes art
    // (and runs the picture editor's AI tools).
    let sections = daemon
        .snapshot(&format!("project/{project_id}/sections"))
        .await
        .unwrap();
    for s in sections.as_array().unwrap() {
        let m = s;
        for (job, spec) in m["jobs"].as_object().into_iter().flatten() {
            let art = m["id"] == "art" && ["generate", "change", "picture"].contains(&job.as_str());
            let agent = if art { "art" } else { "coding" };
            assert_eq!(spec["agent"], agent, "{}.{job}", m["id"]);
            assert!(spec.get("model").is_none() && spec.get("effort").is_none());
        }
    }
    assert!(sections[0]["jobs"].is_object(), "{}", sections[0]);

    // Codex gets a drawing brief: how to finish and its task, not the rules for
    // making game content, the UI card or a target to create.
    for job in ["generate", "change"] {
        let brief = brief_for(
            &root,
            json!({ "section": "art", "job": job,
                    "targets": ["character:hero"], "task": "Draw art request `x` v1." }),
        );
        let all = format!("{}\n{}", brief["system"], brief["message"]);
        assert!(
            all.contains("mosim done") && all.contains("Draw art request"),
            "{all}"
        );
        for left_out in [
            "## The kit",
            "Where things go",
            "## Authoring",
            "# Target",
            "create it",
        ] {
            assert!(
                !all.contains(left_out),
                "{job} brief has {left_out:?}: {all}"
            );
        }
        // Drawing a request follows what the request says: no Direction, section or protocol.
        if job == "generate" {
            for left_out in ["# Direction", "# Section", "## Protocol"] {
                assert!(
                    !all.contains(left_out),
                    "generate brief has {left_out:?}: {all}"
                );
            }
        }
    }

    // The request, with a style reference beside it (`mosim art new --ref`).
    let project = mosim_project::Project::open(&root).unwrap();
    mosim_engine::art::create(
        &project,
        &mosim_engine::art::NewArtRequest {
            id: "icons/gem".into(),
            title: "Gem icon".into(),
            prompt: "A faceted blue gem.\n\nFiles:\n- gem.png: square, transparent.".into(),
            size: Some((256, 256)),
            ..Default::default()
        },
    )
    .unwrap();
    let req = mosim_engine::art::add_references(
        &project,
        "icons/gem",
        vec![("style.png".into(), b"\x89PNG\r\n\x1a\n".to_vec())],
    )
    .unwrap();
    let (task, attachments) = mosim_engine::art::draw_task(&req);
    let session = call(
        &daemon,
        "session.start",
        json!({
            "project": project_id,
            "title": "Art · Gem icon",
            "item": "icons/gem",
            "spawnedBy": "claude-1",
            "request": { "section": "art", "job": "generate", "targets": [], "task": task,
                         "attachments": attachments, "checklist": [] }
        }),
    )
    .await
    .unwrap();
    assert_eq!(session["harness"], "codex", "{session}");
    let id = session["id"].as_str().unwrap().to_owned();
    let deadline = Instant::now() + Duration::from_secs(60);
    let record = loop {
        let list = daemon
            .snapshot(&format!("project/{project_id}/sessions"))
            .await
            .unwrap();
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
    // Codex reports no cost: the session's cost is not measured, never guessed.
    assert_eq!(record["costKnown"], false, "{record}");
    assert_eq!(record["cost"], 0.0, "{record}");
    // It ran in a terminal of its own, listed under the session that asked for it, and its
    // screen is kept beside the session once the CLI ends.
    assert_eq!(record["spawnedBy"], "claude-1", "{record}");
    let term = daemon.ptys.list();
    let term = term.iter().find(|t| t.id == format!("s-{id}")).unwrap();
    assert_eq!(term.session.as_deref(), Some(id.as_str()));
    let saved = call(
        &daemon,
        "session.log",
        json!({ "project": project_id, "id": id }),
    )
    .await
    .unwrap();
    assert!(saved.is_string(), "{saved}");

    // The reference went to Codex as an image, not only as a name in the prompt.
    let args = std::fs::read_to_string(root.join(".codex-args.txt")).unwrap();
    assert!(
        args.lines().any(|l| l.starts_with("--image=/")
            && l.ends_with("/game/.mosim/art/icons/gem/reference/style.png")),
        "{args}"
    );

    // Done, with the drawing as the current version; using it copies it into the game.
    let req = mosim_engine::art::get(&project, "icons/gem").unwrap();
    assert_eq!(req.status, "done");
    let used =
        mosim_engine::art::use_results(&project, "icons/gem", "assets/images/icons", &[]).unwrap();
    assert_eq!(used[0].to, "assets/images/icons/gem.png");
    assert!(root.join("assets/images/icons/gem.png").is_file());

    // A change asked in the Art tab's dock goes straight to Codex: the open image attached, the
    // result as the next version.
    let changed = call(
        &daemon,
        "art.change",
        json!({ "project": project_id, "id": "icons/gem", "change": "make it red",
                "image": ".mosim/art/icons/gem/results/v1/gem.png" }),
    )
    .await
    .unwrap();
    assert_eq!(
        (&changed["harness"], &changed["job"], &changed["item"]),
        (&json!("codex"), &json!("change"), &json!("icons/gem")),
        "{changed}"
    );
    let cid = changed["id"].as_str().unwrap().to_owned();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let req = mosim_engine::art::get(&project, "icons/gem").unwrap();
        if req.status == "done" {
            assert_eq!(req.version, 2);
            assert!(
                root.join(".mosim/art/icons/gem/results/v2/gem.png")
                    .is_file()
            );
            break;
        }
        assert!(
            Instant::now() < deadline,
            "change never landed: {}",
            req.status
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let args = std::fs::read_to_string(root.join(".codex-args.txt")).unwrap();
    assert!(
        args.lines()
            .any(|l| l.starts_with("--image=/") && l.ends_with("/icons/gem/results/v1/gem.png")),
        "{args}"
    );
    assert!(args.contains("make it red"), "{args}");
    assert_ne!(cid, id);
}
