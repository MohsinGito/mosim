//! Edit sites (plan doc 25 Part B): places in game code where a hand edit can safely change a
//! value. A site is the call that made an object (`this.add.image(640, 288, "dino")`,
//! `this.make.image({ … })`, `new Phaser.GameObjects.Image(this, …)`), plus the setters chained on
//! it or called later on its variable (`.setScale(2)`, `dino.setDepth(3)`) and assignments
//! (`dino.x = 640`).
//!
//! Each value is a **literal** (editable), a **constant** (`const JUMP = 300` in the same file,
//! edited at the constant) or **computed** (read-only). Which argument or setter holds a property
//! comes from the runtime's property table ([`CodeMap`]), so Rust never repeats it.
//!
//! Sites are found again from the current text on every edit (by position, then by kind), and an
//! edit only ever replaces a literal's bytes. A result that doesn't parse is refused.
//!
//! Behaviors (doc 25 C3) are sites too: `new Bob(dino, { height: 12 })` is found by its class
//! name ([`Kind::Behavior`]) and its settings are keys of the object argument. The class's
//! `static settings = { … }` is read here as well ([`behaviors`]), so the inspector shows them
//! without running the game.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tree_sitter::{Node, Point, Tree};
use ts_rs::TS;

use crate::code::{Lang, parse};

/// A setter call that sets a property (`setScale(2, 3)` sets `scaleY` from argument 1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SetterRef {
    pub name: String,
    pub arg: u32,
    /// The argument that sets it when `arg` is left out (`setScale(2)` sets both from 0).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared: Option<u32>,
}

/// Where a property's value is written in code: the property table's `code` entry.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct CodeMap {
    /// Position in `this.add.<factory>(…)` (the scene argument of `new X(scene, …)` not counted).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ctor_arg: Option<u32>,
    /// A key inside that argument when it is an object literal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ctor_key: Option<String>,
    /// The key in `this.make.<factory>({ … })`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub setters: Vec<SetterRef>,
    /// A plain assignment: `dino.x = 640`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assign: Option<String>,
}

/// How a property's value is written in code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ValueKind {
    /// A number, string, boolean or `0x…` colour: editable.
    Literal,
    /// A `const` bound to a literal in the same file: editable at the constant.
    Constant,
    /// Anything else: read-only.
    Computed,
    /// Not set at this site (the object keeps its default).
    Absent,
}

/// One property's value at a site, for the inspector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SiteValue {
    pub kind: ValueKind,
    /// The expression as written (`640`, `width / 2`, `JUMP`).
    pub text: String,
    /// The literal's value (for literals and constants).
    #[ts(optional, type = "unknown")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    /// Where it is: `argument 1`, `setScale(…)`, `dino.x =`, `const JUMP`.
    pub at: String,
    /// 1-based line of the value.
    pub line: u32,
    /// Other places that read the same constant.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uses: Option<u32>,
    /// The same argument also sets another property (`setScale(2)` sets x and y).
    pub shared: bool,
}

/// A call that made an object.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EditSite {
    /// 1-based line and column of the call.
    pub line: u32,
    pub col: u32,
    /// `add`, `make` or `new`.
    pub form: String,
    /// `image`, `text`, … (for `new`, the class name: `Image`).
    pub factory: String,
    /// The variable it is stored in (`dino`, `this.dino`), if any.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub var: Option<String>,
    /// The call as written, shortened.
    pub text: String,
}

/// Which calls count as sites.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind<'a> {
    /// Calls that make Phaser objects.
    Object,
    /// `new <class>(target, { … })` for a behavior class.
    Behavior(&'a str),
}

impl<'a> Kind<'a> {
    /// The kind a site was found as (`form` is `behavior` for behaviors).
    #[must_use]
    pub fn of(site: &'a EditSite) -> Self {
        if site.form == "behavior" {
            Self::Behavior(&site.factory)
        } else {
            Self::Object
        }
    }
}

/// Where a behavior's setting is written: the key in the settings object.
#[must_use]
pub fn setting_code(name: &str) -> CodeMap {
    CodeMap {
        ctor_arg: Some(0),
        ctor_key: Some(name.to_owned()),
        ..CodeMap::default()
    }
}

/// One property change to write.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub prop: String,
    pub code: CodeMap,
    pub value: Value,
}

/// What an edit did.
#[derive(Debug, Clone, PartialEq)]
pub struct EditOutcome {
    /// The new file text (unchanged when nothing was written).
    pub text: String,
    /// Properties written.
    pub written: Vec<String>,
    /// Properties not written, with why.
    pub refused: Vec<(String, String)>,
}

// --- finding sites -----------------------------------------------------------------------------

fn text_of<'a>(node: Node<'_>, src: &'a str) -> &'a str {
    &src[node.byte_range()]
}

fn line_of(node: Node<'_>) -> u32 {
    u32::try_from(node.start_position().row + 1).unwrap_or(u32::MAX)
}

fn col_of(node: Node<'_>) -> u32 {
    u32::try_from(node.start_position().column + 1).unwrap_or(u32::MAX)
}

/// `this.add.image` → `["this", "add", "image"]`; empty when the callee isn't a plain chain.
fn chain<'a>(node: Node<'_>, src: &'a str) -> Vec<&'a str> {
    match node.kind() {
        "identifier" | "this" | "property_identifier" => vec![text_of(node, src)],
        "member_expression" => {
            let (Some(object), Some(property)) = (
                node.child_by_field_name("object"),
                node.child_by_field_name("property"),
            ) else {
                return Vec::new();
            };
            let mut out = chain(object, src);
            if out.is_empty() {
                return out;
            }
            out.push(text_of(property, src));
            out
        }
        _ => Vec::new(),
    }
}

/// The Phaser types `new X(scene, …)` is recognised for without a `GameObjects.` prefix.
const PHASER_TYPES: &[&str] = &[
    "Image",
    "Sprite",
    "Text",
    "BitmapText",
    "Container",
    "NineSlice",
    "TileSprite",
    "Rectangle",
    "Ellipse",
];

