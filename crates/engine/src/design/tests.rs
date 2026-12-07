use serde_json::json;

use super::*;

fn project() -> (tempfile::TempDir, Project) {
    let tmp = tempfile::tempdir().expect("tempdir");
    let project =
        mosim_project::init::init(tmp.path(), mosim_project::init::InitOptions::default())
            .expect("init");
    (tmp, project)
}

#[test]
fn this_is_my_game_then_changes_show_and_the_docs_task_names_them() {
    let (_tmp, p) = project();
    let dir = board_dir(&p);
    let mut item = board::load(p.root(), &dir)
        .items
        .first()
        .cloned()
        .unwrap_or_else(|| {
            serde_json::from_value(json!({ "type": "note", "text": "Merge heroes." }))
                .expect("item")
        });
    item.id = "idea".into();
    board::write_item(&dir, &item).expect("write");
    let first = docs_task(&p);
    assert!(first.contains("This is my game"), "{first}");
    assert!(first.contains("`idea`"), "{first}");
    approve(&p).expect("approve");
    assert!(state(&p).approved);
    assert_eq!(state(&p).changes, 0);

    let mut other = item.clone();
    other.id = "shop".into();
    other.text = Some("A shop".into());
    board::write_item(&dir, &other).expect("write");
    let s = state(&p);
    assert_eq!(s.changes, 1);
    let update = docs_task(&p);
    assert!(update.contains("`shop`"), "{update}");
    assert!(!update.contains("`idea`"), "{update}");
}
