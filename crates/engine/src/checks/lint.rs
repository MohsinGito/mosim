//! Static UI lint: every screen × state × device, from the screen files alone (0 tokens). A
//! screen is the game's own `<id>.screen.json` (doc 30) or, in a game on the runtime, the content
//! folder's `ui/<id>.layout.json` with its `.states.json`.
//!
//! It checks what can be decided without rendering: known styles, slices, components and
//! colours, and states and their bindings (references that resolve to nothing).
//!
//! Geometry comes from the runtime's own layout engine when `node` is available
//! (`runtime_lint`): stacks and `repeat` on every device, exactly as the game lays them out.

use std::collections::{BTreeMap, HashMap, HashSet};

use mosim_project::devices::{Device, resolve_devices};
use mosim_project::{Design, Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::runtime_lint::{self, RuntimeIssue};
use super::{Issue, Severity};

const MAX_DEPTH: usize = 8;

/// Lint results for one layout.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LayoutLint {
    pub id: String,
    pub path: String,
    pub states: Vec<String>,
    pub issues: Vec<Issue>,
}

impl LayoutLint {
    #[must_use]
    pub fn errors(&self) -> usize {
        self.issues
            .iter()
            .filter(|i| i.severity == Severity::Error)
            .count()
    }

    #[must_use]
    pub fn warnings(&self) -> usize {
        self.issues
            .iter()
            .filter(|i| i.severity == Severity::Warning)
            .count()
    }
}

/// The kit and devices a layout is linted against.
#[derive(Debug, Clone)]
pub struct LintContext {
    tokens: Value,
    slices: HashSet<String>,
    components: HashMap<String, Value>,
    actors: HashSet<String>,
    design: Design,
    devices: Vec<Device>,
    /// Every screen: id → project-relative path.
    screens: BTreeMap<String, String>,
}

impl LintContext {
    /// Reads the theme, actors and screens: the game's own files, then the content folder's.
    #[must_use]
    pub fn load(project: &Project) -> Self {
        use crate::content_files as files;
        use mosim_project::content::ContentKind;
        let owned = files::owned(project);
        // The split kit files over the one-file theme, slices included.
        let tokens = files::kit_in(project, &owned).tokens;
        let slices: HashSet<String> = tokens
            .get("slices")
            .and_then(Value::as_object)
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default();
        let actor_files = files::list_in(project, &owned, ContentKind::Actor);
        // A screen places any actor the game has; the content folder keeps the ones screens
        // share in `kit/components`.
        let mut components = HashMap::new();
        for (id, path) in files::list_in(project, &owned, ContentKind::Component)
            .into_iter()
            .chain(
                actor_files
                    .iter()
                    .filter(|(_, p)| files::is_owned(project, p))
                    .map(|(i, p)| (i.clone(), p.clone())),
            )
        {
            let value = files::read(project, &path);
            if !value.is_null() {
                components.entry(id).or_insert(value);
            }
        }
        let actors = actor_files.into_keys().collect();
        let screens = files::list_in(project, &owned, ContentKind::Layout);
        Self {
            tokens,
            slices,
            components,
            actors,
            design: project.config.design,
            devices: resolve_devices(&project.config.devices),
            screens,
        }
    }

    fn style(&self, name: &str) -> Option<&Value> {
        self.tokens.get("text")?.get(name)
    }

    fn color_known(&self, name: &str) -> bool {
        self.tokens.get("color").and_then(|c| c.get(name)).is_some()
    }
}

/// Lints every screen, sorted by id.
#[must_use]
pub fn lint_all(project: &Project) -> Vec<LayoutLint> {
    let ctx = LintContext::load(project);
    let ids: Vec<String> = ctx.screens.keys().cloned().collect();
    lint_with(project, &ctx, &ids)
}

/// Lints one layout by id.
#[must_use]
pub fn lint_layout(project: &Project, id: &str) -> LayoutLint {
    lint_layouts(project, &[id])
        .pop()
        .expect("one result per layout")
}

/// Lints these layouts, in order, with one run of the runtime's layout engine for all of them.
#[must_use]
pub fn lint_layouts<S: AsRef<str>>(project: &Project, ids: &[S]) -> Vec<LayoutLint> {
    lint_with(project, &LintContext::load(project), ids)
}