/// `(form, factory)` when `node` is a call that makes an object (or uses the behavior `kind`
/// names).
fn classify<'a>(node: Node<'_>, src: &'a str, kind: Kind<'_>) -> Option<(&'static str, &'a str)> {
    if let Kind::Behavior(class) = kind {
        if node.kind() != "new_expression" {
            return None;
        }
        let names = chain(node.child_by_field_name("constructor")?, src);
        let last = *names.last()?;
        return (last == class).then_some(("behavior", last));
    }
    match node.kind() {
        "call_expression" => {
            let names = chain(node.child_by_field_name("function")?, src);
            let [.., owner, factory] = names.as_slice() else {
                return None;
            };
            match *owner {
                "add" if *factory != "existing" => Some(("add", factory)),
                "make" => Some(("make", factory)),
                _ => None,
            }
        }
        "new_expression" => {
            let names = chain(node.child_by_field_name("constructor")?, src);
            let last = *names.last()?;
            let phaser = names.contains(&"GameObjects")
                || (names.len() == 1 && PHASER_TYPES.contains(&last));
            phaser.then_some(("new", last))
        }
        _ => None,
    }
}

fn args_of(node: Node<'_>) -> Vec<Node<'_>> {
    let Some(args) = node.child_by_field_name("arguments") else {
        return Vec::new();
    };
    let mut cursor = args.walk();
    args.named_children(&mut cursor)
        .filter(|n| n.kind() != "comment")
        .collect()
}

/// Every node of a kind, depth first.
fn each<'t>(root: Node<'t>, f: &mut impl FnMut(Node<'t>)) {
    f(root);
    let mut cursor = root.walk();
    for child in root.children(&mut cursor) {
        each(child, f);
    }
}

/// A call site as found in the tree.
struct Call<'t> {
    node: Node<'t>,
    form: &'static str,
    factory: String,
    args: Vec<Node<'t>>,
    /// The argument taken off the front: the scene of `new X(scene, …)`, a behavior's target.
    first: Option<Node<'t>>,
    var: Option<String>,
    /// Setters and assignments after the call, in source order.
    later: Vec<Later<'t>>,
    /// Where the call and its chained setters end: a missing setter is added here.
    chain_end: usize,
}

enum Later<'t> {
    Setter(String, Vec<Node<'t>>),
    Assign(String, Node<'t>),
}

fn call_at<'t>(node: Node<'t>, src: &str, kind: Kind<'_>) -> Option<Call<'t>> {
    let (form, factory) = classify(node, src, kind)?;
    let mut args = args_of(node);
    let mut first = None;
    if matches!(form, "new" | "behavior") && !args.is_empty() {
        first = Some(args.remove(0)); // the scene, or the behavior's target
    }
    let mut later = Vec::new();
    // Setters chained on the call: `.setScale(2).setOrigin(0.5, 1)`.
    let mut top = node;
    while let Some(member) = top.parent().filter(|p| p.kind() == "member_expression") {
        if member.child_by_field_name("object") != Some(top) {
            break;
        }
        let Some(call) = member.parent().filter(|p| {
            p.kind() == "call_expression" && p.child_by_field_name("function") == Some(member)
        }) else {
            break;
        };
        let name = member
            .child_by_field_name("property")
            .map(|p| text_of(p, src).to_owned())
            .unwrap_or_default();
        later.push(Later::Setter(name, args_of(call)));
        top = call;
    }
    // The variable it lands in: `const dino = …` or `this.dino = …`.
    let mut var = None;
    let mut statement = None;
    if let Some(parent) = top.parent() {
        match parent.kind() {
            "variable_declarator" if parent.child_by_field_name("value") == Some(top) => {
                var = parent
                    .child_by_field_name("name")
                    .filter(|n| n.kind() == "identifier")
                    .map(|n| text_of(n, src).to_owned());
                statement = parent.parent();
            }
            "assignment_expression" if parent.child_by_field_name("right") == Some(top) => {
                var = parent
                    .child_by_field_name("left")
                    .map(|n| text_of(n, src).to_owned());
                statement = parent.parent();
            }
            _ => {}
        }
    }
    if let (Some(var), Some(statement)) = (var.as_deref(), statement) {
        let mut next = statement.next_named_sibling();
        while let Some(s) = next {
            if s.kind() == "expression_statement" {
                if let Some(expr) = s.named_child(0) {
                    later_uses(expr, var, src, &mut later);
                }
            }
            next = s.next_named_sibling();
        }
    }
    Some(Call {
        node,
        form,
        factory: factory.to_owned(),
        args,
        first,
        var,
        later,
        chain_end: top.end_byte(),
    })
}

/// `dino.setScale(2).setDepth(1)` and `dino.x = 640` on the site's variable.
fn later_uses<'t>(expr: Node<'t>, var: &str, src: &str, out: &mut Vec<Later<'t>>) {
    match expr.kind() {
        "assignment_expression" => {
            let (Some(left), Some(right)) = (
                expr.child_by_field_name("left"),
                expr.child_by_field_name("right"),
            ) else {
                return;
            };
            if left.kind() != "member_expression" {
                return;
            }
            let (Some(object), Some(property)) = (
                left.child_by_field_name("object"),
                left.child_by_field_name("property"),
            ) else {
                return;
            };
            if text_of(object, src) == var {
                out.push(Later::Assign(text_of(property, src).to_owned(), right));
            }
        }
        "call_expression" => {
            // Unwind the chain from the outside in, then keep it in source order.
            let mut calls = Vec::new();
            let mut node = expr;
            loop {
                let Some(member) = node
                    .child_by_field_name("function")
                    .filter(|f| f.kind() == "member_expression")
                else {
                    return;
                };
                let (Some(object), Some(property)) = (
                    member.child_by_field_name("object"),
                    member.child_by_field_name("property"),
                ) else {
                    return;
                };
                calls.push((text_of(property, src).to_owned(), args_of(node)));
                if object.kind() == "call_expression" {
                    node = object;
                    continue;
                }
                if text_of(object, src) != var {
                    return;
                }
                break;
            }
            for (name, args) in calls.into_iter().rev() {
                out.push(Later::Setter(name, args));
            }
        }
        _ => {}
    }
}

/// The byte offset of a 1-based line and column (columns count UTF-16 units, as in stacks).
fn point_at(src: &str, line: u32, col: u32) -> Option<Point> {
    let row = usize::try_from(line.checked_sub(1)?).ok()?;
    let text = src.lines().nth(row)?;
    let want = usize::try_from(col.saturating_sub(1)).ok()?;
    let mut units = 0;
    let mut bytes = text.len();
    for (i, c) in text.char_indices() {
        if units >= want {
            bytes = i;
            break;
        }
        units += c.len_utf16();
    }
    Some(Point::new(row, bytes))
}

fn contains(node: Node<'_>, p: Point) -> bool {
    node.start_position() <= p && p <= node.end_position()
}

