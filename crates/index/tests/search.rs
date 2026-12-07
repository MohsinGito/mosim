//! The `@` picker's search: ids and titles, every kind, best match first.

use std::fs;
use std::path::Path;

use mosim_index::Index;

fn write(root: &Path, rel: &str, text: &str) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn refs(index: &Index, query: &str) -> Vec<String> {
    index
        .search(query, &[], 20)
        .unwrap()
        .into_iter()
        .map(|i| i.r#ref)
        .collect()
}

#[test]
fn finds_plans_art_and_content_by_id_and_title() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".mosim/releases/v0-1/release.md",
        "---\nid: v0-1\nname: First fights\n---\n## Features\n### combat · Fight back\n",
    );
    write(
        root,
        ".mosim/releases/v0-1/tasks/shop-screen.md",
        "---\ntitle: Build the shop\nstatus: todo\n---\n",
    );
    write(
        root,
        ".mosim/art/gem/request.md",
        "---\ntitle: Gem icon\n---\nA gem.\n",
    );
    write(
        root,
        "mosim/ui/shop.layout.json",
        r#"{ "root": { "name": "Shop" } }"#,
    );
    write(
        root,
        "mosim/ops/events.json",
        r#"{ "name": "Event calendar" }"#,
    );
    let mut index = Index::open_at(root, "mosim", &root.join(".mosim/local/index.db")).unwrap();
    index.refresh().unwrap();

    assert_eq!(refs(&index, "shop")[..2], ["ui:shop", "task:shop-screen"]);
    assert_eq!(refs(&index, "fight"), ["feature:combat", "release:v0-1"]);
    assert_eq!(refs(&index, "gem"), ["art:gem"]);
    assert_eq!(refs(&index, "calendar"), ["ops:events"]);
    assert_eq!(refs(&index, "build shop"), ["task:shop-screen"]);
    assert_eq!(refs(&index, "ui:sh"), ["ui:shop"]);
    assert_eq!(refs(&index, "zzz"), Vec::<String>::new());
    assert_eq!(refs(&index, "").len(), 6);
}