fn lint_with<S: AsRef<str>>(project: &Project, ctx: &LintContext, ids: &[S]) -> Vec<LayoutLint> {
    let mut out: Vec<_> = ids
        .iter()
        .map(|id| lint_layout_with(project, ctx, id.as_ref()))
        .collect();
    merge_runtime(project, ctx, &mut out);
    out
}

/// Whether the game has a screen with this id.
#[must_use]
pub fn has_screen(project: &Project, id: &str) -> bool {
    crate::content_files::find(project, mosim_project::content::ContentKind::Layout, id).is_some()
}

/// Adds the runtime layout engine's issues (every layout × state × device) to `out`.
fn merge_runtime(project: &Project, ctx: &LintContext, out: &mut [LayoutLint]) {
    let mut layouts = Map::new();
    let mut states = Map::new();
    for lint in out.iter() {
        let Some(path) = ctx.screens.get(&lint.id) else {
            continue;
        };
        let Ok(mut layout) = fsutil::read_json::<Value>(&project.root().join(path)) else {
            continue;
        };
        if let Some(obj) = layout.as_object_mut() {
            obj.remove("states");
        }
        layouts.insert(lint.id.clone(), layout);
        if let (Some(s), _) = crate::content_files::screen_states(project, path) {
            states.insert(lint.id.clone(), Value::Object(s));
        }
    }
    if layouts.is_empty() {
        return;
    }
    let input = serde_json::json!({
        "design": ctx.design,
        "tokens": ctx.tokens,
        "components": ctx.components,
        "layouts": layouts,
        "states": states,
        "devices": ctx.devices,
    });
    let Some(found) = runtime_lint::run(&input) else {
        return;
    };
    let devices: Vec<&str> = ctx.devices.iter().map(|d| d.id.as_str()).collect();
    for lint in out.iter_mut().filter(|l| layouts.contains_key(&l.id)) {
        let states: Vec<&str> = if lint.states.is_empty() {
            vec!["default"]
        } else {
            lint.states.iter().map(String::as_str).collect()
        };
        let mine: Vec<&RuntimeIssue> = found.iter().filter(|i| i.layout == lint.id).collect();
        let issues = collapse(&mine, &states, &devices)
            .into_iter()
            .map(|(i, state, device)| Issue {
                severity: i.severity.into(),
                code: i.code.clone(),
                message: i.message.clone(),
                path: Some(lint.path.clone()),
                line: None,
                r#ref: Some(match &state {
                    Some(s) => format!("ui:{}@{s}", lint.id),
                    None => format!("ui:{}", lint.id),
                }),
                device,
                state,
                node: Some(i.node.clone()),
            });
        lint.issues.extend(issues);
        lint.issues
            .sort_by_key(|i| (i.severity, i.node.clone(), i.code.clone()));
    }
}

/// Groups issues that read the same (code, node, message) and drops the state and/or device when
/// the issue holds in every state and/or on every device, so one finding isn't listed 15 times.
fn collapse<'a>(
    issues: &[&'a RuntimeIssue],
    states: &[&str],
    devices: &[&str],
) -> Vec<(&'a RuntimeIssue, Option<String>, Option<String>)> {
    let mut groups: Vec<(&RuntimeIssue, HashSet<(&str, &str)>)> = Vec::new();
    for &issue in issues {
        let pair = (issue.state.as_str(), issue.device.as_str());
        let group = groups.iter_mut().find(|(first, _)| {
            first.code == issue.code && first.node == issue.node && first.message == issue.message
        });
        match group {
            Some((_, pairs)) => {
                pairs.insert(pair);
            }
            None => groups.push((issue, HashSet::from([pair]))),
        }
    }
    let mut out = Vec::new();
    for (issue, pairs) in groups {
        let seen_states: Vec<&str> = states
            .iter()
            .copied()
            .filter(|s| pairs.iter().any(|p| p.0 == *s))
            .collect();
        let seen_devices: Vec<&str> = devices
            .iter()
            .copied()
            .filter(|d| pairs.iter().any(|p| p.1 == *d))
            .collect();
        let every_device = |s: &str| devices.iter().all(|d| pairs.contains(&(s, *d)));
        let every_state = |d: &str| states.iter().all(|s| pairs.contains(&(*s, d)));
        let own = |s: &str| Some(s.to_owned());
        if devices.len() > 1 && seen_states.iter().all(|s| every_device(s)) {
            if states.len() > 1 && seen_states.len() == states.len() {
                out.push((issue, None, None));
            } else {
                out.extend(seen_states.iter().map(|s| (issue, own(s), None)));
            }
        } else if states.len() > 1 && seen_devices.iter().all(|d| every_state(d)) {
            out.extend(seen_devices.iter().map(|d| (issue, None, own(d))));
        } else {
            for s in &seen_states {
                for d in seen_devices.iter().filter(|d| pairs.contains(&(*s, **d))) {
                    out.push((issue, own(s), own(d)));
                }
            }
        }
    }
    out
}