/// The site whose call holds `line:col` (the position a stack frame reports).
fn find_call<'t>(
    tree: &'t Tree,
    src: &str,
    line: u32,
    col: u32,
    kind: Kind<'_>,
) -> Option<Call<'t>> {
    let point = point_at(src, line, col)?;
    let mut hits: Vec<Node<'t>> = Vec::new();
    each(tree.root_node(), &mut |n| {
        if matches!(n.kind(), "call_expression" | "new_expression") && contains(n, point) {
            hits.push(n);
        }
    });
    // Innermost first.
    hits.sort_by_key(|n| n.byte_range().len());
    for node in hits {
        if let Some(call) = call_at(node, src, kind) {
            return Some(call);
        }
        // `this.add.existing(img)`: the object was made by `const img = new …` earlier.
        if kind == Kind::Object {
            if let Some(made) = existing_target(node, src) {
                return call_at(made, src, kind);
            }
        }
    }
    None
}

/// For `….add.existing(name)`, the `new` expression `name` was declared with in this file.
fn existing_target<'t>(node: Node<'t>, src: &str) -> Option<Node<'t>> {
    if node.kind() != "call_expression" {
        return None;
    }
    let names = chain(node.child_by_field_name("function")?, src);
    if !names.ends_with(&["add", "existing"]) {
        return None;
    }
    let arg = *args_of(node).first()?;
    if arg.kind() != "identifier" {
        return None;
    }
    let name = text_of(arg, src);
    let mut root = node;
    while let Some(p) = root.parent() {
        root = p;
    }
    let mut found = None;
    each(root, &mut |n| {
        if n.kind() == "variable_declarator"
            && n.start_byte() < node.start_byte()
            && n.child_by_field_name("name")
                .is_some_and(|i| text_of(i, src) == name)
        {
            if let Some(v) = n
                .child_by_field_name("value")
                .filter(|v| v.kind() == "new_expression")
            {
                found = Some(v);
            }
        }
    });
    found
}

fn short(text: &str) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= 80 {
        return flat;
    }
    let mut out: String = flat.chars().take(79).collect();
    out.push('…');
    out
}

fn site_of(call: &Call<'_>, src: &str) -> EditSite {
    EditSite {
        line: line_of(call.node),
        col: col_of(call.node),
        form: call.form.to_owned(),
        factory: call.factory.clone(),
        var: call.var.clone(),
        text: short(text_of(call.node, src)),
    }
}

/// Every object-making call in a file.
#[must_use]
pub fn scan(lang: Lang, src: &str) -> Vec<EditSite> {
    scan_kind(lang, src, Kind::Object)
}

/// Every call of one kind in a file (`Kind::Behavior("Bob")`: every `new Bob(…)`).
#[must_use]
pub fn scan_kind(lang: Lang, src: &str, kind: Kind<'_>) -> Vec<EditSite> {
    let Some(tree) = parse(lang, src) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    each(tree.root_node(), &mut |n| {
        if let Some(call) = call_at(n, src, kind) {
            out.push(site_of(&call, src));
        }
    });
    out
}

// --- values ------------------------------------------------------------------------------------

/// Where a property's value lives at a site.
struct Slot<'t> {
    node: Node<'t>,
    at: String,
    shared: bool,
}

fn object_field<'t>(obj: Node<'t>, key: &str, src: &str) -> Option<Node<'t>> {
    if obj.kind() != "object" {
        return None;
    }
    let mut cursor = obj.walk();
    for pair in obj.named_children(&mut cursor) {
        if pair.kind() != "pair" {
            continue;
        }
        let k = pair.child_by_field_name("key")?;
        let name = text_of(k, src).trim_matches(|c| c == '"' || c == '\'');
        if name == key {
            return pair.child_by_field_name("value");
        }
    }
    None
}

fn slot<'t>(call: &Call<'t>, code: &CodeMap, src: &str) -> Option<Slot<'t>> {
    let mut last = None;
    for l in &call.later {
        match l {
            Later::Setter(name, args) => {
                for s in code.setters.iter().filter(|s| &s.name == name) {
                    let own = usize::try_from(s.arg).ok().and_then(|i| args.get(i));
                    let shared = s
                        .shared
                        .and_then(|i| usize::try_from(i).ok())
                        .and_then(|i| args.get(i));
                    if let Some(&node) = own {
                        last = Some(Slot {
                            node,
                            at: format!("{name}(…)"),
                            shared: false,
                        });
                    } else if let Some(&node) = shared {
                        last = Some(Slot {
                            node,
                            at: format!("{name}(…)"),
                            shared: true,
                        });
                    }
                }
            }
            Later::Assign(prop, node) => {
                if code.assign.as_deref() == Some(prop.as_str()) {
                    let var = call.var.as_deref().unwrap_or("it");
                    last = Some(Slot {
                        node: *node,
                        at: format!("{var}.{prop} ="),
                        shared: false,
                    });
                }
            }
        }
    }
    if last.is_some() {
        return last;
    }
    if call.form == "make" {
        let key = code.config.as_deref()?;
        let node = object_field(*call.args.first()?, key, src)?;
        return Some(Slot {
            node,
            at: format!("{{ {key} }}"),
            shared: false,
        });
    }
    let i = usize::try_from(code.ctor_arg?).ok()?;
    let arg = *call.args.get(i)?;
    if let Some(key) = code.ctor_key.as_deref() {
        let node = object_field(arg, key, src)?;
        return Some(Slot {
            node,
            at: format!("argument {} {{ {key} }}", i + 1),
            shared: false,
        });
    }
    Some(Slot {
        node: arg,
        at: format!("argument {}", i + 1),
        shared: false,
    })
}

fn number_value(raw: &str) -> Option<f64> {
    let clean = raw.replace('_', "");
    let lower = clean.to_ascii_lowercase();
    let radix = |p: &str, r: u32| {
        u64::from_str_radix(&lower[p.len()..], r).ok().map(|v| {
            #[allow(clippy::cast_precision_loss)]
            let f = v as f64;
            f
        })
    };
    if lower.starts_with("0x") {
        radix("0x", 16)
    } else if lower.starts_with("0o") {
        radix("0o", 8)
    } else if lower.starts_with("0b") {
        radix("0b", 2)
    } else {
        clean.trim_end_matches('n').parse::<f64>().ok()
    }
}

fn unquote(raw: &str) -> Option<String> {
    let inner = raw.get(1..raw.len().checked_sub(1)?)?;
    let mut out = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next()? {
            'n' => out.push('\n'),
            't' => out.push('\t'),
            'r' => out.push('\r'),
            '0' => out.push('\0'),
            other => out.push(other),
        }
    }
    Some(out)
}

