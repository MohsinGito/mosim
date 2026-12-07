//! Intake teardown (docs 15, 24) end to end on a throwaway daemon with a fake agent CLI: a web
//! game build is unpacked and decoded into tables and digests for free, and Design's docs session
//! writes a mapping from which Mosim generates the data file when it is done.
#![cfg(unix)]

use std::io::Write as _;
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
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "timed out waiting for {what}: {s:#}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn zip_dir(dir: &Path, out: &Path) {
    let f = std::fs::File::create(out).unwrap();
    let mut z = zip::ZipWriter::new(f);
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                let rel = p
                    .strip_prefix(dir)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                z.start_file(rel, zip::write::SimpleFileOptions::default())
                    .unwrap();
                z.write_all(&std::fs::read(&p).unwrap()).unwrap();
            }
        }
    }
    z.finish().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn web_build_to_generated_economy() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let fake = manifest.join("tests/fixtures/fake-claude-teardown.sh");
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

    // Bring: a zipped web build (an "app"), noted where it is. Decoding it (the agent's
    // `mosim ref decode`; here the same call from Tools) unpacks and reads it for free.
    let zip = dir.path().join("frost-web.zip");
    zip_dir(&manifest.join("../intake/tests/fixtures/web"), &zip);
    let added = call(
        &daemon,
        "intake.add",
        json!({ "project": project, "paths": [zip.display().to_string()] }),
    )
    .await
    .unwrap();
    let id = added[0]["id"].as_str().unwrap().to_owned();
    call(
        &daemon,
        "intake.scan",
        json!({ "project": project, "sources": [id] }),
    )
    .await
    .unwrap();
    let s = wait_for(&daemon, &project, "decode", |s| {
        s["sources"]
            .as_array()
            .is_some_and(|a| a.len() == 1 && a[0]["engine"].is_string())
    })
    .await;
    let src = &s["sources"][0];
    let id = src["id"].as_str().unwrap().to_owned();
    assert!(
        src["engine"].as_str().unwrap().contains("Phaser"),
        "{src:#}"
    );
    assert!(
        src["findings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["group"] == "Economy data")
    );
    // A table sample for the Scan card.
    let t = call(
        &daemon,
        "intake.table",
        json!({ "project": project, "source": id, "table": "currencies" }),
    )
    .await
    .unwrap();
    assert_eq!(t["rows"].as_array().unwrap().len(), 3);

    // Design's docs session maps the tables to our economy (the board said copy); Mosim
    // generates the data from them, cell for cell.
    call(
        &daemon,
        "session.start",
        json!({
            "project": project,
            "request": { "section": "design", "job": "docs", "task": "Write the docs." },
            "item": "design:docs",
        }),
    )
    .await
    .unwrap();
    let started = Instant::now();
    let docs = loop {
        let d = call(&daemon, "design.state", json!({ "project": project }))
            .await
            .unwrap();
        let status = d["docsJob"]["status"].clone();
        if status == "done" || status == "failed" {
            break d;
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "docs never settled: {d:#}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_eq!(docs["docsJob"]["status"], "done", "{:#}", docs["docsJob"]);
    let data: Value = serde_json::from_str(
        &std::fs::read_to_string(root.join(".mosim/content/economy/currencies.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(data["source"], id.as_str());
    assert_eq!(data["currencies"][2]["cap"], 120);
    daemon.shutdown();
}