fn issue(severity: Severity, code: &str, message: String, path: &str) -> Issue {
    Issue {
        severity,
        code: code.to_owned(),
        message,
        path: Some(path.to_owned()),
        ..Issue::default()
    }
}

/// A screen's states with every `@repeat` expanded; bad repeats become issues.
fn load_states(
    map: Option<&Map<String, Value>>,
    id: &str,
    rel: &str,
    issues: &mut Vec<Issue>,
) -> Vec<(String, Value)> {
    let Some(map) = map else {
        return Vec::new();
    };
    let (expanded, errors) = mosim_project::states::expand(map);
    for err in errors {
        issues.push(Issue {
            r#ref: Some(format!("ui:{id}")),
            state: Some(err.state.clone()),
            ..issue(
                Severity::Error,
                "states.bad-repeat",
                format!("{}.{}: {}", err.state, err.at, err.message),
                rel,
            )
        });
    }
    expanded.into_iter().collect()
}

fn lint_layout_with(project: &Project, ctx: &LintContext, id: &str) -> LayoutLint {
    let rel = ctx
        .screens
        .get(id)
        .cloned()
        .unwrap_or_else(|| format!("{}/ui/{id}.layout.json", project.config.content));
    let mut out = LayoutLint {
        id: id.to_owned(),
        path: rel.clone(),
        states: Vec::new(),
        issues: Vec::new(),
    };
    let layout = match fsutil::read_json::<Value>(&project.root().join(&rel)) {
        Ok(v) => v,
        Err(err) => {
            out.issues.push(issue(
                Severity::Error,
                "layout.unreadable",
                err.to_string(),
                &rel,
            ));
            return out;
        }
    };
    let (state_map, states_rel) = crate::content_files::screen_states(project, &rel);
    let states = load_states(state_map.as_ref(), id, &states_rel, &mut out.issues);
    out.states = states.iter().map(|(n, _)| n.clone()).collect();

    let Some(root) = layout.get("root") else {
        out.issues.push(issue(
            Severity::Error,
            "layout.no-root",
            "screen has no root node".into(),
            &rel,
        ));
        return out;
    };
    let empty = (String::from("default"), Value::Object(Map::new()));
    let runs: Vec<&(String, Value)> = if states.is_empty() {
        vec![&empty]
    } else {
        states.iter().collect()
    };
    let mut seen = HashSet::new();
    for (state_name, state) in runs {
        let mut walk = Walk {
            ctx,
            layout: id,
            path: &rel,
            state_name,
            state,
            issues: &mut out.issues,
            seen: &mut seen,
        };
        let frame = Frame {
            width: ctx.design.width,
            height: ctx.design.height,
            props: Map::new(),
            trail: String::new(),
            depth: 0,
            visible: true,
        };
        walk.node(root, &frame);
    }
    out.issues
        .sort_by_key(|i| (i.severity, i.node.clone(), i.code.clone()));
    out
}

struct Frame {
    width: f64,
    height: f64,
    /// Props of the component instance being expanded.
    props: Map<String, Value>,
    trail: String,
    depth: usize,
    visible: bool,
}

struct Walk<'a> {
    ctx: &'a LintContext,
    layout: &'a str,
    path: &'a str,
    state_name: &'a str,
    state: &'a Value,
    issues: &'a mut Vec<Issue>,
    seen: &'a mut HashSet<(String, String, Option<String>, Option<String>)>,
}

