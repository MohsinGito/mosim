//! The readable transcript the Agents tab and the dock show, built from `events.jsonl` with the
//! session's harness: the brief, messages, tool calls collapsed to one line (with their result
//! and an inline diff for edits), and Mosim's own notes (build, status).

use std::path::{Path, PathBuf};

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::harness::{self, AgentEvent, Harness};
use super::{LogCursor, SessionRecord, Usage, load, read_log_since};
use crate::error::Result;

/// An edit shown inline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Diff {
    pub path: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum Entry {
    /// What the agent was told: the stable blocks and the first message.
    Brief {
        at: f64,
        system: String,
        message: String,
    },
    /// The user's words (replies, comments).
    User { at: f64, text: String },
    /// The agent's words.
    Text { at: f64, text: String },
    /// A tool call, one line, with its result once it came.
    Tool {
        at: f64,
        id: String,
        name: String,
        summary: String,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        diff: Option<Diff>,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        ok: Option<bool>,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        output: Option<String>,
    },
    /// Mosim's own events: build, budget, status.
    Mosim { at: f64, tone: String, text: String },
    /// A paid call made for the session (a sound, a video), with what it cost.
    Spend {
        at: f64,
        source: String,
        usd: f64,
        estimated: bool,
        detail: String,
    },
    /// A turn ended.
    Turn {
        at: f64,
        cost: Option<f64>,
        usage: Usage,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
}

/// A session with its transcript (topic `project/<id>/session/<sid>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionView {
    pub record: SessionRecord,
    pub entries: Vec<Entry>,
    /// Turns that can be undone (have file snapshots).
    pub undo_turns: Vec<u32>,
}

fn s<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or("")
}

fn short_path(p: &str) -> String {
    let parts: Vec<&str> = p.split(['/', '\\']).filter(|x| !x.is_empty()).collect();
    if parts.len() <= 3 {
        parts.join("/")
    } else {
        format!("…/{}", parts[parts.len() - 3..].join("/"))
    }
}

/// One line for a tool call.
#[must_use]
pub fn summarize(name: &str, input: &Value) -> String {
    let first_line = |t: &str| harness::clip(t.lines().next().unwrap_or(""), 120);
    match name {
        "Read" => format!("read {}", short_path(s(input, "file_path"))),
        "Write" => format!("wrote {}", short_path(s(input, "file_path"))),
        "Edit" | "MultiEdit" => format!("edited {}", short_path(s(input, "file_path"))),
        "NotebookEdit" => format!("edited {}", short_path(s(input, "notebook_path"))),
        "Bash" | "shell" => format!("$ {}", first_line(s(input, "command"))),
        "Grep" => format!("searched {:?}", s(input, "pattern")),
        "Glob" => format!("listed {}", s(input, "pattern")),
        "Skill" => format!("loaded skill {}", s(input, "skill")),
        "Task" | "Agent" => format!("sub-agent: {}", first_line(s(input, "description"))),
        "TodoWrite" => "updated its todo list".to_owned(),
        "WebFetch" => format!("fetched {}", s(input, "url")),
        "WebSearch" => format!("searched the web for {:?}", s(input, "query")),
        "apply_patch" => {
            let paths: Vec<String> = input
                .get("paths")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(short_path)
                .collect();
            format!("changed {}", paths.join(", "))
        }
        _ => {
            let arg = input
                .as_object()
                .and_then(|o| o.values().find_map(Value::as_str))
                .map(first_line)
                .unwrap_or_default();
            format!("{name} {arg}").trim().to_owned()
        }
    }
}

fn diff_of(name: &str, input: &Value) -> Option<Diff> {
    let path = s(input, "file_path").to_owned();
    match name {
        "Edit" => Some(Diff {
            path,
            before: s(input, "old_string").to_owned(),
            after: s(input, "new_string").to_owned(),
        }),
        "MultiEdit" => {
            let edits = input.get("edits")?.as_array()?;
            let join = |k: &str| {
                edits
                    .iter()
                    .map(|e| s(e, k))
                    .collect::<Vec<_>>()
                    .join("\n⋯\n")
            };
            Some(Diff {
                path,
                before: join("old_string"),
                after: join("new_string"),
            })
        }
        "Write" => Some(Diff {
            path,
            before: String::new(),
            after: harness::clip(s(input, "content"), 4000),
        }),
        _ => None,
    }
}

