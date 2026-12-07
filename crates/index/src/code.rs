//! Game code: runtime calls (`ui.open('shop')`), exported symbols, imports and the file's role,
//! read with tree-sitter so strings in comments and look-alike text never count.

use std::cell::RefCell;
use std::collections::HashMap;

use tree_sitter::{Language, Node, Parser};

use crate::facts::{CapFact, FileFacts, RefFact, SymbolFact};
use crate::model::RefSource;

/// Source languages the scanner understands, by file extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    TypeScript,
    Tsx,
    JavaScript,
}

impl Lang {
    #[must_use]
    pub fn from_path(path: &str) -> Option<Self> {
        let ext = path.rsplit_once('.')?.1;
        Some(match ext {
            "ts" | "mts" | "cts" => Self::TypeScript,
            "tsx" => Self::Tsx,
            "js" | "jsx" | "mjs" | "cjs" => Self::JavaScript,
            _ => return None,
        })
    }

    fn language(self) -> Language {
        match self {
            Self::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            Self::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            Self::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
        }
    }
}

thread_local! {
    static PARSERS: RefCell<[Option<Parser>; 3]> = const { RefCell::new([None, None, None]) };
}

/// Parses one source file with the thread's cached parser for its language.
pub(crate) fn parse(lang: Lang, text: &str) -> Option<tree_sitter::Tree> {
    PARSERS.with_borrow_mut(|parsers| {
        let slot = &mut parsers[lang as usize];
        let parser = slot.get_or_insert_with(|| {
            let mut parser = Parser::new();
            parser
                .set_language(&lang.language())
                .expect("tree-sitter grammar matches the library version");
            parser
        });
        parser.parse(text, None)
    })
}

/// Analyzes one source file. Files that fail to parse still yield what could be read.
#[must_use]
pub fn analyze(lang: Lang, text: &str) -> FileFacts {
    let tree = parse(lang, text);
    let mut facts = FileFacts {
        role: file_role(text),
        ..FileFacts::default()
    };
    let Some(tree) = tree else {
        return facts;
    };
    let src = text.as_bytes();
    let root = tree.root_node();
    facts.parse_error = first_error(root);
    collect_top_level(root, src, &mut facts);
    let names = constants(root, src);
    walk_calls(root, src, text, &names, &mut facts);
    facts
}