impl Walk<'_> {
    fn push(
        &mut self,
        severity: Severity,
        code: &str,
        node: &str,
        message: String,
        device: Option<&str>,
        per_state: bool,
    ) {
        let state = per_state.then(|| self.state_name.to_owned());
        let key = (
            code.to_owned(),
            node.to_owned(),
            device.map(str::to_owned),
            state.clone(),
        );
        if !self.seen.insert(key) {
            return;
        }
        self.issues.push(Issue {
            severity,
            code: code.to_owned(),
            message,
            path: Some(self.path.to_owned()),
            line: None,
            r#ref: Some(match &state {
                Some(s) => format!("ui:{}@{s}", self.layout),
                None => format!("ui:{}", self.layout),
            }),
            device: device.map(str::to_owned),
            state,
            node: Some(node.to_owned()),
        });
    }

    /// Resolves `@path` against the component props first, then the state.
    fn resolve<'v>(&'v self, value: &'v Value, frame: &'v Frame) -> Option<&'v Value> {
        let Some(key) = value.as_str().and_then(|s| s.strip_prefix('@')) else {
            return Some(value);
        };
        let first = key.split('.').next().unwrap_or(key);
        if let Some(prop) = frame.props.get(first) {
            return if prop.as_str().is_some_and(|s| s.starts_with('@')) {
                lookup(
                    self.state,
                    prop.as_str().unwrap_or_default().trim_start_matches('@'),
                )
            } else {
                Some(prop)
            };
        }
        lookup(self.state, key)
    }

    fn node(&mut self, node: &Value, frame: &Frame) {
        if frame.depth > MAX_DEPTH {
            return;
        }
        let name = node.get("name").and_then(Value::as_str).unwrap_or("node");
        let trail = if frame.trail.is_empty() {
            name.to_owned()
        } else {
            format!("{}/{name}", frame.trail)
        };
        let (width, height) = rect_size(node.get("rect"), frame.width, frame.height);
        let visible = frame.visible
            && match node.get("visible") {
                Some(v) => self.resolve(v, frame).is_none_or(truthy),
                None => true,
            };

        self.bindings(node, frame, &trail);
        self.refs(node, &trail);
        let kind = node.get("type").and_then(Value::as_str).unwrap_or_default();
        if kind == "text" {
            self.text(node, &trail);
        }

        if let Some(component) = node
            .get("actor")
            .and_then(Value::as_str)
            .and_then(|p| p.strip_prefix("kit/"))
            .and_then(|id| self.ctx.components.get(id))
        {
            let mut props = Map::new();
            if let Some(Value::Object(declared)) = component.get("props") {
                for (k, decl) in declared {
                    if let Some(default) = decl.get("default") {
                        props.insert(k.clone(), default.clone());
                    }
                }
            }
            if let Some(Value::Object(given)) = node.get("props") {
                for (k, v) in given {
                    let resolved = self.resolve(v, frame).cloned().unwrap_or_else(|| v.clone());
                    props.insert(k.clone(), resolved);
                }
            }
            if let Some(root) = component.get("root") {
                let (cw, ch) =
                    if node.pointer("/rect/size").is_some() || is_stretch(node.get("rect")) {
                        (width, height)
                    } else {
                        rect_size(root.get("rect"), frame.width, frame.height)
                    };
                let inner = Frame {
                    width: cw,
                    height: ch,
                    props,
                    trail: trail.clone(),
                    depth: frame.depth + 1,
                    visible,
                };
                // The component root fills the instance.
                let mut root = root.clone();
                if let Some(obj) = root.as_object_mut() {
                    obj.insert("rect".into(), serde_json::json!({ "anchor": "stretch" }));
                }
                self.node(&root, &inner);
            }
        }

        let child_frame = Frame {
            width,
            height,
            props: frame.props.clone(),
            trail,
            depth: frame.depth + 1,
            visible,
        };
        for child in node
            .get("children")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            self.node(child, &child_frame);
        }
    }

    fn refs(&mut self, node: &Value, trail: &str) {
        if let Some(slice) = node.get("slice").and_then(Value::as_str) {
            if !self.ctx.slices.contains(slice) {
                self.push(
                    Severity::Error,
                    "ref.unknown-slice",
                    trail,
                    format!("slice {slice:?} is not in the kit"),
                    None,
                    false,
                );
            }
        }
        let actors = [node.get("actor"), node.pointer("/repeat/actor")];
        for actor in actors.into_iter().flatten().filter_map(Value::as_str) {
            let known = match actor.strip_prefix("kit/") {
                Some(c) => self.ctx.components.contains_key(c),
                None => self.ctx.actors.contains(actor),
            };
            if !known {
                self.push(
                    Severity::Error,
                    "ref.unknown-actor",
                    trail,
                    format!("actor {actor:?} does not exist"),
                    None,
                    false,
                );
            }
        }
        for key in ["color", "fill", "stroke", "strokeColor", "tint"] {
            if let Some(color) = node.get(key).and_then(Value::as_str) {
                if !color.starts_with('#')
                    && !color.starts_with('@')
                    && !self.ctx.color_known(color)
                {
                    self.push(
                        Severity::Warning,
                        "ref.unknown-color",
                        trail,
                        format!("{key} {color:?} is not a colour token"),
                        None,
                        false,
                    );
                }
            }
        }
    }

    fn bindings(&mut self, node: &Value, frame: &Frame, trail: &str) {
        let check = |this: &mut Self, value: &Value, what: &str| {
            let Some(key) = value.as_str().and_then(|s| s.strip_prefix('@')) else {
                return;
            };
            if key.starts_with("repeat(") {
                return;
            }
            if this.resolve(value, frame).is_none() {
                this.push(
                    Severity::Warning,
                    "state.missing-key",
                    trail,
                    format!(
                        "{what} binds @{key}, but state `{}` has no `{key}`",
                        this.state_name
                    ),
                    None,
                    true,
                );
            }
        };
        if frame.props.is_empty() {
            if let Some(text) = node.get("text") {
                check(self, text, "text");
            }
            if let Some(each) = node.pointer("/repeat/each") {
                check(self, each, "repeat");
            }
        }
    }

    /// A text node's `style` has to name a token style.
    fn text(&mut self, node: &Value, trail: &str) {
        if let Some(name) = node.get("style").and_then(Value::as_str)
            && self.ctx.style(name).is_none()
        {
            self.push(
                Severity::Error,
                "text.unknown-style",
                trail,
                format!("style {name:?} is not in tokens.text"),
                None,
                false,
            );
        }
    }
}