/// The value of a literal node, if it is one.
fn literal(node: Node<'_>, src: &str) -> Option<Value> {
    let raw = text_of(node, src);
    match node.kind() {
        "number" => number_value(raw).and_then(|v| serde_json::Number::from_f64(v).map(json_num)),
        "unary_expression" => {
            let op = node.child_by_field_name("operator")?;
            let arg = node.child_by_field_name("argument")?;
            if arg.kind() != "number" {
                return None;
            }
            let v = number_value(text_of(arg, src))?;
            let v = match text_of(op, src) {
                "-" => -v,
                "+" => v,
                _ => return None,
            };
            serde_json::Number::from_f64(v).map(json_num)
        }
        "string" => unquote(raw).map(Value::String),
        "template_string" => {
            let mut cursor = node.walk();
            if node
                .named_children(&mut cursor)
                .any(|c| c.kind() == "template_substitution")
            {
                return None;
            }
            unquote(raw).map(Value::String)
        }
        "true" => Some(Value::Bool(true)),
        "false" => Some(Value::Bool(false)),
        _ => None,
    }
}

/// A literal written out as JSON: numbers, strings, booleans, and objects and arrays of them.
/// Anything else (a call, a variable) is left out.
pub(crate) fn json_literal(node: Node<'_>, src: &str) -> Option<Value> {
    let mut node = node;
    // `{ … } as const`, `{ … } satisfies …`, `( … )`.
    while matches!(
        node.kind(),
        "as_expression" | "satisfies_expression" | "parenthesized_expression"
    ) {
        node = node.named_child(0)?;
    }
    let mut cursor = node.walk();
    match node.kind() {
        "object" => {
            let mut out = serde_json::Map::new();
            for pair in node.named_children(&mut cursor) {
                let key = pair.child_by_field_name("key");
                let value = pair.child_by_field_name("value");
                if let (Some(key), Some(value)) = (key, value) {
                    let key = match key.kind() {
                        "string" => unquote(text_of(key, src)),
                        _ => Some(text_of(key, src).to_owned()),
                    };
                    if let (Some(k), Some(v)) = (key, json_literal(value, src)) {
                        out.insert(k, v);
                    }
                }
            }
            Some(Value::Object(out))
        }
        "array" => Some(Value::Array(
            node.named_children(&mut cursor)
                .filter_map(|n| json_literal(n, src))
                .collect(),
        )),
        _ => literal(node, src),
    }
}

/// Whole numbers as JSON integers (`640`, not `640.0`).
fn json_num(n: serde_json::Number) -> Value {
    match n.as_f64() {
        #[allow(clippy::cast_possible_truncation)]
        Some(f) if f.fract() == 0.0 && f.abs() < 9e15 => Value::from(f as i64),
        _ => Value::Number(n),
    }
}

/// A `const` bound to a literal: its literal node and how many other places read it.
fn constant<'t>(ident: Node<'t>, src: &str) -> Option<(Node<'t>, u32)> {
    let name = text_of(ident, src);
    let mut root = ident;
    while let Some(p) = root.parent() {
        root = p;
    }
    let mut decls = 0;
    let mut value = None;
    let mut reads = 0u32;
    each(root, &mut |n| match n.kind() {
        "variable_declarator" => {
            if n.child_by_field_name("name")
                .is_some_and(|i| text_of(i, src) == name)
            {
                decls += 1;
                let is_const = n
                    .parent()
                    .and_then(|d| d.child(0))
                    .is_some_and(|k| k.kind() == "const");
                value = n
                    .child_by_field_name("value")
                    .filter(|v| is_const && literal(*v, src).is_some());
            }
        }
        "required_parameter" | "optional_parameter" | "formal_parameters" => {
            if n.kind() != "formal_parameters"
                && n.child_by_field_name("pattern")
                    .is_some_and(|p| text_of(p, src) == name)
            {
                decls += 1;
            }
        }
        "identifier" | "shorthand_property_identifier" if text_of(n, src) == name => {
            reads += 1;
        }
        _ => {}
    });
    // The declaration's own name is one of the identifiers.
    (decls == 1).then_some(())?;
    Some((value?, reads.saturating_sub(1)))
}

fn describe(slot: &Slot<'_>, src: &str) -> SiteValue {
    let node = slot.node;
    let base = |kind, value, at: String, line, uses| SiteValue {
        kind,
        text: short(text_of(node, src)),
        value,
        at,
        line,
        uses,
        shared: slot.shared,
    };
    if let Some(v) = literal(node, src) {
        return base(
            ValueKind::Literal,
            Some(v),
            slot.at.clone(),
            line_of(node),
            None,
        );
    }
    if node.kind() == "identifier" {
        if let Some((lit, uses)) = constant(node, src) {
            return base(
                ValueKind::Constant,
                literal(lit, src),
                format!("const {}", text_of(node, src)),
                line_of(lit),
                Some(uses),
            );
        }
    }
    base(
        ValueKind::Computed,
        None,
        slot.at.clone(),
        line_of(node),
        None,
    )
}

/// A site found at `line:col`, with each requested property's value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SiteInfo {
    pub site: EditSite,
    pub props: BTreeMap<String, SiteValue>,
}

/// The site at `line:col` and how each property in `props` is written there.
#[must_use]
pub fn describe_site(
    lang: Lang,
    src: &str,
    line: u32,
    col: u32,
    props: &BTreeMap<String, CodeMap>,
) -> Option<SiteInfo> {
    describe_kind(lang, src, line, col, props, Kind::Object)
}

/// [`describe_site`] for a call of any kind (a behavior: `props` are its settings).
#[must_use]
pub fn describe_kind(
    lang: Lang,
    src: &str,
    line: u32,
    col: u32,
    props: &BTreeMap<String, CodeMap>,
    kind: Kind<'_>,
) -> Option<SiteInfo> {
    let tree = parse(lang, src)?;
    let call = find_call(&tree, src, line, col, kind)?;
    let props = props
        .iter()
        .map(|(name, code)| {
            let value = slot(&call, code, src).map_or_else(
                || SiteValue {
                    kind: ValueKind::Absent,
                    text: String::new(),
                    value: None,
                    at: String::new(),
                    line: line_of(call.node),
                    uses: None,
                    shared: false,
                },
                |s| describe(&s, src),
            );
            (name.clone(), value)
        })
        .collect();
    Some(SiteInfo {
        site: site_of(&call, src),
        props,
    })
}

