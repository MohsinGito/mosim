//! Edit sites on a fixture game (doc 25 Part B): every way a value is written, and an edit that
//! changes only the literal and can be undone to the exact text.

use std::collections::BTreeMap;

use mosim_index::Lang;
use mosim_index::sites::{self, Change, CodeMap};
use serde_json::{Value, json};

const LEVEL: &str = include_str!("fixtures/authoring/src/scenes/Level.ts");

fn code(v: Value) -> CodeMap {
    serde_json::from_value(v).unwrap()
}

fn props() -> BTreeMap<String, CodeMap> {
    let mut p = BTreeMap::new();
    p.insert(
        "x".into(),
        code(json!({ "ctorArg": 0, "setters": [{ "name": "setPosition", "arg": 0 }], "assign": "x" })),
    );
    p.insert(
        "y".into(),
        code(
            json!({ "ctorArg": 1, "setters": [{ "name": "setPosition", "arg": 1, "shared": 0 }] }),
        ),
    );
    p.insert(
        "scaleX".into(),
        code(json!({ "setters": [{ "name": "setScale", "arg": 0 }] })),
    );
    p.insert(
        "originY".into(),
        code(json!({ "setters": [{ "name": "setOrigin", "arg": 1, "shared": 0 }] })),
    );
    p.insert("texture".into(), code(json!({ "ctorArg": 2 })));
    p.insert(
        "fontSize".into(),
        code(json!({ "ctorArg": 3, "ctorKey": "fontSize" })),
    );
    p.insert("fillColor".into(), code(json!({ "ctorArg": 4 })));
    p
}

/// `line:col` of `needle` in the fixture, as a stack frame would report it.
fn at(needle: &str) -> (u32, u32) {
    for (i, line) in LEVEL.lines().enumerate() {
        if let Some(c) = line.find(needle) {
            return (u32::try_from(i + 1).unwrap(), u32::try_from(c + 1).unwrap());
        }
    }
    panic!("{needle} not in the fixture");
}

#[test]
fn a_drag_rewrites_only_the_literals_and_undoes_exactly() {
    let p = props();
    let (line, col) = at("image(640");
    let change = |prop: &str, value: Value| Change {
        prop: prop.into(),
        code: p[prop].clone(),
        value,
    };
    let out = sites::edit(
        Lang::TypeScript,
        LEVEL,
        line,
        col,
        &[change("x", json!(700)), change("y", json!(300))],
    )
    .unwrap();
    assert_eq!(out.written, vec!["x", "y"]);
    // Exactly one line changed, and only the two numbers in it.
    let changed: Vec<_> = LEVEL
        .lines()
        .zip(out.text.lines())
        .filter(|(a, b)| a != b)
        .collect();
    assert_eq!(
        changed,
        vec![(
            r#"    const dino = this.add.image(640, 288, "dino").setScale(2);"#,
            r#"    const dino = this.add.image(700, 300, "dino").setScale(2);"#
        )]
    );
    // Undo writes the step's `before` text back: byte for byte the original.
    let back = sites::edit(
        Lang::TypeScript,
        &out.text,
        line,
        col,
        &[change("x", json!(640)), change("y", json!(288))],
    )
    .unwrap();
    assert_eq!(back.text, LEVEL);

    // A constant keeps its hex style; the loop's computed x is refused.
    let (line, col) = at("image(100");
    let coin = sites::edit(
        Lang::TypeScript,
        LEVEL,
        line,
        col,
        &[change("x", json!(1)), change("y", json!(300))],
    )
    .unwrap();
    assert!(coin.text.contains("const COIN_Y = 0x12c;"));
    assert_eq!(coin.refused.len(), 1);
}
