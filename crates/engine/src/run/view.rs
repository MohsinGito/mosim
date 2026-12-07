//! View specs (doc 09): the small JSON a section's pages are made of, rendered by Mosim's own
//! widgets. `views/<id>.json` under a section folder.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// One page of a section.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ViewSpec {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// Rows of `type:widget` cells (`stat:gems-in`), laid out left to right.
    #[serde(default)]
    pub layout: Vec<Vec<String>>,
    #[serde(default)]
    pub widgets: BTreeMap<String, Widget>,
    /// Seconds before the view's data is fetched again (overrides the section's).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<u32>,
}

/// The widget list (the whole list).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum WidgetType {
    Stat,
    Chart,
    Table,
    List,
    Form,
    Timeline,
    Text,
    Action,
}

impl WidgetType {
    pub const ALL: [Self; 8] = [
        Self::Stat,
        Self::Chart,
        Self::Table,
        Self::List,
        Self::Form,
        Self::Timeline,
        Self::Text,
        Self::Action,
    ];

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stat => "stat",
            Self::Chart => "chart",
            Self::Table => "table",
            Self::List => "list",
            Self::Form => "form",
            Self::Timeline => "timeline",
            Self::Text => "text",
            Self::Action => "action",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.as_str() == s)
    }

    /// What a data function must return for this widget, for `mosim ops check`.
    #[must_use]
    pub fn expects(self) -> &'static str {
        match self {
            Self::Stat => "a number, or { value, delta?, spark?: number[] }",
            Self::Chart => "an array of rows with the x key and numeric y keys",
            Self::Table => "an array of row objects",
            Self::List => "an array of { title, sub?, badge?, image? }",
            Self::Timeline => "an array of { title, start, end? }",
            Self::Text => "a markdown string",
            Self::Form => "an object of field values",
            Self::Action => "a preview: a string, or { summary, changes? }",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ChartKind {
    Line,
    Bar,
    Area,
}

/// How a number or value is shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ValueFormat {
    Int,
    Number,
    Money,
    Percent,
    Duration,
    Date,
    Text,
}

/// A table column: a key, or a key with a label and format.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
#[ts(export)]
pub enum Column {
    Key(String),
    Full {
        key: String,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[ts(optional)]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        format: Option<ValueFormat>,
    },
}

impl Column {
    #[must_use]
    pub fn key(&self) -> &str {
        match self {
            Self::Key(k) | Self::Full { key: k, .. } => k,
        }
    }
}

/// One widget. Which fields matter depends on `type`; the data comes from `fn` (an adapter
/// function), else `file` (+ `pointer`), else the widget itself (`text`, `value`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Widget {
    #[serde(rename = "type")]
    pub kind: WidgetType,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Adapter function, dotted for nested exports (`economy.gemsIn`).
    #[ts(optional)]
    #[serde(rename = "fn", default, skip_serializing_if = "Option::is_none")]
    pub func: Option<String>,
    /// Passed to `fn` as its argument object.
    #[ts(optional, type = "Record<string, unknown>")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Value>,
    /// A project file to read (and, for `form`, to edit) instead of calling a function.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// JSON pointer into `file` (`/events`).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer: Option<String>,
    /// Seconds before the data is fetched again.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<u32>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<ValueFormat>,
    /// `chart`: line, bar or area.
    #[ts(optional)]
    #[serde(rename = "kind", default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<ChartKind>,
    /// `chart`: the x key.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<String>,
    /// `chart`: the y keys, one series each.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub y: Vec<String>,
    /// `table`: the columns (default: the first row's keys).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub columns: Vec<Column>,
    /// `table`: action functions offered on each row (called with `{ row }`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub row_actions: Vec<String>,
    /// `list` / `timeline`: item field names when they differ (`{ "title": "name" }`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub fields: BTreeMap<String, String>,
    /// `form`: a JSON Schema (inline or a project path). Default for `.mosim/content/ops/<id>.json`:
    /// the `<id>.schema.json` beside it.
    #[ts(optional, type = "Record<string, unknown> | string")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema: Option<Value>,
    /// `text`: markdown.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// `action`: what the confirm step says.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm: Option<String>,
}

