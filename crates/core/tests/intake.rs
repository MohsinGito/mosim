//! Intake (doc 15) end to end on a throwaway daemon with a fake agent CLI: an idea, a study
//! folder and a doc are noted as they are (nothing copied), the study session starts from them,
//! and every later job (more brought, something asked) starts a fresh session.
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

/// The intake state, without scanning anything.
async fn state(daemon: &Arc<Daemon>, project: &str) -> Value {
    call(
        daemon,
        "intake.scan",
        json!({ "project": project, "sources": [] }),
    )
    .await
    .unwrap()
}

async fn wait_for(
    daemon: &Arc<Daemon>,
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
        if started.elapsed() > Duration::from_secs(30) {
            let mut logs = String::new();
            if let (Some(id), Some(root)) = (s["study"]["session"].as_str(), ROOT.get()) {
                let p = root.join(format!(".mosim/local/sessions/{id}/events.jsonl"));
                logs.push_str(&std::fs::read_to_string(p).unwrap_or_default());
            }
            panic!("timed out waiting for {what}: {s:#}\n{logs}");
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

static ROOT: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

fn area<'a>(s: &'a Value, id: &str) -> &'a Value {
    s["areas"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == id)
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn each_study_job_is_a_fresh_session() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    ROOT.set(root.clone()).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);

    let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-claude-intake.sh");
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

    // Bring: the user's words, a finished study (its own `.mosim/`) and a plan doc.
    let study = dir.path().join("candle-study/.mosim");
    for (file, body) in [
        (
            "game/brief.md",
            "# Brief\n\nA cosy idle where a candle melts the frost.\n",
        ),
        (
            "game/features/wren.md",
            "# Wren\n\nTap to grow the flame.\n",
        ),
        ("game/economy/curves/wax.csv", "level,wax\n1,10\n2,25\n"),
        (
            "reference/frostbite/README.md",
            "# Frostbite\n\nThe game we remake.\n",
        ),
        (
            "reference/frostbite/guides/economy.md",
            "# Economy\n\nGold drops from every battle.\n",
        ),
    ] {
        let path = study.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    }
    let pitch = dir.path().join("pitch.md");
    std::fs::write(&pitch, "# Frost\nOur twist: the candle is a cat.\n").unwrap();
    let added = call(
        &daemon,
        "intake.add",
        json!({
            "project": project,
            "text": "Remake it as Frost; everything is in the study.",
            "paths": [dir.path().join("candle-study").display().to_string(), pitch.display().to_string()],
        }),
    )
    .await
    .unwrap();
    assert_eq!(added.as_array().unwrap().len(), 3);
    // Only noted: nothing is copied, sorted or read before the agent.
    let s = state(&daemon, &project).await;
    let study_src = s["sources"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["kind"] == "folder")
        .unwrap();
    assert_eq!(
        study_src["path"],
        dir.path().join("candle-study").display().to_string()
    );
    assert!(!root.join("docs/brief.md").exists());
    assert!(!root.join(".mosim/reference/frostbite").exists());
    assert!(!s["settled"].as_bool().unwrap());
    assert!(s["study"].is_null());

    // Jobs that make game content get the one guide to what Mosim shows; intake agents don't
    // make content, so they don't get it.
    let brief = |section: &str, job: &str| {
        brief_for(
            &root,
            json!({ "section": section, "job": job, "task": "x" }),
        )
    };
    let intake_brief = brief("intake", "study");
    let system = intake_brief["system"].as_str().unwrap();
    assert!(system.contains("mosim done"), "{system}");
    assert!(!system.contains("What Mosim shows"), "{system}");
    let ui_brief = brief("ui", "edit");
    let system = ui_brief["system"].as_str().unwrap();
    assert!(
        system.contains("What Mosim shows")
            && !system.contains("## The kit")
            && !system.contains("Where things go"),
        "{system}"
    );

    // Study: one session, told the user's words and where everything is.
    call(&daemon, "intake.study", json!({ "project": project }))
        .await
        .unwrap();
    let s = wait_for(&daemon, &project, "the study", |s| {
        s["study"]["status"] == "done" || s["study"]["status"] == "failed"
    })
    .await;
    assert_eq!(s["study"]["status"], "done", "{:#}", s["study"]);
    let session = s["study"]["session"].as_str().unwrap().to_owned();
    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap();
    assert!(log.contains("> Remake it as Frost"), "{log}");
    assert!(
        log.contains(&format!(
            "at `{}`",
            dir.path().join("candle-study").display()
        )),
        "{log}"
    );
    assert!(log.contains("mosim-intake"), "{log}");
    // What it wrote counts: the economy's overview docs are in.
    assert_eq!(area(&s, "economy")["covered"], true);
    assert_eq!(area(&s, "loop")["covered"], false);
    // The fake reports no cost of its own and Mosim prices no tokens: nothing is guessed.
    assert_eq!(s["total"].as_f64(), Some(0.0));

    // Every job is a fresh session: what was just brought is studied in a new one.
    let notes = dir.path().join("notes.md");
    std::fs::write(&notes, "# Notes\nNo energy.\n").unwrap();
    let added = call(
        &daemon,
        "intake.add",
        json!({ "project": project, "paths": [notes.display().to_string()] }),
    )
    .await
    .unwrap();
    let ids: Vec<String> = added
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap().to_owned())
        .collect();
    call(
        &daemon,
        "intake.study",
        json!({ "project": project, "sources": ids }),
    )
    .await
    .unwrap();
    let s = wait_for(&daemon, &project, "the second study", |s| {
        s["study"]["session"] != session.as_str()
            && (s["study"]["status"] == "done" || s["study"]["status"] == "failed")
    })
    .await;
    let second = s["study"]["session"].as_str().unwrap().to_owned();
    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap();
    assert!(log.contains("Study what the user just brought"), "{log}");
    assert!(log.contains("notes-md"), "{log}");

    // So does a job the user asks for.
    call(
        &daemon,
        "intake.study",
        json!({ "project": project, "message": "Make the hero a cat." }),
    )
    .await
    .unwrap();
    wait_for(&daemon, &project, "the third study", |s| {
        s["study"]["session"] != session.as_str()
            && s["study"]["session"] != second.as_str()
            && (s["study"]["status"] == "done" || s["study"]["status"] == "failed")
    })
    .await;
    let log = std::fs::read_to_string(root.join(".fake-log")).unwrap();
    assert!(log.contains("Make the hero a cat."), "{log}");
    let sessions = std::fs::read_dir(root.join(".mosim/local/sessions"))
        .unwrap()
        .count();
    assert_eq!(sessions, 3, "one session per job");
    daemon.shutdown();
}