/// String constants a key may be named by in the same file: `const KEY = "Level"` (as `KEY`) and
/// a class's `static readonly KEY = "Level"` (as `Level.KEY`, by the class's name).
fn constants(root: Node<'_>, src: &[u8]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut cursor = root.walk();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node.kind() {
            "variable_declarator" => {
                if let (Some(name), Some(value)) = (
                    node.child_by_field_name("name"),
                    node.child_by_field_name("value"),
                ) && let Some(v) = string_value(value, src)
                {
                    out.insert(text_of(name, src).to_owned(), v);
                }
            }
            "public_field_definition" | "field_definition" => {
                let is_static = (0..node.child_count())
                    .filter_map(|i| node.child(i))
                    .any(|c| c.kind() == "static");
                let class = node
                    .parent()
                    .and_then(|body| body.parent())
                    .and_then(|c| c.child_by_field_name("name"));
                let name = node
                    .child_by_field_name("name")
                    .or_else(|| node.child_by_field_name("property"));
                if let (true, Some(class), Some(name), Some(value)) =
                    (is_static, class, name, node.child_by_field_name("value"))
                    && let Some(v) = string_value(value, src)
                {
                    out.insert(format!("{}.{}", text_of(class, src), text_of(name, src)), v);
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
    out
}

/// Analyzes a source file at `path`: a `.mosim/scenarios/**/<id>.scenario.ts` file also defines
/// `scenario:<id>` (doc 29), grouped by its folder, and a game's `<id>.scene.ts` file defines
/// `scene:<id>`. Both are titled by their `export const name = "…"`.
#[must_use]
pub fn analyze_file(path: &str, lang: Lang, text: &str) -> FileFacts {
    let mut facts = analyze(lang, text);
    let item = scenario_id(path)
        .map(|id| ("scenario", id, scenario_group(path)))
        .or_else(|| scene_file_id(path).map(|id| ("scene", id, None)));
    if let Some((kind, id, category)) = item {
        let tree = parse(lang, text);
        let root = tree.as_ref().map(tree_sitter::Tree::root_node);
        let title = root.and_then(|r| exported_string(r, text.as_bytes(), "name"));
        // A Scenario's chapters are Scenarios of their own: `<id>.<chapter>`.
        let chapters = match (kind, root) {
            ("scenario", Some(r)) => exported_chapters(r, text),
            _ => Vec::new(),
        };
        let chapters: Vec<_> = chapters
            .into_iter()
            .map(|(key, name, line)| crate::facts::ItemFact {
                kind,
                id: format!("{id}.{key}"),
                line: Some(line),
                category: category.clone(),
                title: Some(name.unwrap_or(key)),
            })
            .collect();
        facts.items.push(crate::facts::ItemFact {
            kind,
            id,
            line: Some(1),
            category,
            title,
        });
        facts.items.extend(chapters);
    }
    facts
}

/// `chapters` of a Scenario file: `export const chapters = { "final-slam": { name: "…", run } }`,
/// as `(key, name, line)`. Keys Mosim can't use in an id are skipped.
fn exported_chapters(root: Node<'_>, text: &str) -> Vec<(String, Option<String>, u32)> {
    keyed_entries(root, text, "chapters")
        .into_iter()
        .map(|e| (e.key, e.name, e.line))
        .collect()
}

/// One entry of an exported object of named parts (`chapters`, `events`).
struct Entry {
    key: String,
    name: Option<String>,
    inputs: Option<serde_json::Value>,
    line: u32,
}

/// `export const <export> = { "<key>": { name: "…", inputs: {…}, run } }`, in file order. Keys
/// Mosim can't use in an id are skipped.
fn keyed_entries(root: Node<'_>, text: &str, export: &str) -> Vec<Entry> {
    let src = text.as_bytes();
    let mut out = Vec::new();
    let Some(mut value) = exported_value(root, src, export) else {
        return out;
    };
    // `{ … } satisfies …` / `{ … } as const`.
    while matches!(
        value.kind(),
        "satisfies_expression" | "as_expression" | "parenthesized_expression"
    ) {
        match value.named_child(0) {
            Some(inner) => value = inner,
            None => return out,
        }
    }
    if value.kind() != "object" {
        return out;
    }
    let mut cursor = value.walk();
    for pair in value.named_children(&mut cursor) {
        if pair.kind() != "pair" {
            continue;
        }
        let Some(key) = pair
            .child_by_field_name("key")
            .and_then(|k| key_text(k, src))
        else {
            continue;
        };
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            continue;
        }
        let field = |name: &str| {
            pair.child_by_field_name("value")
                .filter(|v| v.kind() == "object")
                .and_then(|obj| {
                    let mut c = obj.walk();
                    obj.named_children(&mut c)
                        .filter(|p| p.kind() == "pair")
                        .find(|p| {
                            p.child_by_field_name("key")
                                .and_then(|k| key_text(k, src))
                                .is_some_and(|k| k == name)
                        })
                        .and_then(|p| p.child_by_field_name("value"))
                })
        };
        out.push(Entry {
            name: field("name").and_then(|v| string_value(v, src)),
            inputs: field("inputs").and_then(|v| crate::sites::json_literal(v, text)),
            key,
            line: line_of(pair),
        });
    }
    out
}

/// What a Scenario file lets the user change, read without running it: `export const inputs`
/// (what it starts with) and `events` (buttons that fire while it runs), written as literals.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ScenarioMeta {
    pub inputs: Option<serde_json::Value>,
    /// `(key, name, inputs)`, in file order.
    pub events: Vec<(String, Option<String>, Option<serde_json::Value>)>,
}

#[must_use]
pub fn scenario_meta(lang: Lang, text: &str) -> ScenarioMeta {
    let tree = parse(lang, text);
    let Some(root) = tree.as_ref().map(tree_sitter::Tree::root_node) else {
        return ScenarioMeta::default();
    };
    ScenarioMeta {
        inputs: exported_value(root, text.as_bytes(), "inputs")
            .and_then(|v| crate::sites::json_literal(v, text)),
        events: keyed_entries(root, text, "events")
            .into_iter()
            .map(|e| (e.key, e.name, e.inputs))
            .collect(),
    }
}

/// An object key as written: `name`, `"final-slam"`, `'x'`.
fn key_text(node: Node<'_>, src: &[u8]) -> Option<String> {
    match node.kind() {
        "property_identifier" | "number" => Some(text_of(node, src).to_owned()),
        "string" => string_value(node, src),
        _ => None,
    }
}

/// `forest` for `src/scenes/forest.scene.ts`: a scene file, one laid-out place in the game's own
/// code that Scene view opens on its own (doc 29).
#[must_use]
pub fn scene_file_id(path: &str) -> Option<String> {
    if path.starts_with(".mosim/") {
        return None;
    }
    let name = path.rsplit('/').next()?;
    let (stem, ext) = name.rsplit_once('.')?;
    if !matches!(ext, "ts" | "tsx" | "js" | "mjs") {
        return None;
    }
    let id = stem.strip_suffix(".scene")?;
    (!id.is_empty()).then(|| id.to_owned())
}

/// Where action files live: `.mosim/actions/<group>/<id>.action.ts`, buttons in Play › Actions.
pub const ACTIONS_DIR: &str = ".mosim/actions/";

/// `give-coins` and `player` for `.mosim/actions/player/give-coins.action.ts`.
#[must_use]
pub fn action_id(path: &str) -> Option<(String, String)> {
    let inner = path.strip_prefix(ACTIONS_DIR)?;
    let (dir, name) = inner.rsplit_once('/').unwrap_or(("", inner));
    let (stem, ext) = name.rsplit_once('.')?;
    if !matches!(ext, "ts" | "tsx" | "js" | "mjs") {
        return None;
    }
    let id = stem.strip_suffix(".action")?;
    (!id.is_empty()).then(|| (id.to_owned(), dir.to_owned()))
}

