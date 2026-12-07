//! What a reskin can't reach (doc 28): colours and player-facing words written straight in game
//! code instead of the kit or a layout. Read with tree-sitter, so comments and look-alike text
//! never count.
//!
//! - A colour is a string literal like `"#ffd27a"` or a number literal like `0xffd27a`.
//! - A word is a string given to a Text object: `this.add.text(x, y, "Play")`,
//!   `this.make.text({ text: "Play" })`, `new Text(scene, x, y, "Play")` or `.setText("Play")`.

use serde::{Deserialize, Serialize};
use tree_sitter::Node;
use ts_rs::TS;

use crate::code::{Lang, parse};

/// What kind of thing is written in code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum HardcodedKind {
    Colour,
    Word,
}

/// One colour or word written in code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Hardcoded {
    pub kind: HardcodedKind,
    /// Project-relative file.
    pub path: String,
    /// 1-based line.
    pub line: u32,
    /// The colour (`#ffd27a`, `0xffd27a`) or the words.
    pub text: String,
    /// The line of code, trimmed.
    pub snippet: String,
}

fn text_of<'a>(node: Node<'_>, src: &'a str) -> &'a str {
    node.utf8_text(src.as_bytes()).unwrap_or_default()
}

/// The value of a string literal or a template string with no substitutions.
fn string_value(node: Node<'_>, src: &str) -> Option<String> {
    match node.kind() {
        "string" => {
            let raw = text_of(node, src);
            Some(raw.get(1..raw.len().saturating_sub(1))?.to_owned())
        }
        "template_string" => {
            let mut cursor = node.walk();
            if node
                .named_children(&mut cursor)
                .any(|c| c.kind() == "template_substitution")
            {
                return None;
            }
            let raw = text_of(node, src);
            Some(raw.get(1..raw.len().saturating_sub(1))?.to_owned())
        }
        _ => None,
    }
}

/// `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`.
#[must_use]
pub fn is_hex_colour(s: &str) -> bool {
    s.strip_prefix('#').is_some_and(|h| {
        matches!(h.len(), 3 | 4 | 6 | 8) && h.chars().all(|c| c.is_ascii_hexdigit())
    })
}

/// `0xrrggbb`: how Phaser and Three.js take a colour.
fn is_hex_number(s: &str) -> bool {
    s.strip_prefix("0x")
        .or_else(|| s.strip_prefix("0X"))
        .is_some_and(|h| h.len() == 6 && h.chars().all(|c| c.is_ascii_hexdigit()))
}

/// Words a player could read: at least one letter.
fn is_words(s: &str) -> bool {
    s.chars().any(char::is_alphabetic)
}

/// `this.add.text` → `["this", "add", "text"]`, innermost last.
fn chain<'a>(node: Node<'_>, src: &'a str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut current = Some(node);
    while let Some(n) = current {
        match n.kind() {
            "member_expression" => {
                if let Some(prop) = n.child_by_field_name("property") {
                    out.push(text_of(prop, src));
                }
                current = n.child_by_field_name("object");
            }
            "identifier" | "this" | "property_identifier" => {
                out.push(text_of(n, src));
                current = None;
            }
            "call_expression" => current = n.child_by_field_name("function"),
            "non_null_expression" | "parenthesized_expression" => current = n.named_child(0),
            _ => current = None,
        }
    }
    out.reverse();
    out
}

fn args(node: Node<'_>) -> Vec<Node<'_>> {
    node.child_by_field_name("arguments")
        .map(|a| {
            let mut cursor = a.walk();
            a.named_children(&mut cursor).collect()
        })
        .unwrap_or_default()
}

/// The `text:` value of an object literal (`make.text({ text: "Play" })`).
fn text_key<'t>(obj: Node<'t>, src: &str) -> Option<Node<'t>> {
    let mut cursor = obj.walk();
    obj.named_children(&mut cursor)
        .filter(|p| p.kind() == "pair")
        .find(|p| {
            p.child_by_field_name("key")
                .is_some_and(|k| text_of(k, src).trim_matches(['"', '\'']) == "text")
        })
        .and_then(|p| p.child_by_field_name("value"))
}