/// Finds a site again after the file changed (lines added above it, the call reformatted): the
/// call at `line:col` when it is still the same kind of call, else the nearest call of the same
/// form, factory and variable. `None` when no such call is left; nothing is guessed across
/// variables.
#[must_use]
pub fn locate(lang: Lang, src: &str, line: u32, col: u32, was: &EditSite) -> Option<(u32, u32)> {
    let tree = parse(lang, src)?;
    let kind = Kind::of(was);
    let same = |s: &EditSite| s.form == was.form && s.factory == was.factory && s.var == was.var;
    if let Some(call) = find_call(&tree, src, line, col, kind) {
        let here = site_of(&call, src);
        if same(&here) {
            return Some((line, col));
        }
    }
    scan_kind(lang, src, kind)
        .into_iter()
        .filter(same)
        .min_by_key(|s| s.line.abs_diff(was.line))
        .map(|s| (s.line, s.col))
}

// --- writing -----------------------------------------------------------------------------------

/// A number in the style of the literal it replaces (`0x…` stays hex, `.5` stays `.5`).
fn format_number(v: f64, old: &str) -> String {
    let old = old.trim_start_matches(['-', '+']);
    let lower = old.to_ascii_lowercase();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    if lower.starts_with("0x") && v >= 0.0 && v.fract() == 0.0 && v < 1.8e19 {
        let digits = old.len() - 2;
        let hex = format!("{:0digits$x}", v as u64);
        let upper = old[2..].chars().any(|c| c.is_ascii_uppercase());
        return format!(
            "{}{}",
            &old[..2],
            if upper { hex.to_ascii_uppercase() } else { hex }
        );
    }
    #[allow(clippy::cast_possible_truncation)]
    let mut out = if v.fract() == 0.0 && v.abs() < 9e15 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    };
    if old.starts_with('.') {
        if let Some(rest) = out.strip_prefix("0.") {
            out = format!(".{rest}");
        } else if let Some(rest) = out.strip_prefix("-0.") {
            out = format!("-.{rest}");
        }
    }
    out
}

fn format_string(v: &str, old: &str) -> String {
    let quote = old
        .chars()
        .next()
        .filter(|c| matches!(c, '"' | '\'' | '`'))
        .unwrap_or('"');
    let mut out = String::new();
    out.push(quote);
    let mut chars = v.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '$' if quote == '`' && chars.peek() == Some(&'{') => out.push_str("\\$"),
            c if c == quote => {
                out.push('\\');
                out.push(c);
            }
            c => out.push(c),
        }
    }
    out.push(quote);
    out
}

/// The text that writes `value` over the literal `old`.
fn format_value(value: &Value, old: &str) -> Result<String, String> {
    match value {
        Value::Number(n) => n
            .as_f64()
            .filter(|f| f.is_finite())
            .map(|f| format_number(f, old))
            .ok_or_else(|| "not a finite number".to_owned()),
        Value::String(s) => Ok(format_string(s, old)),
        Value::Bool(b) => Ok(b.to_string()),
        _ => Err("only numbers, strings and booleans can be written".to_owned()),
    }
}

/// A setter to chain on a call: argument → (text, prop, the argument it can share).
type SetterArgs = BTreeMap<u32, (String, String, Option<u32>)>;

/// `.setAngle(45).setScale(1.5)` for values the call doesn't set yet; a setter missing an
/// earlier argument is refused instead.
fn chain_setters(
    added: &[(String, SetterArgs)],
    written: &mut Vec<String>,
    refused: &mut Vec<(String, String)>,
) -> String {
    let mut chained = String::new();
    for (name, args) in added {
        let props = || args.values().map(|(_, p, _)| p.clone());
        // Every argument up to the last one is needed (`setScale(x, y)`, not `setScale(, y)`).
        if args
            .keys()
            .copied()
            .ne(0..u32::try_from(args.len()).unwrap_or(u32::MAX))
        {
            for prop in props() {
                refused.push((prop.clone(), format!("{prop} isn't set in this call")));
            }
            continue;
        }
        let mut texts: Vec<&str> = args.values().map(|(t, _, _)| t.as_str()).collect();
        // `setScale(2, 2)` reads as `setScale(2)` when the second can share the first.
        let last = args
            .values()
            .last()
            .map(|(t, _, shared)| (t.as_str(), *shared));
        if let Some((t, Some(from))) = last {
            if texts.len() == 2 && from == 0 && texts[0] == t {
                texts.truncate(1);
            }
        }
        let _ = write!(chained, ".{name}({})", texts.join(", "));
        written.extend(props());
    }
    chained
}

/// Writes literal values at the site at `line:col`. A value the object call doesn't set yet gets
/// its setter chained on the call (`.setAngle(30)`); computed values are refused with a reason. Errs when the site can't be found or the result wouldn't parse.
///
/// # Errors
/// The site isn't in the text any more, or the edited text doesn't parse.
pub fn edit(
    lang: Lang,
    src: &str,
    line: u32,
    col: u32,
    changes: &[Change],
) -> Result<EditOutcome, String> {
    edit_kind(lang, src, line, col, changes, Kind::Object)
}