fn lookup<'v>(state: &'v Value, path: &str) -> Option<&'v Value> {
    path.split('.').try_fold(state, |v, key| match v {
        Value::Array(list) => key.parse::<usize>().ok().and_then(|i| list.get(i)),
        _ => v.get(key),
    })
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(_) => true,
    }
}

fn anchor_span(rect: Option<&Value>) -> (bool, bool) {
    match rect.and_then(|r| r.get("anchor")) {
        Some(Value::String(a)) => match a.as_str() {
            "stretch" => (true, true),
            s if s.starts_with("stretch-x") => (true, false),
            s if s.starts_with("stretch-y") => (false, true),
            _ => (false, false),
        },
        Some(Value::Array(v)) if v.len() == 4 => {
            let n = |i: usize| v[i].as_f64().unwrap_or(0.0);
            (
                (n(2) - n(0)).abs() > f64::EPSILON,
                (n(3) - n(1)).abs() > f64::EPSILON,
            )
        }
        _ => (false, false),
    }
}

fn is_stretch(rect: Option<&Value>) -> bool {
    let (x, y) = anchor_span(rect);
    x || y
}

/// The size of a node's rect in design pixels inside a parent of `pw`×`ph`.
fn rect_size(rect: Option<&Value>, pw: f64, ph: f64) -> (f64, f64) {
    let (stretch_x, stretch_y) = anchor_span(rect);
    let num = |ptr: &str| rect.and_then(|r| r.pointer(ptr)).and_then(Value::as_f64);
    let inset = |i: usize| num(&format!("/inset/{i}")).unwrap_or(0.0);
    let fraction = |a: usize, b: usize, whole: f64| match rect.and_then(|r| r.get("anchor")) {
        Some(Value::Array(v)) if v.len() == 4 => {
            whole * (v[b].as_f64().unwrap_or(1.0) - v[a].as_f64().unwrap_or(0.0))
        }
        _ => whole,
    };
    let mut w = if stretch_x {
        fraction(0, 2, pw) - inset(1) - inset(3)
    } else {
        num("/size/0").unwrap_or(pw)
    };
    let mut h = if stretch_y {
        fraction(1, 3, ph) - inset(0) - inset(2)
    } else {
        num("/size/1").unwrap_or(ph)
    };
    if let Some(max) = num("/maxSize/0") {
        w = w.min(max);
    }
    if let Some(max) = num("/maxSize/1") {
        h = h.min(max);
    }
    if let Some(min) = num("/minSize/0") {
        w = w.max(min);
    }
    if let Some(min) = num("/minSize/1") {
        h = h.max(min);
    }
    (w.max(0.0), h.max(0.0))
}
