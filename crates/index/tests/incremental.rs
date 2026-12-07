//! A watcher batch refreshed by path gives what a full refresh gives for those paths.

use std::fs;
use std::path::Path;

use mosim_index::Index;

fn write(root: &Path, rel: &str, text: &str) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn sorted(mut set: mosim_index::ChangeSet) -> (Vec<String>, Vec<String>) {
    set.changed.sort();
    set.removed.sort();
    (set.changed, set.removed)
}

#[test]
fn path_refresh_matches_full_refresh() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let dbs = tempfile::tempdir().unwrap();
    for (rel, text) in [
        (".gitignore", "secret.ts\nbuild/\n"),
        ("src/main.ts", "export const a = 1;\n"),
        ("src/old.ts", "export const old = 1;\n"),
        ("secret.ts", "export const s = 1;\n"),
        ("public/gem.png", "x"),
        (".mosim/art/gem/results/1.png", "x"),
        (
            ".mosim/releases/v0-1/release.md",
            "---\nid: v0-1\nname: One\n---\n",
        ),
    ] {
        write(root, rel, text);
    }
    let mut fast = Index::open_at(root, "mosim", &dbs.path().join("a.db")).unwrap();
    let mut full = Index::open_at(root, "mosim", &dbs.path().join("b.db")).unwrap();
    fast.refresh().unwrap();
    full.refresh().unwrap();

    write(root, "src/main.ts", "export const a = 22222;\n");
    write(root, "src/new.ts", "export const n = 1;\n");
    write(root, "secret.ts", "export const s = 22;\n");
    write(root, "src/build/gen.ts", "export const g = 1;\n");
    write(root, "node_modules/x/index.js", "x");
    write(root, "public/gem.png", "xyz");
    write(root, "notes.txt", "hello");
    write(root, ".mosim/art/gem/results/2.png", "x");
    fs::remove_file(root.join("src/old.ts")).unwrap();
    let paths: Vec<String> = [
        "src/main.ts",
        "src/new.ts",
        "src/old.ts",
        "secret.ts",
        "src/build/gen.ts",
        "node_modules/x/index.js",
        "public/gem.png",
        "notes.txt",
        ".mosim/art/gem/results/2.png",
        "src/never-existed.ts",
    ]
    .map(String::from)
    .to_vec();
    let got = sorted(fast.refresh_paths(&paths).unwrap());
    let want = sorted(full.refresh().unwrap());
    assert_eq!(got, want);
    assert!(got.1.contains(&"src/old.ts".to_owned()));
    assert!(got.0.contains(&"src/new.ts".to_owned()));
    assert!(!got.0.contains(&"secret.ts".to_owned()));
    // The two indexes now agree: nothing is left for a full walk to find.
    assert!(fast.refresh().unwrap().is_empty());

    // A folder taken out falls back to the full walk.
    fs::remove_dir_all(root.join("src")).unwrap();
    let got = sorted(fast.refresh_paths(&["src".to_owned()]).unwrap());
    assert_eq!(got, sorted(full.refresh().unwrap()));
    assert!(got.1.iter().any(|p| p.starts_with("src/")));
}
