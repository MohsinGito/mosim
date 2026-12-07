//! Publish end to end against recorded HTTP (doc 16, B6): "Publish… › internal" uploads to Play
//! from a pipeline an agent wrote; a `game.fn` step dry-runs and applies; a failed upload
//! retries from its own step without building again.
#![cfg(unix)]

use std::sync::Mutex;
use std::sync::atomic::AtomicBool;

use mosim_build::publish::http::{Http, Recorded};
use mosim_build::publish::run::{self, Hooks, RunStatus, StepStatus};
use mosim_build::publish::steps::Host;
use mosim_build::run::BuildRecord;
use mosim_build::secrets::{MapSecrets, Secrets};
use mosim_build::target::{self, PlatformId};
use mosim_build::{BuildStatus, Profile};
use mosim_project::Project;
use mosim_project::init::{InitOptions, init};
use serde_json::{Map, Value, json};

const PLAY: &str =
    "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.cosy.wrenhollow";
const UPLOAD: &str = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/com.cosy.wrenhollow";

/// A throwaway RSA key in PKCS#8 PEM, like a service account's (openssl makes it).
fn rsa_pem() -> Option<String> {
    let out = std::process::Command::new("openssl")
        .args([
            "genpkey",
            "-algorithm",
            "RSA",
            "-pkeyopt",
            "rsa_keygen_bits:2048",
        ])
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

struct TestHost {
    project: Project,
    http: Recorded,
    secrets: MapSecrets,
    builds: Mutex<u32>,
}

impl Host for TestHost {
    fn secrets(&self) -> &dyn Secrets {
        &self.secrets
    }
    fn http(&self) -> &dyn Http {
        &self.http
    }
    /// A release build: the next build number and an `.aab` where real builds put theirs.
    fn build(
        &self,
        id: &str,
        profile: Profile,
        line: &mut dyn FnMut(&str),
    ) -> mosim_build::Result<BuildRecord> {
        *self.builds.lock().unwrap() += 1;
        let mut t = target::load(&self.project, id)?;
        t.identity.build += 1;
        std::fs::write(
            target::target_path(&self.project, id),
            serde_json::to_string_pretty(&t).unwrap(),
        )
        .unwrap();
        let rel = format!(
            ".mosim/local/build/{id}/b{}/wren-hollow.aab",
            t.identity.build
        );
        let path = self.project.root().join(&rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"PK fake bundle").unwrap();
        line("built");
        Ok(BuildRecord {
            id: format!("b{}", t.identity.build),
            target: id.into(),
            platform: PlatformId::Android,
            profile,
            status: BuildStatus::Ok,
            by: "publish".into(),
            started: 0.0,
            finished: Some(1.0),
            version: t.identity.version.clone(),
            build: t.identity.build,
            commit: None,
            step: None,
            error: None,
            artifact: Some(rel),
            download: Some(14),
            install: Some(14),
            failed_checks: 0,
            device: None,
            report: None,
        })
    }
}

fn go(
    host: &TestHost,
    f: impl FnOnce(&TestHost, &mut Hooks<'_>) -> mosim_build::Result<run::PublishRun>,
) -> (run::PublishRun, Vec<String>) {
    let mut lines = Vec::new();
    let cancelled = AtomicBool::new(false);
    let run = {
        let mut on_line = |l: &str| lines.push(l.to_owned());
        let mut hooks = Hooks {
            on_update: &mut |_| {},
            on_line: &mut on_line,
            confirm: &mut |_| true,
            cancelled: &cancelled,
        };
        f(host, &mut hooks).unwrap()
    };
    (run, lines)
}

#[test]
#[allow(clippy::too_many_lines)]
fn publish_to_play_internal_with_a_game_function() {
    let Some(key) = rsa_pem() else {
        eprintln!("skipped: no openssl to make a test key");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let project = init(
        dir.path(),
        InitOptions {
            name: Some("Wren Hollow".into()),
            engine: None,
        },
    )
    .unwrap();
    let mut t = target::create(
        &project,
        PlatformId::Android,
        Some("android-play"),
        Some("google-play"),
    )
    .unwrap();
    t.identity.app_id = Some("com.cosy.wrenhollow".into());
    t.identity.version = "1.4.0".into();
    target::save(&project, t).unwrap();

    // The game's own step: sets the server's minimum version (a file here), dry-runs first.
    let functions = mosim_engine::run::adapter::runtime().is_some();
    if functions {
        std::fs::create_dir_all(project.meta_dir().join("adapters")).unwrap();
        std::fs::write(
            project.meta_dir().join("adapters/publish.ts"),
            r#"import { writeFileSync } from "node:fs";
export async function bumpMinVersion(args) {
  if (args.dryRun) return { message: `would set min version ${args.release.version} (${args.release.track})` };
  writeFileSync("server-min-version.txt", args.release.version);
  return { message: `min version is ${args.release.version}` };
}
"#,
        )
        .unwrap();
    }

    // The pipeline, as the pipeline job writes it.
    let mut steps = vec![
        json!({ "use": "build", "profile": "release" }),
        json!({ "use": "play.upload", "track": "{track}", "rollout": "{rollout}", "notes": "{notes}" }),
    ];
    if functions {
        steps.insert(
            1,
            json!({ "use": "game.fn", "fn": "publish.bumpMinVersion", "label": "Set server min version" }),
        );
    }
    let pipeline: mosim_build::publish::Pipeline = serde_json::from_value(json!({
        "target": "android-play",
        "ask": [
            { "id": "track", "type": "select", "options": ["internal", "closed", "production"], "default": "internal" },
            { "id": "rollout", "type": "percent", "default": 10, "when": "track == 'production'" },
            { "id": "notes", "type": "text", "default": "New candles" }
        ],
        "steps": steps,
        "show": ["track", "version", "what's new"]
    }))
    .unwrap();
    mosim_build::publish::save(&project, &pipeline).unwrap();
    let pipeline = mosim_build::publish::load(&project, "android-play")
        .unwrap()
        .unwrap();

    let http = Recorded::new();
    http.on(
        "POST",
        "https://oauth2.googleapis.com/token",
        200,
        &json!({ "access_token": "ya29.t" }),
    );
    http.on(
        "POST",
        &format!("{PLAY}/edits"),
        200,
        &json!({ "id": "e1" }),
    );
    http.on(
        "GET",
        &format!("{PLAY}/edits/e1/tracks/internal"),
        200,
        &json!({ "track": "internal" }),
    );
    http.on("DELETE", &format!("{PLAY}/edits/e1"), 204, &json!({}));
    http.on(
        "POST",
        &format!("{UPLOAD}/edits/e1/bundles"),
        200,
        &json!({ "versionCode": 1 }),
    );
    http.on(
        "PUT",
        &format!("{PLAY}/edits/e1/tracks/internal"),
        200,
        &json!({}),
    );
    // The first commit fails, the retry's passes.
    http.on(
        "POST",
        &format!("{PLAY}/edits/e1:commit"),
        500,
        &json!({ "error": { "message": "Backend error" } }),
    );
    let mut secrets = MapSecrets::default();
    secrets.0.insert(
        "account-google-play".into(),
        json!({ "serviceAccount": json!({
            "client_email": "publisher@wren.iam.gserviceaccount.com",
            "private_key": key,
            "token_uri": "https://oauth2.googleapis.com/token"
        }).to_string() })
        .to_string(),
    );
    let host = TestHost {
        project: project.clone(),
        http,
        secrets,
        builds: Mutex::new(0),
    };

    // Plan: rollout only applies to production, so it drops out for internal.
    let plan = run::plan(&project, &pipeline, &Map::new()).unwrap();
    assert!(plan.ready, "{:#?}", plan.problems);
    assert_eq!(plan.inputs["track"], "internal");
    assert!(plan.inputs.get("rollout").is_none());
    let upload = plan.lines.iter().find(|l| l.uses == "play.upload").unwrap();
    assert_eq!(upload.text, "Upload 1.4.0 (1) to Play · internal");
    assert!(
        plan.show
            .iter()
            .any(|s| s.label == "What's new" && s.value == "New candles")
    );

    // Preview: every step dry-runs; Play's edit is opened, read and deleted, never committed.
    let given: Map<String, Value> = json!({ "track": "internal" }).as_object().unwrap().clone();
    let (preview, lines) = go(&host, |h, hooks| {
        run::start(&project, &pipeline, &given, true, "test", h, hooks)
    });
    assert_eq!(
        preview.status,
        RunStatus::Done,
        "{:#?}\n{lines:#?}",
        preview.steps
    );
    assert_eq!(*host.builds.lock().unwrap(), 0, "a preview doesn't build");
    let calls = host.http.calls();
    assert!(
        calls
            .iter()
            .any(|c| c.starts_with("DELETE") && c.ends_with("/edits/e1")),
        "{calls:#?}"
    );
    assert!(
        !calls
            .iter()
            .any(|c| c.contains(":commit") || c.contains("/upload/")),
        "{calls:#?}"
    );
    if functions {
        let f = preview.steps.iter().find(|s| s.uses == "game.fn").unwrap();
        assert_eq!(
            f.detail.as_deref(),
            Some("would set min version 1.4.0 (internal)")
        );
        assert!(!dir.path().join("server-min-version.txt").exists());
    }
    run::previewed(&project, &preview.id, "android-play", &given).unwrap();
    let changed: Map<String, Value> = json!({ "track": "production" })
        .as_object()
        .unwrap()
        .clone();
    assert!(run::previewed(&project, &preview.id, "android-play", &changed).is_err());

    // Apply: builds, runs the function for real, uploads; the commit fails.
    let (failed, _) = go(&host, |h, hooks| {
        run::start(&project, &pipeline, &given, false, "test", h, hooks)
    });
    assert_eq!(failed.status, RunStatus::Failed);
    let upload = failed
        .steps
        .iter()
        .find(|s| s.uses == "play.upload")
        .unwrap();
    assert_eq!(upload.status, StepStatus::Failed);
    assert!(
        upload.detail.as_deref().unwrap().contains("Backend error"),
        "{upload:?}"
    );
    assert_eq!(*host.builds.lock().unwrap(), 1);
    if functions {
        assert_eq!(
            std::fs::read_to_string(dir.path().join("server-min-version.txt")).unwrap(),
            "1.4.0"
        );
    }

    // Retry from the failed step: no new build, the upload goes through.
    host.http.on(
        "POST",
        &format!("{PLAY}/edits/e1:commit"),
        200,
        &json!({ "id": "e1" }),
    );
    let (done, _) = go(&host, |h, hooks| {
        run::retry(&project, &failed.id, &Map::new(), h, hooks)
    });
    assert_eq!(done.status, RunStatus::Done, "{:#?}", done.steps);
    assert_eq!(*host.builds.lock().unwrap(), 1, "the build isn't run again");
    let upload = done.steps.iter().find(|s| s.uses == "play.upload").unwrap();
    assert_eq!(upload.detail.as_deref(), Some("1.4.0 (1) is on internal"));
    assert!(
        upload
            .link
            .as_deref()
            .unwrap()
            .contains("play.google.com/console")
    );

    let requests = host.http.requests.lock().unwrap();
    let track = requests
        .iter()
        .rev()
        .find(|r| r.method == "PUT" && r.url.ends_with("/tracks/internal"))
        .unwrap();
    let body: Value = match &track.body {
        mosim_build::publish::http::Body::Bytes(b) => serde_json::from_slice(b).unwrap(),
        other => panic!("{other:?}"),
    };
    assert_eq!(body["releases"][0]["versionCodes"][0], "1");
    assert_eq!(body["releases"][0]["status"], "completed");
    assert_eq!(
        body["releases"][0]["releaseNotes"][0]["text"],
        "New candles"
    );
    assert!(
        requests.iter().all(|r| !r
            .headers
            .iter()
            .any(|(_, v)| v.contains("BEGIN PRIVATE KEY"))),
        "the key never leaves the machine"
    );
    drop(requests);

    // Every apply is in the history.
    let history = std::fs::read_to_string(project.local_dir().join("build/publish.jsonl")).unwrap();
    assert_eq!(history.lines().count(), 2);
    assert_eq!(
        run::runs(&project, Some("android-play"), 10).len(),
        2,
        "the preview and the retried apply"
    );
}