/// What an action file says about itself, read without running it: `export const name`,
/// `description`, `needsGame` (true unless it says `false`) and `inputs` written as literals.
#[derive(Debug, Clone, PartialEq)]
pub struct ActionMeta {
    pub name: Option<String>,
    pub description: Option<String>,
    pub needs_game: bool,
    pub inputs: Option<serde_json::Value>,
}

#[must_use]
pub fn action_meta(lang: Lang, text: &str) -> ActionMeta {
    let tree = parse(lang, text);
    let root = tree.as_ref().map(tree_sitter::Tree::root_node);
    let src = text.as_bytes();
    let get = |name: &str| root.and_then(|r| exported_value(r, src, name));
    ActionMeta {
        name: root.and_then(|r| exported_string(r, src, "name")),
        description: root.and_then(|r| exported_string(r, src, "description")),
        needs_game: get("needsGame").is_none_or(|v| v.kind() != "false"),
        inputs: get("inputs").and_then(|v| crate::sites::json_literal(v, text)),
    }
}

/// Where Scenario files live: Mosim's folder, not the game's code (doc 29).
pub const SCENARIOS_DIR: &str = ".mosim/scenarios/";

/// `boss` for `.mosim/scenarios/fights/boss.scenario.ts`. Only files in [`SCENARIOS_DIR`] are
/// Scenarios; other files there are shortcuts they share.
#[must_use]
pub fn scenario_id(path: &str) -> Option<String> {
    let inner = path.strip_prefix(SCENARIOS_DIR)?;
    let name = inner.rsplit('/').next()?;
    let (stem, ext) = name.rsplit_once('.')?;
    if !matches!(ext, "ts" | "tsx" | "js" | "mjs") {
        return None;
    }
    let id = stem.strip_suffix(".scenario")?;
    (!id.is_empty()).then(|| id.to_owned())
}

/// `fights` for `.mosim/scenarios/fights/boss.scenario.ts`: the folder a Scenario sits in, when
/// it isn't at the top.
#[must_use]
pub fn scenario_group(path: &str) -> Option<String> {
    let inner = path.strip_prefix(SCENARIOS_DIR)?;
    let (dir, _) = inner.rsplit_once('/')?;
    (!dir.is_empty()).then(|| dir.to_owned())
}

/// The value of `export const <name> = "…"` at the top level.
fn exported_string(root: Node<'_>, src: &[u8], name: &str) -> Option<String> {
    exported_value(root, src, name).and_then(|v| string_value(v, src))
}

/// The value node of `export const <name> = …` at the top level.
fn exported_value<'t>(root: Node<'t>, src: &[u8], name: &str) -> Option<Node<'t>> {
    let mut cursor = root.walk();
    for node in root.named_children(&mut cursor) {
        let Some(decl) = node
            .child_by_field_name("declaration")
            .filter(|_| node.kind() == "export_statement")
        else {
            continue;
        };
        let mut inner = decl.walk();
        for d in decl.named_children(&mut inner) {
            if d.child_by_field_name("name")
                .is_some_and(|n| text_of(n, src) == name)
            {
                return d.child_by_field_name("value");
            }
        }
    }
    None
}

/// 1-based line of the first syntax error, if the file doesn't parse.
fn first_error(root: Node<'_>) -> Option<u32> {
    if !root.has_error() {
        return None;
    }
    let mut cursor = root.walk();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        if node.is_error() || node.is_missing() {
            return Some(line_of(node));
        }
        if !node.has_error() {
            continue;
        }
        cursor.reset(node);
        let mut children = Vec::new();
        if cursor.goto_first_child() {
            loop {
                children.push(cursor.node());
                if !cursor.goto_next_sibling() {
                    break;
                }
            }
        }
        // Depth first, in source order.
        stack.extend(children.into_iter().rev());
    }
    Some(line_of(root))
}

/// The leading comment of a file, first sentence only: `// Shop popup: buying gems.`
#[must_use]
pub fn file_role(text: &str) -> Option<String> {
    let mut lines = text
        .lines()
        .map(str::trim)
        .skip_while(|l| l.starts_with("#!") || l.is_empty());
    let first = lines.next()?;
    let raw = if let Some(rest) = first.strip_prefix("//") {
        rest.trim_start_matches('/').trim().to_owned()
    } else if first.starts_with("/*") {
        let mut body = first
            .trim_start_matches("/**")
            .trim_start_matches("/*")
            .to_owned();
        if !body.contains("*/") {
            for line in lines {
                body.push(' ');
                body.push_str(line.trim_start_matches('*').trim());
                if line.contains("*/") {
                    break;
                }
            }
        }
        body.split("*/")
            .next()
            .unwrap_or_default()
            .trim()
            .to_owned()
    } else {
        return None;
    };
    let sentence = raw
        .split(". ")
        .next()
        .unwrap_or(&raw)
        .trim()
        .trim_end_matches('.');
    (!sentence.is_empty()).then(|| truncate(sentence, 120))
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_owned();
    }
    let mut out: String = s.chars().take(max - 1).collect();
    out.push('…');
    out
}