/// The string nodes a call gives a Text object as its words.
fn word_nodes<'t>(node: Node<'t>, src: &str) -> Vec<Node<'t>> {
    let all = args(node);
    let strings = |nodes: &[Node<'t>]| -> Vec<Node<'t>> {
        nodes
            .iter()
            .copied()
            .filter(|n| matches!(n.kind(), "string" | "template_string"))
            .collect()
    };
    match node.kind() {
        "call_expression" => {
            let Some(function) = node.child_by_field_name("function") else {
                return Vec::new();
            };
            let names = chain(function, src);
            match names.as_slice() {
                [.., "add", "text" | "bitmapText"] | [.., "setText"] => strings(&all),
                [.., "make", "text" | "bitmapText"] => all
                    .first()
                    .filter(|o| o.kind() == "object")
                    .and_then(|o| text_key(*o, src))
                    .into_iter()
                    .collect(),
                _ => Vec::new(),
            }
        }
        "new_expression" => {
            let class = node
                .child_by_field_name("constructor")
                .map(|c| chain(c, src).last().copied().unwrap_or_default())
                .unwrap_or_default();
            if matches!(class, "Text" | "BitmapText") {
                strings(&all)
            } else {
                Vec::new()
            }
        }
        _ => Vec::new(),
    }
}

/// Colours and words written in one source file, in file order: `(kind, line, text)`.
#[must_use]
pub fn scan(lang: Lang, src: &str) -> Vec<(HardcodedKind, u32, String)> {
    let Some(tree) = parse(lang, src) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut cursor = tree.walk();
    let mut stack = vec![tree.root_node()];
    while let Some(node) = stack.pop() {
        let line = u32::try_from(node.start_position().row + 1).unwrap_or(u32::MAX);
        match node.kind() {
            "string" => {
                if let Some(v) = string_value(node, src).filter(|v| is_hex_colour(v)) {
                    out.push((HardcodedKind::Colour, line, v));
                }
            }
            "number" => {
                let raw = text_of(node, src);
                if is_hex_number(raw) {
                    out.push((HardcodedKind::Colour, line, raw.to_owned()));
                }
            }
            "call_expression" | "new_expression" => {
                for word in word_nodes(node, src) {
                    if let Some(v) = string_value(word, src).filter(|v| is_words(v)) {
                        let at = u32::try_from(word.start_position().row + 1).unwrap_or(line);
                        out.push((HardcodedKind::Word, at, v));
                    }
                }
            }
            _ => {}
        }
        cursor.reset(node);
        if cursor.goto_first_child() {
            loop {
                stack.push(cursor.node());
                if !cursor.goto_next_sibling() {
                    break;
                }
            }
        }
    }
    out.sort_by(|a, b| a.1.cmp(&b.1).then(a.2.cmp(&b.2)));
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_colours_and_text_words() {
        let src = r##"
// "#ffffff" in a comment never counts
import gem from "./gem.png";
const BG = "#1a2b3c";
export class Shop {
  create() {
    this.add.rectangle(0, 0, 10, 10, 0xffd27a);
    const title = this.add.text(10, 20, "Gem shop", { color: "#fff" });
    title.setText("Buy gems");
    this.make.text({ x: 1, y: 2, text: "Close" });
    new Phaser.GameObjects.Text(this, 0, 0, "Sale!");
    this.add.text(0, 0, `${count} gems`);
    this.add.text(0, 0, "42");
    this.add.image(0, 0, "gem");
    const mask = 0x1;
  }
}
"##;
        let found = scan(Lang::TypeScript, src);
        let got: Vec<String> = found
            .iter()
            .map(|(k, l, t)| format!("{k:?} {l} {t}"))
            .collect();
        assert_eq!(
            got,
            vec![
                "Colour 4 #1a2b3c",
                "Colour 7 0xffd27a",
                "Colour 8 #fff",
                "Word 8 Gem shop",
                "Word 9 Buy gems",
                "Word 10 Close",
                "Word 11 Sale!",
            ]
        );
    }
}
