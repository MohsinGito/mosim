//! Embeds the animation library (doc 19): `library/templates/<id>.json`,
//! `library/moves/<template>/<name>.move.json`, `library/profiles/<id>.json` (doc 20), and the demo characters in `demos/<id>/`
//! (made by `runtime/scripts/demo-pack.ts`), and the game player `@mosim/runtime` that
//! `runtime_pkg` copies into games. Dropping in a file needs no code change.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

fn json_files(dir: &Path, suffix: &str) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.ends_with(suffix))
        })
        .collect();
    out.sort();
    out
}

fn stem<'a>(path: &'a Path, suffix: &str) -> &'a str {
    path.file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_suffix(suffix))
        .unwrap_or_default()
}

fn main() {
    let root =
        PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("manifest dir")).join("library");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut code =
        String::from("/// `(id, json)` per template.\npub const TEMPLATES: &[(&str, &str)] = &[\n");
    for file in json_files(&root.join("templates"), ".json") {
        let _ = writeln!(
            code,
            "    ({:?}, include_str!({:?})),",
            stem(&file, ".json"),
            file.display().to_string()
        );
    }
    code.push_str("];\n\n/// `(template, name, json)` per library move.\npub const MOVES: &[(&str, &str, &str)] = &[\n");
    let mut templates: Vec<PathBuf> = std::fs::read_dir(root.join("moves"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    templates.sort();
    for dir in templates {
        let template = dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_owned();
        for file in json_files(&dir, ".move.json") {
            let _ = writeln!(
                code,
                "    ({template:?}, {:?}, include_str!({:?})),",
                stem(&file, ".move.json"),
                file.display().to_string()
            );
        }
    }
    code.push_str(
        "];\n\n/// `(id, json)` per genre profile.\npub const PROFILES: &[(&str, &str)] = &[\n",
    );
    for file in json_files(&root.join("profiles"), ".json") {
        let _ = writeln!(
            code,
            "    ({:?}, include_str!({:?})),",
            stem(&file, ".json"),
            file.display().to_string()
        );
    }
    code.push_str("];\n");
    code.push_str(&demos(
        &PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("manifest dir")).join("demos"),
    ));
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("out dir")).join("library.rs");
    std::fs::write(out, code).expect("write library.rs");
    runtime_package(
        &PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("manifest dir"))
            .join("../../runtime"),
    );
}

/// `runtime.rs`: the game player (`@mosim/runtime`: `package.json`, `src/` without tests and
/// `schemas/`) as `RUNTIME_FILES`, and `RUNTIME_HASH` over them, for `runtime_pkg`.
fn runtime_package(root: &Path) {
    let mut files = vec![root.join("package.json")];
    for dir in ["src", "schemas"] {
        let dir = root.join(dir);
        println!("cargo:rerun-if-changed={}", dir.display());
        let mut stack = vec![dir];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    continue;
                }
                if path.is_dir() {
                    stack.push(path);
                } else if !name.ends_with(".test.ts") {
                    files.push(path);
                }
            }
        }
    }
    println!(
        "cargo:rerun-if-changed={}",
        root.join("package.json").display()
    );
    files.sort();
    // FNV-1a over paths and bytes: the copy in a game is current when its stamp matches.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut code = String::from(
        "/// `(path in the package, text)`.\npub const RUNTIME_FILES: &[(&str, &str)] = &[\n",
    );
    for file in &files {
        let rel = file
            .strip_prefix(root)
            .expect("inside the runtime")
            .to_string_lossy()
            .replace('\\', "/");
        let bytes = std::fs::read(file).expect("read a runtime file");
        for b in rel.bytes().chain(bytes) {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        let _ = writeln!(
            code,
            "    ({rel:?}, include_str!({:?})),",
            file.display().to_string()
        );
    }
    let _ = writeln!(
        code,
        "];\n\n/// Fingerprint of `RUNTIME_FILES`.\npub const RUNTIME_HASH: &str = \"{hash:016x}\";"
    );
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("out dir")).join("runtime.rs");
    std::fs::write(out, code).expect("write runtime.rs");
}

/// `DEMOS`: `(id, [(path in the demo folder, bytes)])` per demo folder.
fn demos(root: &Path) -> String {
    println!("cargo:rerun-if-changed={}", root.display());
    let mut code = String::from(
        "\n/// `(path in the demo folder, bytes)`.\npub type DemoFile = (&'static str, &'static [u8]);\n\
         \n/// `(id, files)` per demo character.\npub const DEMOS: &[(&str, &[DemoFile])] = &[\n",
    );
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.join("demo.json").is_file())
        .collect();
    dirs.sort();
    for dir in dirs {
        println!("cargo:rerun-if-changed={}", dir.display());
        let id = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        let _ = writeln!(code, "    ({id:?}, &[");
        let mut files = Vec::new();
        let mut stack = vec![dir.clone()];
        while let Some(d) = stack.pop() {
            for entry in std::fs::read_dir(&d).into_iter().flatten().flatten() {
                let path = entry.path();
                let hidden = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with('.'));
                if hidden {
                    continue;
                }
                if path.is_dir() {
                    stack.push(path);
                } else {
                    files.push(path);
                }
            }
        }
        files.sort();
        for file in files {
            let rel = file
                .strip_prefix(&dir)
                .expect("inside the demo")
                .to_string_lossy()
                .replace('\\', "/");
            let _ = writeln!(
                code,
                "        ({rel:?}, include_bytes!({:?})),",
                file.display().to_string()
            );
        }
        code.push_str("    ]),\n");
    }
    code.push_str("];\n");
    code
}