/// [`edit`] for a call of any kind.
///
/// # Errors
/// The site isn't in the text any more, or the edited text doesn't parse.
pub fn edit_kind(
    lang: Lang,
    src: &str,
    line: u32,
    col: u32,
    changes: &[Change],
    kind: Kind<'_>,
) -> Result<EditOutcome, String> {
    let tree = parse(lang, src).ok_or("the file doesn't parse")?;
    let call = find_call(&tree, src, line, col, kind).ok_or_else(|| missing_call(line, kind))?;
    let mut refused = Vec::new();
    let mut written = Vec::new();
    // (start, end, text, prop)
    let mut writes: Vec<(usize, usize, String, String)> = Vec::new();
    let mut added: Vec<(String, SetterArgs)> = Vec::new();
    for change in changes {
        let Some(slot) = slot(&call, &change.code, src) else {
            if let (Kind::Object, Some(setter)) = (kind, change.code.setters.first()) {
                match format_value(&change.value, "0") {
                    Ok(text) => {
                        let at = if let Some(i) = added.iter().position(|(n, _)| n == &setter.name)
                        {
                            i
                        } else {
                            added.push((setter.name.clone(), BTreeMap::new()));
                            added.len() - 1
                        };
                        added[at]
                            .1
                            .insert(setter.arg, (text, change.prop.clone(), setter.shared));
                    }
                    Err(e) => refused.push((change.prop.clone(), e)),
                }
                continue;
            }
            refused.push((
                change.prop.clone(),
                format!("{} isn't set in this call", change.prop),
            ));
            continue;
        };
        let info = describe(&slot, src);
        let target = match info.kind {
            ValueKind::Literal => slot.node,
            ValueKind::Constant => {
                let Some((lit, _)) = constant(slot.node, src) else {
                    continue;
                };
                lit
            }
            ValueKind::Computed | ValueKind::Absent => {
                refused.push((
                    change.prop.clone(),
                    format!("{} is computed here ({})", change.prop, info.text),
                ));
                continue;
            }
        };
        let text = match format_value(&change.value, text_of(target, src)) {
            Ok(t) => t,
            Err(e) => {
                refused.push((change.prop.clone(), e));
                continue;
            }
        };
        let range = target.byte_range();
        if let Some(other) = writes
            .iter()
            .find(|w| w.0 == range.start && w.1 == range.end)
        {
            if other.2 == text {
                written.push(change.prop.clone());
            } else {
                refused.push((
                    change.prop.clone(),
                    format!(
                        "{} shares {} with {}",
                        change.prop,
                        text_of(target, src),
                        other.3
                    ),
                ));
            }
            continue;
        }
        writes.push((range.start, range.end, text, change.prop.clone()));
        written.push(change.prop.clone());
    }
    let chained = chain_setters(&added, &mut written, &mut refused);
    if !chained.is_empty() {
        writes.push((call.chain_end, call.chain_end, chained, String::new()));
    }
    writes.sort_by_key(|w| std::cmp::Reverse(w.0));
    let mut out = src.to_owned();
    for (start, end, text, _) in &writes {
        out.replace_range(*start..*end, text);
    }
    if !writes.is_empty() {
        let had_errors = tree.root_node().has_error();
        let reparsed = parse(lang, &out).ok_or("the edited file doesn't parse")?;
        if reparsed.root_node().has_error() && !had_errors {
            return Err("the edit would break the file; nothing was written".to_owned());
        }
    }
    Ok(EditOutcome {
        text: out,
        written,
        refused,
    })
}

fn missing_call(line: u32, kind: Kind<'_>) -> String {
    match kind {
        Kind::Object => format!("no object-making call at line {line} any more"),
        Kind::Behavior(class) => format!("no `new {class}(…)` at line {line} any more"),
    }
}

// --- rewriting a value -------------------------------------------------------------------------

/// What the user turns a value into ("Make it a number", "Make it a config").
#[derive(Debug, Clone, PartialEq)]
pub enum Rewrite {
    /// A literal holding this value.
    Number(Value),
    /// A config knob. With `loader` (the import path of the game's own content loader, doc 30),
    /// `content.config("<id>").<path>`, importing `content` when the file doesn't yet; without,
    /// `<scene>.mosim.config.use("<id>").<path>` for a game on `@mosim/runtime` (the scene
    /// expression is found from the call).
    Config {
        id: String,
        path: Vec<String>,
        loader: Option<String>,
    },
}

/// What a rewrite did.
#[derive(Debug, Clone, PartialEq)]
pub struct Rewritten {
    pub text: String,
    /// The expression that was there before.
    pub was: String,
    /// The expression written.
    pub wrote: String,
}

fn is_ident(s: &str) -> bool {
    let mut chars = s.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

/// The expression for the scene a call runs in: `this` in `this.add.image`, `scene` in
/// `scene.physics.add.sprite`, the first argument of `new Phaser.GameObjects.Image(scene, …)`,
/// `dino.scene` for a behavior on `dino`.
fn scene_expr(call: &Call<'_>, src: &str) -> Option<String> {
    match call.form {
        "add" | "make" => {
            let callee = call.node.child_by_field_name("function")?;
            let names = chain(callee, src);
            let at = names.iter().rposition(|n| *n == "add" || *n == "make")?;
            let mut owner = &names[..at];
            if owner.last() == Some(&"physics") {
                owner = &owner[..owner.len() - 1];
            }
            (!owner.is_empty()).then(|| owner.join("."))
        }
        "new" => call.first.map(|n| text_of(n, src).to_owned()),
        "behavior" => {
            let target = text_of(call.first?, src);
            let plain = target.split('.').all(|p| is_ident(p) || p == "this");
            Some(if plain {
                format!("{target}.scene")
            } else {
                format!("({target}).scene")
            })
        }
        _ => None,
    }
}

/// `this.mosim.config.use("level").dino.x`, or `content.config("level").dino.x` from the game's
/// own loader (non-identifier keys as `["…"]`).
fn config_expr(scene: Option<&str>, id: &str, path: &[String]) -> String {
    let mut out = match scene {
        Some(scene) => format!("{scene}.mosim.config.use({})", format_string(id, "\"")),
        None => format!("content.config({})", format_string(id, "\"")),
    };
    for seg in path {
        if is_ident(seg) {
            out.push('.');
            out.push_str(seg);
        } else if seg.parse::<usize>().is_ok() {
            let _ = write!(out, "[{seg}]");
        } else {
            let _ = write!(out, "[{}]", format_string(seg, "\""));
        }
    }
    out
}

/// Replaces the expression that sets one property at a site ("Make it a number" turns a
/// computed value into a literal; "Make it a config" points the value at a config knob). A
/// constant is rewritten where it is used, not at its declaration (other uses keep it).
///
/// # Errors
/// The site or the value isn't there, or the result wouldn't parse.
pub fn rewrite(
    lang: Lang,
    src: &str,
    line: u32,
    col: u32,
    code: &CodeMap,
    to: &Rewrite,
    kind: Kind<'_>,
) -> Result<Rewritten, String> {
    let tree = parse(lang, src).ok_or("the file doesn't parse")?;
    let call = find_call(&tree, src, line, col, kind).ok_or_else(|| missing_call(line, kind))?;
    let slot = slot(&call, code, src).ok_or("that value isn't set in this call")?;
    if slot.shared {
        return Err(format!(
            "{} also sets another value; split it first",
            text_of(slot.node, src)
        ));
    }
    let was = text_of(slot.node, src).to_owned();
    let wrote = match to {
        Rewrite::Number(v) => format_value(v, "")?,
        Rewrite::Config {
            id,
            path,
            loader: Some(_),
        } => config_expr(None, id, path),
        Rewrite::Config {
            id,
            path,
            loader: None,
        } => {
            let scene =
                scene_expr(&call, src).ok_or("Mosim can't tell which scene this call runs in")?;
            config_expr(Some(&scene), id, path)
        }
    };
    let mut text = src.to_owned();
    text.replace_range(slot.node.byte_range(), &wrote);
    if let Rewrite::Config {
        loader: Some(from), ..
    } = to
    {
        text = with_content_import(&text, from);
    }
    let had_errors = tree.root_node().has_error();
    let reparsed = parse(lang, &text).ok_or("the edited file doesn't parse")?;
    if reparsed.root_node().has_error() && !had_errors {
        return Err("the edit would break the file; nothing was written".to_owned());
    }
    Ok(Rewritten { text, was, wrote })
}

/// `text` importing `content` from the game's loader, unless something already brings in a
/// `content`. The import goes after the file's last import.
fn with_content_import(text: &str, from: &str) -> String {
    // Whole import statements, as (start, end) byte offsets (they may span lines).
    let mut imports = Vec::new();
    let mut open: Option<usize> = None;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim();
        if open.is_none() && trimmed.starts_with("import ") {
            open = Some(at);
        }
        if let Some(start) = open
            && (trimmed.contains(" from ") || trimmed.contains("from\"") || trimmed.ends_with(';'))
            && !trimmed.ends_with('{')
            && !trimmed.ends_with(',')
        {
            imports.push((start, at + line.len()));
            open = None;
        }
        at += line.len();
    }
    let brings_content = imports.iter().any(|&(a, b)| {
        let stmt = &text[a..b];
        stmt.split_once('{')
            .and_then(|(_, rest)| rest.split_once('}'))
            .is_some_and(|(names, _)| {
                names
                    .split(',')
                    .any(|n| n.trim().trim_start_matches("type ").trim() == "content")
            })
    });
    if brings_content {
        return text.to_owned();
    }
    let line = format!("import {{ content }} from {};\n", format_string(from, "\""));
    let last = imports.last().map_or(0, |&(_, end)| end);
    let mut out = text.to_owned();
    out.insert_str(last, &line);
    out
}