/// Makes the path inputs of a tool call project-relative.
fn relativize(mut input: Value, root: Option<&Path>) -> Value {
    let Some(root) = root else {
        return input;
    };
    if let Some(obj) = input.as_object_mut() {
        for key in ["file_path", "notebook_path", "path"] {
            if let Some(Value::String(p)) = obj.get_mut(key)
                && let Some(rel) =
                    mosim_project::fsutil::relative_slash(root, Path::new(p.as_str()))
            {
                *p = rel;
            }
        }
    }
    input
}

/// Builds the transcript from the raw log. Paths under `root` are shown project-relative.
#[must_use]
pub fn build(log: &[Value], harness: &dyn Harness, root: Option<&Path>) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::new();
    build_more(&mut out, log, harness, root);
    out
}

/// Adds the entries of `log` (lines that came after the ones `out` was built from).
fn build_more(out: &mut Vec<Entry>, log: &[Value], harness: &dyn Harness, root: Option<&Path>) {
    for item in log {
        let at = item.get("t").and_then(Value::as_f64).unwrap_or(0.0);
        let text = || s(item, "text").to_owned();
        match s(item, "k") {
            "brief" => out.push(Entry::Brief {
                at,
                system: s(item, "system").to_owned(),
                message: s(item, "message").to_owned(),
            }),
            "user" => out.push(Entry::User { at, text: text() }),
            // A turn the runner closed (from the CLI's turn-end hook).
            "turn" => out.push(Entry::Turn {
                at,
                cost: item.get("cost").and_then(Value::as_f64),
                usage: item
                    .get("usage")
                    .and_then(|u| serde_json::from_value(u.clone()).ok())
                    .unwrap_or_default(),
                error: item.get("error").and_then(Value::as_str).map(str::to_owned),
            }),
            "spend" => out.push(Entry::Spend {
                at,
                source: s(item, "source").to_owned(),
                usd: item.get("usd").and_then(Value::as_f64).unwrap_or(0.0),
                estimated: item.get("estimated").and_then(Value::as_bool) == Some(true),
                detail: s(item, "detail").to_owned(),
            }),
            "mosim" => out.push(Entry::Mosim {
                at,
                tone: s(item, "tone").to_owned(),
                text: text(),
            }),
            "agent" => {
                for event in harness.parse_line(s(item, "line")) {
                    match event {
                        AgentEvent::Text { text } => out.push(Entry::Text { at, text }),
                        AgentEvent::Tool { id, name, input } => {
                            let input = relativize(input, root);
                            out.push(Entry::Tool {
                                at,
                                summary: summarize(&name, &input),
                                diff: diff_of(&name, &input),
                                id,
                                name,
                                ok: None,
                                output: None,
                            });
                        }
                        AgentEvent::ToolResult { id, ok, output } => {
                            let found = out.iter_mut().rev().find_map(|e| match e {
                                Entry::Tool {
                                    id: tid,
                                    ok: o,
                                    output: out,
                                    ..
                                } if *tid == id => Some((o, out)),
                                _ => None,
                            });
                            if let Some((o, out)) = found {
                                *o = Some(ok);
                                *out = (!output.is_empty()).then_some(output);
                            }
                        }
                        AgentEvent::TurnEnd(end) => out.push(Entry::Turn {
                            at,
                            cost: end.cost_usd,
                            usage: end.usage,
                            error: end.error,
                        }),
                        AgentEvent::Error { message } => out.push(Entry::Mosim {
                            at,
                            tone: "bad".into(),
                            text: message,
                        }),
                        AgentEvent::Init { .. }
                        | AgentEvent::Log { .. }
                        | AgentEvent::Prompt
                        | AgentEvent::Interrupted
                        | AgentEvent::Usage { .. }
                        | AgentEvent::CliCost { .. }
                        | AgentEvent::Spend(_) => {}
                    }
                }
            }
            _ => {}
        }
    }
}