fn text_of<'a>(node: Node<'_>, src: &'a [u8]) -> &'a str {
    node.utf8_text(src).unwrap_or_default()
}

fn line_of(node: Node<'_>) -> u32 {
    u32::try_from(node.start_position().row + 1).unwrap_or(u32::MAX)
}

fn collect_top_level(root: Node<'_>, src: &[u8], facts: &mut FileFacts) {
    let mut cursor = root.walk();
    for node in root.named_children(&mut cursor) {
        match node.kind() {
            "import_statement" => {
                if let Some(source) = node.child_by_field_name("source") {
                    facts
                        .imports
                        .push(string_value(source, src).unwrap_or_default());
                }
            }
            "export_statement" => collect_export(node, src, facts),
            _ => {}
        }
    }
}

fn collect_export(node: Node<'_>, src: &[u8], facts: &mut FileFacts) {
    let mut push = |name: &str, kind: &'static str, at: Node<'_>| {
        facts.symbols.push(SymbolFact {
            name: name.to_owned(),
            kind,
            line: line_of(at),
        });
    };
    if let Some(decl) = node.child_by_field_name("declaration") {
        let kind = match decl.kind() {
            "function_declaration" | "generator_function_declaration" => "function",
            "class_declaration" | "abstract_class_declaration" => "class",
            "interface_declaration" => "interface",
            "type_alias_declaration" => "type",
            "enum_declaration" => "enum",
            "lexical_declaration" | "variable_declaration" => {
                let mut cursor = decl.walk();
                for declarator in decl.named_children(&mut cursor) {
                    if let Some(name) = declarator.child_by_field_name("name") {
                        push(text_of(name, src), "const", declarator);
                    }
                }
                return;
            }
            _ => return,
        };
        if let Some(name) = decl.child_by_field_name("name") {
            push(text_of(name, src), kind, decl);
        }
        return;
    }
    let mut cursor = node.walk();
    let children: Vec<_> = node.named_children(&mut cursor).collect();
    let is_default = (0..node.child_count())
        .filter_map(|i| node.child(i))
        .any(|c| c.kind() == "default");
    if is_default {
        push("default", "default", node);
        return;
    }
    for child in children {
        if child.kind() == "export_clause" {
            let mut inner = child.walk();
            for spec in child.named_children(&mut inner) {
                let name = spec
                    .child_by_field_name("alias")
                    .or_else(|| spec.child_by_field_name("name"));
                if let Some(name) = name {
                    push(text_of(name, src), "reexport", spec);
                }
            }
        }
    }
}

/// The value of a string literal or a template string with no substitutions.
fn string_value(node: Node<'_>, src: &[u8]) -> Option<String> {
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

/// An id built at run time as a glob: literal parts kept, the rest `*`
/// (`` `hit.${kind}` `` and `'hit.' + kind` → `hit.*`, `name` → `*`).
fn id_pattern(node: Node<'_>, src: &[u8]) -> String {
    let raw = match node.kind() {
        "string" => string_value(node, src).unwrap_or_default(),
        "template_string" => {
            let text = text_of(node, src);
            let inner = text.get(1..text.len().saturating_sub(1)).unwrap_or("");
            let mut out = String::new();
            let mut depth = 0usize;
            let mut chars = inner.chars().peekable();
            while let Some(c) = chars.next() {
                if depth == 0 && c == '$' && chars.peek() == Some(&'{') {
                    chars.next();
                    depth = 1;
                    out.push('*');
                } else if depth > 0 {
                    match c {
                        '{' => depth += 1,
                        '}' => depth -= 1,
                        _ => {}
                    }
                } else {
                    out.push(c);
                }
            }
            out
        }
        "binary_expression"
            if node
                .child_by_field_name("operator")
                .is_some_and(|op| text_of(op, src) == "+") =>
        {
            let side = |f| node.child_by_field_name(f).map(|n| id_pattern(n, src));
            format!(
                "{}{}",
                side("left").unwrap_or_default(),
                side("right").unwrap_or_default()
            )
        }
        "parenthesized_expression" => node
            .named_child(0)
            .map_or_else(|| "*".to_owned(), |n| id_pattern(n, src)),
        _ => "*".to_owned(),
    };
    // One `*` per gap (`**` would mean the same to GLOB but reads worse).
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        if !(c == '*' && out.ends_with('*')) {
            out.push(c);
        }
    }
    out
}

/// `this.mosim.ui.open` → `["this", "mosim", "ui", "open"]`, innermost last.
fn callee_chain<'a>(node: Node<'_>, src: &'a [u8]) -> Vec<&'a str> {
    let mut chain = Vec::new();
    let mut current = Some(node);
    while let Some(n) = current {
        match n.kind() {
            "member_expression" => {
                if let Some(prop) = n.child_by_field_name("property") {
                    chain.push(text_of(prop, src));
                }
                current = n.child_by_field_name("object");
            }
            "identifier" | "this" | "property_identifier" => {
                chain.push(text_of(n, src));
                current = None;
            }
            "call_expression" => current = n.child_by_field_name("function"),
            "non_null_expression" | "parenthesized_expression" => current = n.named_child(0),
            _ => current = None,
        }
    }
    chain.reverse();
    chain
}