// --- behaviors (doc 25 C3) ---------------------------------------------------------------------

/// One entry of a behavior's `static settings`, as written (literal fields only).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SettingDef {
    pub name: String,
    /// `number`, `string`, `boolean` or `color`.
    #[serde(rename = "type")]
    pub kind: String,
    #[ts(optional, type = "unknown")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    /// `now`, `rebuild` or `restart` (default `now`).
    pub applies: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc: Option<String>,
    /// The scenario that shows it (doc 18).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scenario: Option<String>,
    /// Moments it fires.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub moments: Vec<String>,
}

/// A behavior class: `class Bob extends Behavior<…> { static settings = { … } }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BehaviorDef {
    pub class: String,
    pub line: u32,
    pub settings: Vec<SettingDef>,
}

impl SettingDef {
    /// Why `value` can't be this setting's value, if it can't.
    #[must_use]
    pub fn reject(&self, value: &Value) -> Option<String> {
        let ok = match self.kind.as_str() {
            "number" | "color" => value.is_number(),
            "boolean" => value.is_boolean(),
            "string" => value.is_string(),
            _ => true,
        };
        if !ok {
            return Some(format!("{} takes a {}", self.name, self.kind));
        }
        let v = value.as_f64()?;
        if let Some(min) = self.min.filter(|m| v < *m) {
            return Some(format!("{} is at least {min}", self.name));
        }
        if let Some(max) = self.max.filter(|m| v > *m) {
            return Some(format!("{} is at most {max}", self.name));
        }
        None
    }
}

/// A literal, or an array or object of literals, as JSON.
fn literal_json(node: Node<'_>, src: &str) -> Option<Value> {
    if let Some(v) = literal(node, src) {
        return Some(v);
    }
    let mut cursor = node.walk();
    match node.kind() {
        "array" => node
            .named_children(&mut cursor)
            .filter(|c| c.kind() != "comment")
            .map(|c| literal_json(c, src))
            .collect::<Option<Vec<_>>>()
            .map(Value::Array),
        "object" => {
            let mut out = serde_json::Map::new();
            for pair in node.named_children(&mut cursor) {
                if pair.kind() != "pair" {
                    continue;
                }
                let key = text_of(pair.child_by_field_name("key")?, src)
                    .trim_matches(|c| c == '"' || c == '\'');
                if let Some(v) = pair
                    .child_by_field_name("value")
                    .and_then(|v| literal_json(v, src))
                {
                    out.insert(key.to_owned(), v);
                }
            }
            Some(Value::Object(out))
        }
        "as_expression" | "satisfies_expression" | "parenthesized_expression" => {
            literal_json(node.named_child(0)?, src)
        }
        _ => None,
    }
}

/// `Behavior` or `Behavior<…>` after `extends`.
fn extends_behavior(class: Node<'_>, src: &str) -> bool {
    let mut cursor = class.walk();
    class
        .named_children(&mut cursor)
        .find(|c| c.kind() == "class_heritage")
        .is_some_and(|h| {
            let text = text_of(h, src).trim_start();
            let rest = text.strip_prefix("extends").unwrap_or(text).trim_start();
            rest.strip_prefix("Behavior").is_some_and(|after| {
                after
                    .chars()
                    .next()
                    .is_none_or(|c| c == '<' || c == '{' || c.is_whitespace())
            })
        })
}

fn setting(name: &str, value: &Value) -> SettingDef {
    let get_num = |k: &str| value.get(k).and_then(Value::as_f64);
    let get_str = |k: &str| value.get(k).and_then(Value::as_str).map(str::to_owned);
    let default = value.get("default").cloned();
    let kind = get_str("type").unwrap_or_else(|| {
        match &default {
            Some(Value::Bool(_)) => "boolean",
            Some(Value::String(_)) => "string",
            _ => "number",
        }
        .to_owned()
    });
    SettingDef {
        name: name.to_owned(),
        kind,
        default,
        min: get_num("min"),
        max: get_num("max"),
        step: get_num("step"),
        applies: get_str("applies").unwrap_or_else(|| "now".to_owned()),
        doc: get_str("doc"),
        scenario: get_str("scenario"),
        moments: value
            .get("moments")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|m| m.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
    }
}