/// A transcript built so far and how far into the log it got: the log of a working session
/// grows by a few lines at a time, and only those are read and parsed again.
#[derive(Default)]
struct Built {
    cursor: LogCursor,
    entries: Vec<Entry>,
}

/// The transcripts built most recently (a long log's entries are large: only a few are kept).
const KEPT: usize = 6;

type KeptBuilt = Vec<(PathBuf, std::sync::Arc<std::sync::Mutex<Built>>)>;

static BUILT: std::sync::LazyLock<std::sync::Mutex<KeptBuilt>> =
    std::sync::LazyLock::new(Default::default);

fn built_for(project: &Project, id: &str) -> Option<std::sync::Arc<std::sync::Mutex<Built>>> {
    let key = super::session_dir(project, id).ok()?;
    let mut kept = BUILT.lock().ok()?;
    let found = match kept.iter().position(|(k, _)| *k == key) {
        Some(i) => kept.remove(i),
        None => (key, std::sync::Arc::default()),
    };
    let built = std::sync::Arc::clone(&found.1);
    kept.insert(0, found);
    kept.truncate(KEPT);
    Some(built)
}

/// A session and its transcript.
pub fn view(project: &Project, id: &str) -> Result<SessionView> {
    let record = load(project, id)?;
    let harness = harness::get(&record.harness).unwrap_or_else(|| harness::all()[0]);
    let entries = if let Some(built) = built_for(project, id) {
        let mut built = built
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let (more, started_over) = read_log_since(project, id, &mut built.cursor);
        if started_over {
            built.entries.clear();
        }
        build_more(&mut built.entries, &more, harness, Some(project.root()));
        built.entries.clone()
    } else {
        build(
            &read_log_since(project, id, &mut LogCursor::default()).0,
            harness,
            Some(project.root()),
        )
    };
    Ok(SessionView {
        undo_turns: super::snapshot_turns(project, id),
        record,
        entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn builds_entries() {
        let log = vec![
            json!({"t": 1.0, "k": "brief", "system": "sys", "message": "make it bigger"}),
            json!({"t": 2.0, "k": "agent", "line": r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"a","name":"Edit","input":{"file_path":"/g/.mosim/content/ui/shop.layout.json","old_string":"28","new_string":"34"}}]}}"#}),
            json!({"t": 3.0, "k": "agent", "line": r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"a","content":"ok"}]}}"#}),
            json!({"t": 4.0, "k": "mosim", "tone": "warn", "text": "blocked: listed on the Board"}),
        ];
        let entries = build(
            &log,
            harness::get("claude-code").unwrap(),
            Some(Path::new("/g")),
        );
        assert_eq!(entries.len(), 3);
        let Entry::Tool {
            summary, diff, ok, ..
        } = &entries[1]
        else {
            panic!("{entries:?}")
        };
        assert_eq!(summary, "edited …/content/ui/shop.layout.json");
        assert_eq!(diff.as_ref().unwrap().after, "34");
        assert_eq!(*ok, Some(true));
    }

    #[test]
    fn a_view_grown_in_steps_equals_a_full_build() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let id = super::super::new_id();
        super::super::save(
            &project,
            &SessionRecord {
                id: id.clone(),
                ..SessionRecord::default()
            },
        )
        .unwrap();
        let edit = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"a","name":"Edit","input":{"file_path":"x.ts","old_string":"1","new_string":"2"}}]}}"#;
        let result = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"a","content":"ok"}]}}"#;
        super::super::append_user(&project, &id, "go").unwrap();
        assert_eq!(view(&project, &id).unwrap().entries.len(), 1);
        super::super::append_agent(&project, &id, edit).unwrap();
        assert_eq!(view(&project, &id).unwrap().entries.len(), 2);
        // A result arrives later and lands on the tool call built earlier.
        super::super::append_agent(&project, &id, result).unwrap();
        let grown = view(&project, &id).unwrap().entries;
        let full = build(
            &super::super::read_log(&project, &id),
            harness::get("claude-code").unwrap(),
            Some(project.root()),
        );
        assert_eq!(grown, full);
        assert!(matches!(&grown[1], Entry::Tool { ok: Some(true), .. }));
    }
}