/// Which call on the game's content loader a callee chain is (`content.screen(scene, "shop")`,
/// `content.actor`, `content.feel`, `content.config`), as the reference kind it produces.
fn loader_kind(chain: &[&str]) -> Option<&'static str> {
    let [.., parent, last] = chain else {
        return None;
    };
    if !parent.to_ascii_lowercase().ends_with("content") {
        return None;
    }
    Some(match *last {
        "screen" => "ui",
        "actor" => "actor",
        "feel" => "moment",
        "config" => "config",
        _ => return None,
    })
}

/// Which runtime call a callee chain is, as the reference kind it produces.
fn runtime_kind(chain: &[&str]) -> Option<&'static str> {
    let (last, parent) = match chain {
        [.., parent, last] => (*last, Some(*parent)),
        [last] => (*last, None),
        [] => return None,
    };
    Some(match (parent, last) {
        (Some("ui"), "open" | "close" | "show" | "get") => "ui",
        (Some("scene"), "load") => "scene",
        (Some("catalog"), "product") => "product",
        (Some("catalog"), "placement") => "placement",
        (Some(p), "use" | "get" | "onChange" | "preset") if p.ends_with("config") => "config",
        (Some(p), "step") if p.ends_with("retention") => "step",
        (Some(p), "level" | "driver") if p.ends_with("retention") => "level",
        (Some(p), _) if p.ends_with("economy") => match last {
            "currency" => "currency",
            "reward" => "source",
            "cost" | "afford" => "sink",
            "curve" => "curve",
            "unlock" | "unlocked" => "unlock",
            "tune" => "tune",
            _ => return None,
        },
        (_, "moment") => "moment",
        (_, "sound" | "music") => "sound",
        (_, "actor") => "actor",
        _ => return None,
    })
}

fn walk_calls(
    root: Node<'_>,
    src: &[u8],
    text: &str,
    names: &HashMap<String, String>,
    facts: &mut FileFacts,
) {
    let lines: Vec<&str> = text.lines().collect();
    let mut cursor = root.walk();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node.kind() {
            "call_expression" => {
                record_call(node, src, &lines, names, facts);
                record_caps(node, src, &lines, facts);
            }
            "new_expression" => record_caps(node, src, &lines, facts),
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
    facts.refs.sort_by_key(|r| (r.line, r.col));
    facts.items.sort_by_key(|i| i.line);
    facts.caps.sort_by_key(|c| (c.line, c.cap));
    facts.caps.dedup_by_key(|c| (c.line, c.cap));
}

/// The device capabilities a call or `new` needs (doc 16, Capabilities): `navigator.vibrate`,
/// Capacitor's `Haptics`, `getUserMedia`, geolocation, notifications, tracking, the network.
fn capabilities(chain: &[&str], args: &str, is_new: bool) -> Vec<&'static str> {
    let last = chain.last().copied().unwrap_or("");
    let has = |name: &str| chain.contains(&name);
    if is_new {
        return match last {
            "WebSocket" | "XMLHttpRequest" | "EventSource" => vec!["network"],
            _ => Vec::new(),
        };
    }
    match last {
        "vibrate" if has("navigator") || has("Haptics") => return vec!["vibrate"],
        "getUserMedia" => {
            let video = args.contains("video");
            let audio = args.contains("audio");
            return match (video, audio) {
                (true, false) => vec!["camera"],
                (false, true) => vec!["microphone"],
                _ => vec!["camera", "microphone"],
            };
        }
        "fetch" if chain.len() == 1 || chain == ["window", "fetch"] => return vec!["network"],
        "sendBeacon" => return vec!["network"],
        "requestTrackingAuthorization" => return vec!["tracking"],
        _ => {}
    }
    if has("Haptics")
        && matches!(
            last,
            "impact" | "notification" | "selectionStart" | "selectionChanged" | "selectionEnd"
        )
    {
        return vec!["vibrate"];
    }
    if has("Camera") && matches!(last, "getPhoto" | "pickImages") {
        return vec!["camera"];
    }
    if (has("geolocation") || has("Geolocation"))
        && matches!(last, "getCurrentPosition" | "watchPosition")
    {
        return vec!["location"];
    }
    if (has("PushNotifications") && matches!(last, "register" | "requestPermissions"))
        || (has("LocalNotifications") && matches!(last, "schedule" | "requestPermissions"))
        || (has("Notification") && last == "requestPermission")
    {
        return vec!["notifications"];
    }
    if has("AppTrackingTransparency") && matches!(last, "requestPermission" | "requestTracking") {
        return vec!["tracking"];
    }
    if has("wakeLock") && last == "request" {
        return vec!["wake-lock"];
    }
    Vec::new()
}

