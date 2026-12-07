//! "Build on a Mac" (doc 16, B7) against a real daemon over HTTP: the project is packed,
//! uploaded to the host (`/remote/project`), built there through `/rpc`, followed line by line,
//! and its artifact downloaded (`/remote/artifact`). Here the "Mac" is a daemon on loopback
//! with a token, building a web target, so it runs on any OS.
#![cfg(unix)]

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use mosim_build::remote::{BuildHost, Remote};
use mosim_build::run::{Hooks, RunOptions};
use mosim_build::target::{self, PlatformId};
use mosim_build::{BuildStatus, Profile};
use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::server::{ServerOptions, router};
use mosim_project::init::{InitOptions, init};

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn builds_on_another_daemon_and_downloads_the_artifact() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("host-data");
    let config = Config::from_lookup(|k| match k {
        "MOSIM_DATA_DIR" => Some(data.display().to_string()),
        "MOSIM_TOKEN" => Some("secret-token".into()),
        _ => None,
    })
    .unwrap();
    let daemon = Daemon::new(config);
    let app = router(Arc::clone(&daemon), &ServerOptions::default());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    // The game on "this computer".
    let game = dir.path().join("game");
    std::fs::create_dir_all(&game).unwrap();
    let project = init(
        &game,
        InitOptions {
            name: Some("Wren Hollow".into()),
            engine: None,
        },
    )
    .unwrap();
    let mut t = target::create(&project, PlatformId::Web, None, Some("itch")).unwrap();
    t.settings.insert(
        "buildCmd".into(),
        "mkdir -p dist && echo \"<html>$(uname -n)</html>\" > dist/index.html && echo built remotely"
            .into(),
    );
    target::save(&project, t).unwrap();

    let host = BuildHost {
        id: "studio-mac".into(),
        name: "Studio Mac".into(),
        url,
        platforms: vec![PlatformId::Ios],
    };
    let wrong = Remote {
        host: host.clone(),
        token: "nope".into(),
    };
    let remote = Remote {
        host,
        token: "secret-token".into(),
    };

    let run = move |remote: Remote| {
        let project = project.clone();
        std::thread::spawn(move || {
            let mut lines = Vec::new();
            let cancelled = AtomicBool::new(false);
            let opts = RunOptions {
                remote: Some((remote, Arc::new(AtomicBool::new(false)))),
                ..RunOptions::default()
            };
            let record = {
                let mut on_line = |l: &str| lines.push(l.to_owned());
                let mut hooks = Hooks {
                    on_start: &mut |_| {},
                    on_line: &mut on_line,
                    on_step: &mut |_, _| {},
                    cancelled: &cancelled,
                };
                mosim_build::run::run_with(
                    &project,
                    "web-itch",
                    Profile::Release,
                    "test",
                    &opts,
                    &mut hooks,
                )
                .unwrap()
            };
            (record, lines)
        })
        .join()
        .unwrap()
    };

    // A wrong token is refused at the upload.
    let (record, lines) = tokio::task::spawn_blocking({
        let run = run.clone();
        move || run(wrong)
    })
    .await
    .unwrap();
    assert_eq!(record.status, BuildStatus::Failed, "{lines:?}");
    assert_eq!(record.step.as_deref(), Some("Upload"));

    let (record, lines) = tokio::task::spawn_blocking(move || run(remote))
        .await
        .unwrap();
    assert_eq!(record.status, BuildStatus::Ok, "{lines:#?}");
    assert!(
        lines.iter().any(|l| l == "built remotely"),
        "the host's log streams back: {lines:#?}"
    );
    let artifact = record.artifact.as_deref().unwrap();
    assert!(
        artifact.ends_with("wren-hollow-0.1.0-release.zip"),
        "{artifact}"
    );
    assert!(game.join(artifact).is_file());
    assert!(record.report.is_some(), "the host's report comes back");
    assert_eq!(record.build, 1);
    let saved = target::load(&mosim_project::Project::open(&game).unwrap(), "web-itch").unwrap();
    assert_eq!(
        saved.identity.build, 1,
        "a remote release build takes its number here too"
    );
    // The host kept the project under its data dir.
    assert!(data.join("remote").read_dir().unwrap().count() >= 1);
}
