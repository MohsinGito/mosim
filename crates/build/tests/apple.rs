//! The B4 bar from doc 16 on real tools: "the same game runs on an iPhone and as a signed macOS
//! app". Opt-in (they need Xcode, a simulator, Node and the network once), skipped by CI:
//!
//! ```sh
//! cargo nextest run -p mosim-build --test apple --run-ignored only
//! ```
#![cfg(target_os = "macos")]

use std::sync::atomic::AtomicBool;

use mosim_build::devices::{DeviceKind, RunCtx};
use mosim_build::platform::{self, ios};
use mosim_build::run::{self, Hooks, RunOptions};
use mosim_build::target::{self, PlatformId};
use mosim_build::{BuildRecord, BuildStatus, Profile};
use mosim_project::Project;
use mosim_project::init::{InitOptions, init};

fn project() -> (tempfile::TempDir, Project) {
    let dir = tempfile::tempdir().unwrap();
    let project = init(
        dir.path(),
        InitOptions {
            name: Some("Wren Hollow".into()),
            engine: None,
        },
    )
    .unwrap();
    (dir, project)
}

/// A game whose build is one page that logs to the console.
const BUILD: &str = "mkdir -p dist && printf '<!doctype html><title>Wren Hollow</title><h1>Wren Hollow</h1><script>console.log(\"booted\")</script>' > dist/index.html";

fn build(
    project: &Project,
    id: &str,
    profile: Profile,
    opts: &RunOptions,
) -> (BuildRecord, Vec<String>) {
    let mut lines = Vec::new();
    let cancelled = AtomicBool::new(false);
    let record = {
        let mut on_line = |l: &str| lines.push(l.to_owned());
        let mut on_step = |_: &str, _: Option<u32>| {};
        let mut hooks = Hooks {
            on_start: &mut |_| {},
            on_line: &mut on_line,
            on_step: &mut on_step,
            cancelled: &cancelled,
        };
        run::run_with(project, id, profile, "test", opts, &mut hooks).unwrap()
    };
    (record, lines)
}

fn tail(lines: &[String]) -> String {
    lines[lines.len().saturating_sub(40)..].join("\n")
}

#[test]
#[ignore = "needs Xcode, an iOS simulator, Node and the network"]
fn runs_in_the_ios_simulator() {
    let (_dir, project) = project();
    let mut t = target::create(&project, PlatformId::Ios, None, None).unwrap();
    t.settings.insert("buildCmd".into(), BUILD.into());
    target::save(&project, t).unwrap();

    // A run on a simulator builds a simulator app, with the game inside (no dev server here).
    let sim = ios::devices::devices()
        .into_iter()
        .find(|d| d.id.starts_with("sim:") && d.kind == DeviceKind::Emulator)
        .or_else(|| {
            ios::devices::devices()
                .into_iter()
                .find(|d| d.id.starts_with("sim:"))
        })
        .expect("an iOS simulator (install one in Xcode)");
    let ios = platform::get(PlatformId::Ios).unwrap();
    let opts = RunOptions {
        format: ios.device_format(&sim).map(str::to_owned),
        ..RunOptions::default()
    };
    let (mut record, lines) = build(&project, "ios", Profile::Release, &opts);
    assert_eq!(record.status, BuildStatus::Ok, "{}", tail(&lines));
    let app = project.root().join(record.artifact.clone().unwrap());
    assert!(app.to_string_lossy().ends_with("-simulator.app"), "{app:?}");
    assert!(app.join("public/index.html").is_file());
    let report = record.report.clone().unwrap();
    assert!(report.files > 3);

    let t = target::load(&project, "ios").unwrap();
    let steps = ios
        .run_steps(&RunCtx {
            device: &sim,
            target: &t,
            profile: Profile::Release,
            artifact: Some(&app),
            dev_url: None,
            reverse: &[],
        })
        .unwrap();
    let cancelled = AtomicBool::new(false);
    let mut out = Vec::new();
    let mut on_line = |l: &str| out.push(l.to_owned());
    let mut on_step = |_: &str, _: Option<u32>| {};
    let mut hooks = Hooks {
        on_start: &mut |_| {},
        on_line: &mut on_line,
        on_step: &mut on_step,
        cancelled: &cancelled,
    };
    run::run_on_device(&project, &mut record, &sim, &steps, &mut hooks).unwrap();
    let ran = record.device.clone().unwrap();
    assert!(ran.ok, "{:?}\n{}", ran.error, out.join("\n"));
    let app_id = t.identity.app_id.clone().unwrap();
    assert!(ios::devices::sim_pid(sim.handle(), &app_id).is_some());
    // The console file the Device page follows exists for this launch.
    assert!(ios::devices::console_path(sim.handle(), &app_id).is_file());
    let _ =
        mosim_build::platform::ios::xcode::xcrun(&["simctl", "terminate", sim.handle(), &app_id]);
}

#[test]
#[ignore = "needs Node and the network (Electron), and a signing identity for a signed app"]
fn builds_a_signed_macos_app() {
    let (_dir, project) = project();
    let mut t = target::create(&project, PlatformId::Macos, None, None).unwrap();
    t.settings.insert("buildCmd".into(), BUILD.into());
    target::save(&project, t).unwrap();

    let (record, lines) = build(&project, "macos", Profile::Release, &RunOptions::default());
    assert_eq!(record.status, BuildStatus::Ok, "{}", tail(&lines));
    let dmg = project.root().join(record.artifact.clone().unwrap());
    assert_eq!(dmg.extension().unwrap(), "dmg");
    let report = record.report.unwrap();
    assert!(report.top.iter().any(|f| f.path == "(Electron runtime)"));

    // Run on this Mac builds the unpacked app, signed.
    let opts = RunOptions {
        format: Some("dir".into()),
        ..RunOptions::default()
    };
    let (record, lines) = build(&project, "macos", Profile::Release, &opts);
    assert_eq!(record.status, BuildStatus::Ok, "{}", tail(&lines));
    let app = project.root().join(record.artifact.unwrap());
    assert_eq!(app.extension().unwrap(), "app");
    let signer = platform::desktop::macos::signed_by(&app).expect("signed");
    if platform::desktop::macos::identities().is_empty() {
        assert_eq!(signer, "ad hoc");
    } else {
        assert_ne!(signer, "ad hoc", "signed with the keychain's identity");
    }
}