fn record_caps(node: Node<'_>, src: &[u8], lines: &[&str], facts: &mut FileFacts) {
    let is_new = node.kind() == "new_expression";
    let field = if is_new { "constructor" } else { "function" };
    let Some(function) = node.child_by_field_name(field) else {
        return;
    };
    let chain = callee_chain(function, src);
    let args = node
        .child_by_field_name("arguments")
        .map_or("", |a| text_of(a, src));
    let row = node.start_position().row;
    for cap in capabilities(&chain, args, is_new) {
        facts.caps.push(CapFact {
            cap,
            line: u32::try_from(row + 1).unwrap_or(u32::MAX),
            snippet: lines.get(row).map(|l| truncate(l.trim(), 160)),
        });
    }
}

fn record_call(
    node: Node<'_>,
    src: &[u8],
    lines: &[&str],
    names: &HashMap<String, String>,
    facts: &mut FileFacts,
) {
    let Some(function) = node.child_by_field_name("function") else {
        return;
    };
    if function.kind() == "super" {
        record_scene_key(node, src, names, facts);
        return;
    }
    let chain = callee_chain(function, src);
    if chain.last() == Some(&"scenario") && chain.len() >= 2 {
        record_scenario(node, src, facts);
        return;
    }
    if record_phaser(node, &chain, src, lines, facts) {
        return;
    }
    // The game's content loader takes the id first (Three.js) or after the scene (Phaser).
    let (kind, loader) = match loader_kind(&chain) {
        Some(kind) => (kind, true),
        None => match runtime_kind(&chain) {
            Some(kind) => (kind, false),
            None => return,
        },
    };
    let args = node.child_by_field_name("arguments");
    let nth = |n: u32| args.and_then(|a| a.named_child(n));
    let Some(first_arg) = nth(0)
        .filter(|a| !loader || string_value(*a, src).is_some())
        .or_else(|| nth(1).filter(|_| loader))
    else {
        return;
    };
    // A literal id, or a glob for one built at run time (matched against definitions later).
    let id = string_value(first_arg, src).unwrap_or_else(|| id_pattern(first_arg, src));
    if id.is_empty() {
        return;
    }
    let row = node.start_position().row;
    facts.refs.push(RefFact {
        kind,
        id,
        from_ref: None,
        line: u32::try_from(row + 1).ok(),
        col: u32::try_from(node.start_position().column + 1).ok(),
        source: RefSource::Code,
        snippet: lines.get(row).map(|l| truncate(l.trim(), 160)),
    });
}

/// What a plain Phaser call does with a key (doc 29): `(defines, kind, argument)`.
/// `this.load.image("dino", …)` defines `texture:dino`; `this.add.image(x, y, "dino")` uses it.
fn phaser_key(chain: &[&str]) -> Option<(bool, &'static str, u32)> {
    let [.., parent, last] = chain else {
        return None;
    };
    Some(match (*parent, *last) {
        (
            "load",
            "image" | "spritesheet" | "atlas" | "multiatlas" | "aseprite" | "svg" | "atlasXML"
            | "unityAtlas" | "bitmapFont" | "texture",
        )
        | ("textures", "addImage" | "addBase64" | "addCanvas" | "addSpriteSheet" | "addAtlas")
        | (_, "generateTexture") => (true, "texture", 0),
        ("load", "audio" | "audioSprite") => (true, "sound", 0),
        ("load", "pack") => (true, "pack", 0),
        (
            "scene",
            "start" | "launch" | "switch" | "run" | "get" | "stop" | "pause" | "resume" | "wake"
            | "sleep" | "isActive" | "bringToTop",
        ) => (false, "scene", 0),
        ("sound", "play" | "add") => (false, "sound", 0),
        ("add" | "make", "image" | "sprite" | "nineslice" | "particles" | "plane") => {
            (false, "texture", 2)
        }
        ("add", "tileSprite") => (false, "texture", 4),
        (_, "setTexture") => (false, "texture", 0),
        _ => return None,
    })
}