/// A static problem in a view spec (layout and widget refs, data sources).
#[must_use]
pub fn problems(view: &ViewSpec, file_id: &str) -> Vec<String> {
    let mut out = Vec::new();
    if view.id != file_id {
        out.push(format!(
            "id {:?} does not match the file name ({file_id:?})",
            view.id
        ));
    }
    let mut placed = std::collections::BTreeSet::new();
    for (r, row) in view.layout.iter().enumerate() {
        for cell in row {
            let (kind, name) = cell.split_once(':').unwrap_or(("", cell.as_str()));
            placed.insert(name);
            match (WidgetType::parse(kind), view.widgets.get(name)) {
                (_, None) => out.push(format!("layout row {r}: no widget {name:?}")),
                (None, Some(_)) => out.push(format!(
                    "layout row {r}: {cell:?} must be <type>:<widget>, e.g. stat:{name}"
                )),
                (Some(t), Some(w)) if t != w.kind => out.push(format!(
                    "layout row {r}: {name:?} is a {}, not a {}",
                    w.kind.as_str(),
                    t.as_str()
                )),
                _ => {}
            }
        }
    }
    for (name, w) in &view.widgets {
        if !placed.contains(name.as_str()) {
            out.push(format!("widget {name:?} is not in the layout"));
        }
        let has_data = w.func.is_some() || w.file.is_some();
        match w.kind {
            WidgetType::Text if !has_data && w.text.is_none() => {
                out.push(format!("text {name:?} needs `text`, `fn` or `file`"));
            }
            WidgetType::Action if w.func.is_none() => {
                out.push(format!("action {name:?} needs `fn`"));
            }
            WidgetType::Form if w.file.is_none() && w.func.is_none() => {
                out.push(format!(
                    "form {name:?} needs `file` (a config to edit) or `fn` (an action to submit to)"
                ));
            }
            WidgetType::Chart if w.x.is_none() || w.y.is_empty() => {
                out.push(format!("chart {name:?} needs `x` and `y`"));
            }
            WidgetType::Stat
            | WidgetType::Chart
            | WidgetType::Table
            | WidgetType::List
            | WidgetType::Timeline
                if !has_data =>
            {
                out.push(format!("{} {name:?} needs `fn` or `file`", w.kind.as_str()));
            }
            _ => {}
        }
    }
    out
}

/// The functions a view calls (`fn` and row actions), with the widget that calls them.
#[must_use]
pub fn functions(view: &ViewSpec) -> Vec<(String, &str, &Widget, bool)> {
    let mut out = Vec::new();
    for (name, w) in &view.widgets {
        if let Some(f) = &w.func {
            let is_action = matches!(w.kind, WidgetType::Action | WidgetType::Form);
            out.push((name.clone(), f.as_str(), w, is_action));
        }
        for action in &w.row_actions {
            out.push((name.clone(), action.as_str(), w, true));
        }
    }
    out
}

/// Checks a function's result against what its widget shows. `None` when it fits.
#[must_use]
pub fn shape_problem(widget: &Widget, value: &Value) -> Option<String> {
    let rows = || value.as_array().map(Vec::as_slice);
    let wrong = || Some(format!("expected {}", widget.kind.expects()));
    match widget.kind {
        WidgetType::Stat => {
            let ok = value.is_number()
                || value
                    .get("value")
                    .is_some_and(|v| v.is_number() || v.is_null());
            if ok { None } else { wrong() }
        }
        WidgetType::Text => value
            .is_string()
            .then_some(())
            .map_or_else(wrong, |()| None),
        WidgetType::Chart => {
            let rows = rows()?;
            let x = widget.x.as_deref().unwrap_or("x");
            rows.iter().find_map(|row| {
                if row.get(x).is_none() {
                    return Some(format!("a row has no {x:?}"));
                }
                widget.y.iter().find_map(|y| {
                    (!row.get(y).is_some_and(Value::is_number))
                        .then(|| format!("a row's {y:?} is not a number"))
                })
            })
        }
        WidgetType::Table | WidgetType::List | WidgetType::Timeline => {
            let Some(rows) = rows() else {
                return wrong();
            };
            if rows.iter().any(|r| !r.is_object()) {
                return Some("every row must be an object".into());
            }
            let need: Vec<String> = match widget.kind {
                WidgetType::List => vec![field(widget, "title")],
                WidgetType::Timeline => vec![field(widget, "title"), field(widget, "start")],
                _ => Vec::new(),
            };
            rows.iter().find_map(|row| {
                need.iter()
                    .find(|k| row.get(k.as_str()).is_none())
                    .map(|k| format!("a row has no {k:?}"))
            })
        }
        WidgetType::Form | WidgetType::Action => None,
    }
}

/// The item field a `list`/`timeline` reads for `name`.
#[must_use]
pub fn field(widget: &Widget, name: &str) -> String {
    widget
        .fields
        .get(name)
        .cloned()
        .unwrap_or_else(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(json: Value) -> ViewSpec {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn parses_the_doc_example_and_checks_refs() {
        let v = view(serde_json::json!({
            "id": "economy", "title": "Economy today",
            "layout": [["stat:gems-in", "chart:gems-in"], ["table:top"], ["stat:ghost"]],
            "widgets": {
                "gems-in": { "type": "stat", "label": "Gems earned", "fn": "economy.gemsIn", "format": "int" },
                "top": { "type": "table", "fn": "economy.top", "columns": ["player", { "key": "spent", "format": "money" }],
                         "rowActions": ["players.grant"] },
                "orphan": { "type": "text", "text": "hi" }
            }
        }));
        let p = problems(&v, "economy");
        assert!(
            p.iter().any(|m| m.contains("is a stat, not a chart")),
            "{p:?}"
        );
        assert!(p.iter().any(|m| m.contains("no widget \"ghost\"")), "{p:?}");
        assert!(
            p.iter()
                .any(|m| m.contains("\"orphan\" is not in the layout")),
            "{p:?}"
        );
        assert_eq!(p.len(), 3, "{p:?}");
        let fns: Vec<_> = functions(&v).into_iter().map(|f| (f.1, f.3)).collect();
        assert!(fns.contains(&("players.grant", true)));
        assert!(fns.contains(&("economy.gemsIn", false)));
        assert_eq!(v.widgets["top"].columns[1].key(), "spent");
    }
}
