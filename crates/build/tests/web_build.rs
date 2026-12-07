//! A web build end to end with a shell build command (no Node needed): the B1 bar from doc 16,
//! "a release web build shows a size report and fails a 5 MB budget with the top files listed".
#![cfg(unix)]

use std::sync::atomic::AtomicBool;

use mosim_build::run::{self, Hooks};
use mosim_build::target::{self, PlatformId};
use mosim_build::{BuildStatus, Profile};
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

fn build(project: &Project, id: &str, profile: Profile) -> (mosim_build::BuildRecord, Vec<String>) {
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
        run::run(project, id, profile, "test", &mut hooks).unwrap()
    };
    (record, lines)
}

#[test]
fn over_budget_fails_with_the_biggest_files() {
    let (_dir, project) = project();
    let mut t = target::create(&project, PlatformId::Web, None, None).unwrap();
    assert_eq!(t.id, "web");
    t.settings.insert(
        "buildCmd".into(),
        // 6 MB of noise (incompressible) plus a page and a source map.
        "mkdir -p dist/assets && echo '<html></html>' > dist/index.html \
         && head -c 6291456 /dev/urandom > dist/assets/music.bin \
         && echo '{}' > dist/assets/main.js.map && echo 'warning: big chunk'"
            .into(),
    );
    t.budget.download_mb = Some(5.0);
    target::save(&project, t).unwrap();

    let (record, lines) = build(&project, "web", Profile::Release);
    assert_eq!(record.status, BuildStatus::Failed);
    assert_eq!(record.step.as_deref(), Some("checks"));
    let error = record.error.unwrap();
    assert!(error.contains("over the 5 MB budget"), "{error}");
    assert!(error.contains("assets/music.bin"), "{error}");
    let report = record.report.unwrap();
    assert_eq!(report.files, 2, "the source map went to symbols");
    assert_eq!(report.top[0].path, "assets/music.bin");
    assert_eq!(report.warnings, ["warning: big chunk"]);
    assert!(lines.iter().any(|l| l.starts_with("check error:")));

    // The release took build number 1, and the next one compares with it.
    assert_eq!(record.build, 1);
    assert_eq!(target::load(&project, "web").unwrap().identity.build, 1);
    let (second, _) = build(&project, "web", Profile::Release);
    assert_eq!(second.build, 2);
    let second = second.report.unwrap();
    assert_eq!(second.compared_to.as_deref(), Some(record.id.as_str()));
    assert!(second.delta_download.is_some());
}

#[test]
fn secrets_block_a_build() {
    let (_dir, project) = project();
    target::create(&project, PlatformId::Web, None, None).unwrap();
    let keys = target::build_dir(&project).join("upload.jks");
    std::fs::write(&keys, b"key").unwrap();
    let cancelled = AtomicBool::new(false);
    let mut on_line = |_: &str| {};
    let mut on_step = |_: &str, _: Option<u32>| {};
    let mut hooks = Hooks {
        on_start: &mut |_| {},
        on_line: &mut on_line,
        on_step: &mut on_step,
        cancelled: &cancelled,
    };
    let err = run::run(&project, "web", Profile::Release, "test", &mut hooks).unwrap_err();
    assert!(err.to_string().contains("upload.jks"), "{err}");
}