/// Records a plain Phaser key definition or use; true when the call was one.
fn record_phaser(
    node: Node<'_>,
    chain: &[&str],
    src: &[u8],
    lines: &[&str],
    facts: &mut FileFacts,
) -> bool {
    let Some((defines, kind, at)) = phaser_key(chain) else {
        return false;
    };
    let Some(arg) = node
        .child_by_field_name("arguments")
        .and_then(|args| args.named_child(at))
    else {
        return true;
    };
    let row = node.start_position().row;
    let line = u32::try_from(row + 1).ok();
    if defines {
        // A pack or a key built at run time may define any key of its kind: a `*` definition.
        let (kinds, id): (&[&'static str], String) = if kind == "pack" {
            (&["texture", "sound"], "*".to_owned())
        } else {
            let id = string_value(arg, src).unwrap_or_else(|| id_pattern(arg, src));
            (std::slice::from_ref(&kind), id)
        };
        for kind in kinds {
            facts.items.push(crate::facts::ItemFact {
                kind,
                id: id.clone(),
                line,
                category: None,
                title: None,
            });
        }
        return true;
    }
    let Some(id) = string_value(arg, src).or_else(|| {
        // `scene.get(this)` and the like aren't keys.
        matches!(arg.kind(), "template_string" | "binary_expression").then(|| id_pattern(arg, src))
    }) else {
        return true;
    };
    if id.is_empty() {
        return true;
    }
    facts.refs.push(RefFact {
        kind,
        id,
        from_ref: None,
        line,
        col: u32::try_from(node.start_position().column + 1).ok(),
        source: RefSource::Key,
        snippet: lines.get(row).map(|l| truncate(l.trim(), 160)),
    });
    true
}

/// `super("Level")`, `super({ key: "Level" })` or `super(Level.KEY)` (a static string in the
/// same file) in a scene class defines `scene:Level`.
fn record_scene_key(
    node: Node<'_>,
    src: &[u8],
    names: &HashMap<String, String>,
    facts: &mut FileFacts,
) {
    let Some(arg) = node
        .child_by_field_name("arguments")
        .and_then(|args| args.named_child(0))
    else {
        return;
    };
    let resolve_key = |v: Node<'_>| {
        string_value(v, src).or_else(|| {
            matches!(v.kind(), "identifier" | "member_expression")
                .then(|| names.get(text_of(v, src)).cloned())
                .flatten()
        })
    };
    let key = if arg.kind() == "object" {
        let mut cursor = arg.walk();
        arg.named_children(&mut cursor)
            .filter(|p| p.kind() == "pair")
            .find(|p| {
                p.child_by_field_name("key")
                    .is_some_and(|k| text_of(k, src).trim_matches(['"', '\'']) == "key")
            })
            .and_then(|p| p.child_by_field_name("value"))
            .and_then(resolve_key)
    } else {
        resolve_key(arg)
    };
    let Some(key) = key.filter(|k| !k.is_empty()) else {
        return;
    };
    facts.items.push(crate::facts::ItemFact {
        kind: "scene",
        id: key,
        line: Some(line_of(node)),
        category: None,
        title: None,
    });
}