/// Every behavior class in a file and its `static settings`.
#[must_use]
pub fn behaviors(lang: Lang, src: &str) -> Vec<BehaviorDef> {
    let Some(tree) = parse(lang, src) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    each(tree.root_node(), &mut |n| {
        if !matches!(
            n.kind(),
            "class_declaration" | "class" | "abstract_class_declaration"
        ) || !extends_behavior(n, src)
        {
            return;
        }
        let Some(name) = n.child_by_field_name("name") else {
            return;
        };
        let mut settings = Vec::new();
        if let Some(body) = n.child_by_field_name("body") {
            let mut cursor = body.walk();
            for field in body.named_children(&mut cursor) {
                if !matches!(field.kind(), "public_field_definition" | "field_definition")
                    || !text_of(field, src).trim_start().starts_with("static")
                {
                    continue;
                }
                let key = field
                    .child_by_field_name("name")
                    .or_else(|| field.child_by_field_name("property"));
                if key.is_none_or(|k| text_of(k, src) != "settings") {
                    continue;
                }
                let Some(Value::Object(map)) = field
                    .child_by_field_name("value")
                    .and_then(|v| literal_json(v, src))
                else {
                    continue;
                };
                settings = map.iter().map(|(k, v)| setting(k, v)).collect();
            }
        }
        out.push(BehaviorDef {
            class: text_of(name, src).to_owned(),
            line: line_of(n),
            settings,
        });
    });
    out
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn map(json: Value) -> CodeMap {
        serde_json::from_value(json).unwrap()
    }

    fn x() -> CodeMap {
        map(json!({ "ctorArg": 0, "config": "x",
            "setters": [{ "name": "setX", "arg": 0 }, { "name": "setPosition", "arg": 0 }],
            "assign": "x" }))
    }

    fn y() -> CodeMap {
        map(json!({ "ctorArg": 1, "config": "y",
            "setters": [{ "name": "setY", "arg": 0 }, { "name": "setPosition", "arg": 1, "shared": 0 }],
            "assign": "y" }))
    }

    fn change(prop: &str, code: CodeMap, value: Value) -> Change {
        Change {
            prop: prop.to_owned(),
            code,
            value,
        }
    }

    #[test]
    fn locates_a_site_after_lines_move() {
        let src = "function a(s) {\n  const dino = s.add.image(640, 288, \"dino\");\n  const coin = s.add.image(1, 2, \"coin\");\n}\n";
        let tree_site = |text: &str, line: u32| {
            scan(Lang::TypeScript, text)
                .into_iter()
                .find(|s| s.line == line)
                .unwrap()
        };
        let dino = tree_site(src, 2);
        let moved = src.replace(
            "function a(s) {\n",
            "function a(s) {\n  // a comment\n  // two\n",
        );
        assert_eq!(
            locate(Lang::TypeScript, &moved, 2, dino.col, &dino),
            Some((4, dino.col))
        );
        // The same line still holds the call: kept as reported.
        assert_eq!(
            locate(Lang::TypeScript, src, 2, dino.col + 6, &dino),
            Some((2, dino.col + 6))
        );
        // Gone: not guessed from another variable.
        let gone = src.replace("const dino = s.add.image(640, 288, \"dino\");", "");
        assert_eq!(locate(Lang::TypeScript, &gone, 2, dino.col, &dino), None);
    }

    #[test]
    fn refuses_computed_and_shared_conflicts() {
        let src =
            "function f(s, w) {\n  s.add.rectangle(w / 2, 10, 4, 4, 0xFF00aa).setPosition(5);\n}\n";
        let out = edit(
            Lang::JavaScript,
            src,
            2,
            9,
            &[
                change("x", x(), json!(7)),
                change("y", y(), json!(9)),
                change(
                    "fillColor",
                    map(json!({ "ctorArg": 4 })),
                    json!(0x0011_22ff),
                ),
            ],
        )
        .unwrap();
        assert_eq!(out.written, vec!["x", "fillColor"]);
        assert_eq!(out.refused[0].0, "y");
        assert!(out.refused[0].1.contains("shares 5 with x"));
        assert!(out.text.contains("setPosition(7)"));
        assert!(out.text.contains("0x1122FF"));

        let computed = "function f(s, w) {\n  s.add.image(w / 2, 1, 'a');\n}\n";
        let out = edit(
            Lang::JavaScript,
            computed,
            2,
            9,
            &[change("x", x(), json!(3))],
        )
        .unwrap();
        assert_eq!(out.written, Vec::<String>::new());
        assert_eq!(out.text, computed);
        assert!(out.refused[0].1.contains("computed here (w / 2)"));

        assert!(edit(Lang::JavaScript, computed, 1, 1, &[]).is_err());
    }

    #[test]
    fn utf16_columns() {
        let src = "const s = \"é😀\"; this.add.image(1, 2, 'a');\n";
        // `this` is at UTF-16 column 18 (the emoji is 2 units, 4 bytes).
        let out = edit(Lang::JavaScript, src, 1, 18, &[change("x", x(), json!(5))]).unwrap();
        assert!(out.text.contains("image(5, 2"));
    }

    const BOB: &str = r#"
import { Behavior } from "@mosim/runtime/phaser";
export class Bob extends Behavior<Phaser.GameObjects.Image> {
  static settings = {
    height: { type: "number", default: 10, min: 0, max: 100, applies: "now", doc: "Bob height in px" },
    speed: { type: "number", default: 1, min: 0.1, max: 5, scenario: "bob-pit", moments: ["bob.top"] },
    label: { default: "hi" },
  };
  update(time: number) {}
}
class Plain { static settings = { a: { default: 1 } }; }
export function make(scene: Phaser.Scene, w: number) {
  const dino = scene.add.image(w / 2, 288, "dino");
  new Bob(dino, { height: 12, speed: w / 100 });
}
"#;

    #[test]
    fn edits_behavior_settings() {
        let line = 14;
        let col = u32::try_from(BOB.lines().nth(13).unwrap().find("new").unwrap() + 1).unwrap();
        let kind = Kind::Behavior("Bob");
        let mut props = BTreeMap::new();
        props.insert("height".to_owned(), setting_code("height"));
        props.insert("speed".to_owned(), setting_code("speed"));
        let info = describe_kind(Lang::TypeScript, BOB, line, col, &props, kind).unwrap();
        assert_eq!(info.site.form, "behavior");
        assert_eq!(info.props["height"].value, Some(json!(12)));
        assert_eq!(info.props["speed"].kind, ValueKind::Computed);
        // Not an object site.
        assert!(describe_site(Lang::TypeScript, BOB, line, col, &props).is_none());
        let out = edit_kind(
            Lang::TypeScript,
            BOB,
            line,
            col,
            &[Change {
                prop: "height".into(),
                code: setting_code("height"),
                value: json!(20),
            }],
            kind,
        )
        .unwrap();
        assert!(out.text.contains("new Bob(dino, { height: 20,"));
        assert_eq!(
            locate(Lang::TypeScript, &format!("\n{BOB}"), line, col, &info.site),
            Some((line + 1, col))
        );
    }
}
