//! The study learns other games (doc 24): its task names what was brought, never asks for our
//! docs, and asks to find games first when there is only an idea.

use mosim_intake::{jobs, sources};
use mosim_project::init::{InitOptions, init};

#[test]
fn the_study_only_learns_references_and_finds_games_for_an_idea() {
    let dir = tempfile::tempdir().unwrap();
    let project = init(dir.path(), InitOptions::default()).unwrap();
    sources::add_idea(&project, "A cosy candle idle for commuters.").unwrap();

    // Only an idea: find games like it first.
    let task = jobs::study_task(&project, false);
    assert!(
        task.contains("> A cosy candle idle for commuters."),
        "{task}"
    );
    assert!(task.contains("## Find games like it"), "{task}");
    assert!(task.contains("write nothing in `docs/`"), "{task}");
    // The checklist of our docs is Design's now.
    assert!(!task.contains("Checklist"), "{task}");

    // A link was brought: study it, unless the user asked to search too.
    sources::add_url(
        &project,
        "https://play.google.com/store/apps/details?id=com.x.y",
    )
    .unwrap();
    assert!(!jobs::study_task(&project, false).contains("## Find games like it"));
    assert!(jobs::study_task(&project, true).contains("## Find games like it"));

    // Every area is on the checklist; nothing is left out any more.
    assert!(jobs::checklist_text(&project).contains("## Audio"));
    let state = mosim_intake::state(&project);
    assert!(!state.settled && !state.roadmap);
}