/// `mosim.scenario('jump-pit', { name: "Jump over the pit" }, fn)`: a situation the game can jump to,
/// defined in code (doc 18). Its `name` becomes the item's title.
fn record_scenario(node: Node<'_>, src: &[u8], facts: &mut FileFacts) {
    let Some(args) = node.child_by_field_name("arguments") else {
        return;
    };
    let Some(id) = args.named_child(0).and_then(|a| string_value(a, src)) else {
        return;
    };
    if id.is_empty() {
        return;
    }
    let title = args
        .named_child(1)
        .filter(|o| o.kind() == "object")
        .and_then(|o| {
            let mut cursor = o.walk();
            o.named_children(&mut cursor)
                .filter(|p| p.kind() == "pair")
                .find(|p| {
                    p.child_by_field_name("key")
                        .is_some_and(|k| text_of(k, src).trim_matches(['"', '\'']) == "name")
                })
                .and_then(|p| p.child_by_field_name("value"))
                .and_then(|v| string_value(v, src))
        });
    facts.items.push(crate::facts::ItemFact {
        kind: "scenario",
        id,
        line: Some(line_of(node)),
        category: None,
        title,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRC: &str = r#"// Shop popup: opening it and buying gems. More text.
import Phaser from "phaser";
import { economy } from "../systems/economy";

export class ShopScene extends Phaser.Scene {
  open() {
    this.mosim.ui.open('shop', { title: "Shop" });
    this.mosim.moment(`chest.open`, { at: this.chest });
    this.mosim.sound("ui.tap");
    m.scene.load('frost-1');
    const p = this.mosim.catalog.product('gems_100');
    const eco = this.mosim.economy;
    this.mosim.economy.reward('level.complete', { level }); economy.cost("sword.upgrade");
    this.mosim.economy.curve('player-xp').at(3); eco.tune('enemy.hp', 100); d3.curve('linear');
    // this.mosim.moment('commented.out')
    console.log("moment('not-a-call')");
    this.mosim.moment(`dynamic.${x}`);
    other.open('nope'); this.scene.start('Game');
  }
}
export function buy(): void {}
export const PRICE = 1, TAX = 2;
export type Id = string;
export { economy as eco };
"#;

    #[test]
    fn finds_runtime_calls_exports_imports_and_role() {
        let facts = analyze(Lang::TypeScript, SRC);
        assert_eq!(
            facts.role.as_deref(),
            Some("Shop popup: opening it and buying gems")
        );
        assert_eq!(facts.imports, ["phaser", "../systems/economy"]);
        let refs: Vec<_> = facts
            .refs
            .iter()
            .map(|r| format!("{}:{}@{}", r.kind, r.id, r.line.unwrap()))
            .collect();
        assert_eq!(
            refs,
            [
                "ui:shop@7",
                "moment:chest.open@8",
                "sound:ui.tap@9",
                "scene:frost-1@10",
                "product:gems_100@11",
                "source:level.complete@13",
                "sink:sword.upgrade@13",
                "curve:player-xp@14",
                "moment:dynamic.*@17",
                "scene:Game@18"
            ]
        );
        let pattern = |code: &str| {
            let facts = analyze(Lang::TypeScript, code);
            facts.refs.first().map(|r| r.id.clone()).unwrap_or_default()
        };
        assert_eq!(pattern("m.moment('hit.' + kind + '.big');"), "hit.*.big");
        assert_eq!(pattern("m.sound(`${bus}.${name}`);"), "*.*");
        assert_eq!(pattern("m.ui.open(screen);"), "*");
        assert_eq!(pattern("m.moment(`a.${f({ x: 1 })}`);"), "a.*");
        assert_eq!(
            facts.refs[0].snippet.as_deref(),
            Some("this.mosim.ui.open('shop', { title: \"Shop\" });")
        );
        let symbols: Vec<_> = facts
            .symbols
            .iter()
            .map(|s| format!("{} {}", s.kind, s.name))
            .collect();
        assert_eq!(
            symbols,
            [
                "class ShopScene",
                "function buy",
                "const PRICE",
                "const TAX",
                "type Id",
                "reexport eco"
            ]
        );
    }

    #[test]
    fn scenario_files_and_parse_errors() {
        assert_eq!(
            scenario_id(".mosim/scenarios/fights/boss.scenario.ts").as_deref(),
            Some("boss")
        );
        assert_eq!(
            scenario_id(".mosim/scenarios/boss.scenario.js").as_deref(),
            Some("boss")
        );
        // The game's own code never holds Scenarios.
        assert_eq!(scenario_id("src/scenarios/boss.scenario.ts"), None);
        assert_eq!(scenario_id(".mosim/scenarios/shared/start.ts"), None);
        assert_eq!(scenario_id(".mosim/scenarios/.scenario.ts"), None);
        assert_eq!(
            scenario_group(".mosim/scenarios/fights/boss.scenario.ts").as_deref(),
            Some("fights")
        );
        assert_eq!(scenario_group(".mosim/scenarios/boss.scenario.ts"), None);
        let facts = analyze_file(
            ".mosim/scenarios/fights/boss.scenario.ts",
            Lang::TypeScript,
            "export const name = \"Boss fight, full health\";\nexport function run(game) {}\n",
        );
        let item = facts.items.iter().find(|i| i.kind == "scenario").unwrap();
        assert_eq!(item.id, "boss");
        assert_eq!(item.title.as_deref(), Some("Boss fight, full health"));
        assert_eq!(item.category.as_deref(), Some("fights"));
        // Chapters: one jump point per moment, each a Scenario of its own.
        let facts = analyze_file(
            ".mosim/scenarios/fights/boss.scenario.ts",
            Lang::TypeScript,
            "export const name = \"Boss fight\";\nexport async function run(game) {}\n\
             export const chapters = {\n  \"first-slam\": { name: \"First slam\", run: async () => {} },\n\
             \x20 finale: { async run() {} },\n  \"bad key\": { run() {} },\n} satisfies Record<string, unknown>;\n",
        );
        let found: Vec<_> = facts
            .items
            .iter()
            .filter(|i| i.kind == "scenario")
            .map(|i| (i.id.as_str(), i.title.as_deref(), i.category.as_deref()))
            .collect();
        assert_eq!(
            found,
            [
                ("boss", Some("Boss fight"), Some("fights")),
                ("boss.first-slam", Some("First slam"), Some("fights")),
                ("boss.finale", Some("finale"), Some("fights")),
            ]
        );
        // What the user can change: what it starts with, and events that fire while it runs.
        let meta = scenario_meta(
            Lang::TypeScript,
            "export const inputs = { hp: { type: \"number\", default: 100 } };\n\
             export const events = {\n  \"loot-drop\": { name: \"Drop a loot box\", inputs: { count: { type: \"number\", default: 1 } }, run() {} },\n\
             \x20 angry: { run() {} },\n};\nexport function run() {}\n",
        );
        assert_eq!(meta.inputs.unwrap()["hp"]["default"], 100);
        assert_eq!(meta.events.len(), 2);
        assert_eq!(meta.events[0].0, "loot-drop");
        assert_eq!(meta.events[0].1.as_deref(), Some("Drop a loot box"));
        assert_eq!(meta.events[0].2.as_ref().unwrap()["count"]["default"], 1);
        assert_eq!(
            (meta.events[1].0.as_str(), meta.events[1].1.as_deref()),
            ("angry", None)
        );
        assert_eq!(
            scene_file_id("src/scenes/forest.scene.ts").as_deref(),
            Some("forest")
        );
        assert_eq!(scene_file_id("src/scenes/GameScene.ts"), None);
        let facts = analyze_file(
            "src/scenes/forest.scene.ts",
            Lang::TypeScript,
            "export const name = \"Forest\";\nexport function create(scene) { return {}; }\n",
        );
        let item = facts.items.iter().find(|i| i.kind == "scene").unwrap();
        assert_eq!(
            (item.id.as_str(), item.title.as_deref()),
            ("forest", Some("Forest"))
        );
        let broken = analyze(Lang::TypeScript, "const a = 1;\nfunction run( {\n");
        assert!(broken.parse_error.is_some());
    }
}
