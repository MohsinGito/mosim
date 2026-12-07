//! Agents › Remove: a session leaves the lists, its files go, its spend still counts. And a
//! session Mosim was killed under is settled as stopped when the project opens.

use mosim_engine::sessions::{self, SessionRecord, SessionStatus, cost};

fn project() -> (tempfile::TempDir, mosim_project::Project) {
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    (dir, project)
}

fn record(id: &str, status: SessionStatus) -> SessionRecord {
    SessionRecord {
        id: id.to_owned(),
        section: "ui".to_owned(),
        job: "edit".to_owned(),
        status,
        started: sessions::now(),
        updated: sessions::now(),
        cost: 0.5,
        ..SessionRecord::default()
    }
}

#[test]
fn removes_from_lists_but_keeps_spend() {
    let (_dir, project) = project();
    sessions::save(&project, &record("s1-a", SessionStatus::Done)).unwrap();
    sessions::save(&project, &record("s1-b", SessionStatus::Done)).unwrap();
    let dir = sessions::session_dir(&project, "s1-a").unwrap();
    std::fs::write(dir.join("events.jsonl"), "{}\n").unwrap();
    std::fs::create_dir_all(dir.join("snapshots/1")).unwrap();
    std::fs::write(dir.join("terminal.log"), "screen").unwrap();

    sessions::remove(&project, "s1-a").unwrap();

    let mut names: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["session.json"], "only the record stays");
    let shown: Vec<_> = sessions::shown(&project)
        .into_iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(shown, ["s1-b"]);
    assert!(sessions::load(&project, "s1-a").unwrap().removed);
    assert!(
        (cost::today(&project) - 1.0).abs() < 1e-9,
        "removed spend still counts"
    );
}

/// A working session is stopped as it goes; the sessions started in it go with it.
#[test]
fn removes_a_working_session_and_finds_what_it_started() {
    let (_dir, project) = project();
    sessions::save(&project, &record("s1-a", SessionStatus::Running)).unwrap();
    let removed = sessions::remove(&project, "s1-a").unwrap();
    assert!(removed.removed);
    assert_eq!(removed.status, SessionStatus::Stopped);

    let child = |id: &str, by: &str| SessionRecord {
        spawned_by: Some(by.to_owned()),
        ..record(id, SessionStatus::Done)
    };
    let all = [
        record("code", SessionStatus::Done),
        child("art-1", "code"),
        child("art-2", "code"),
        child("art-1a", "art-1"),
        child("other", "elsewhere"),
    ];
    assert_eq!(
        sessions::tree(&all, "code"),
        ["code", "art-1", "art-2", "art-1a"]
    );
}

/// Only the CLI's files named for the conversation go.
#[test]
fn the_clis_own_files_are_the_conversations() {
    use mosim_engine::sessions::harness;
    let claude = harness::get("claude-code").unwrap();
    let log = std::path::Path::new("/h/.claude/projects/p/abc-123.jsonl");
    assert_eq!(
        claude.conversation_files(log, "abc-123"),
        [log.to_path_buf(), log.with_extension("")]
    );
    assert_eq!(
        claude.conversation_files(log, "zzz"),
        Vec::<std::path::PathBuf>::new()
    );
    let codex = harness::get("codex").unwrap();
    let rollout = std::path::Path::new("/h/.codex/sessions/2026/11/27/rollout-x-th_1.jsonl");
    assert_eq!(
        codex.conversation_files(rollout, "th_1"),
        [rollout.to_path_buf()]
    );
}
