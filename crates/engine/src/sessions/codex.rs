//! Codex, interactive: the real `codex` screen in the session's terminal. It fills both roles:
//! a coding agent, and the art agent that draws pictures.
//! `notify` tells Mosim when a turn ends and the thread id, which names its rollout
//! (`~/.codex/sessions/…/rollout-…-<id>.jsonl`): the runner tails that for commands, file
//! changes and token counts. Replies are typed into the live screen; a finished one is resumed
//! with `codex resume <id>`. Its log carries usage, not cost, so its sessions' cost is not
//! measured (Mosim never guesses one).

use std::io::{BufRead as _, BufReader};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::Value;

use super::harness::{
    AgentEvent, CommandSpec, Harness, Launch, Role, TurnEnd, Usage, clip, env_dir, exe_names, home,
};

pub struct Codex;

const MAX_OUTPUT: usize = 2000;

/// Codex's home (`CODEX_HOME`, else `~/.codex`).
fn codex_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| home().map(|h| h.join(".codex")))
}

/// Codex's TUI names each chat in a side thread of its own, which `notify` reports like a turn:
/// its answer (`{"title":…}`) is not the agent's, so it must not end the session's turn.
fn is_title_thread(payload: &Value) -> bool {
    payload
        .get("input-messages")
        .and_then(Value::as_array)
        .and_then(|m| m.first())
        .and_then(Value::as_str)
        .is_some_and(|m| m.starts_with("Generate a concise, single-line task title"))
}

/// The folders in `dir`, newest name first.
fn subdirs_desc(dir: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();
    dirs.reverse();
    dirs
}

/// The rollout (Codex's session log) of a thread: `sessions/YYYY/MM/DD/rollout-…-<id>.jsonl`.
/// Looks at the newest days first; a thread resumed long after it started is found by a full
/// walk.
fn find_rollout(thread: &str) -> Option<PathBuf> {
    let root = codex_home()?.join("sessions");
    let suffix = format!("-{thread}.jsonl");
    let days: Vec<PathBuf> = subdirs_desc(&root)
        .iter()
        .flat_map(|y| subdirs_desc(y))
        .flat_map(|m| subdirs_desc(&m))
        .collect();
    days.iter()
        .flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten())
        .map(|e| e.path())
        .find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(&suffix))
        })
}

/// A rollout started in `cwd` at or after `since` (by its `session_meta`), other than
/// `taken`: the thread a Codex just launched there is writing, before `notify` names it. The
/// earliest such one wins, so sessions launched one after another each find their own.
fn new_rollout(root: &Path, cwd: &Path, since: SystemTime, taken: &[PathBuf]) -> Option<PathBuf> {
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    // A little slack: the file's clock and Mosim's agree only to the filesystem's precision.
    let since = since.checked_sub(Duration::from_secs(2)).unwrap_or(since);
    let days: Vec<PathBuf> = subdirs_desc(root)
        .iter()
        .take(1)
        .flat_map(|y| subdirs_desc(y).into_iter().take(1))
        .flat_map(|m| subdirs_desc(&m).into_iter().take(2))
        .collect();
    let mut found: Vec<(SystemTime, PathBuf)> = days
        .iter()
        .flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten())
        .filter_map(|e| {
            let path = e.path();
            let meta = e.metadata().ok()?;
            let born = meta.created().or_else(|_| meta.modified()).ok()?;
            (born >= since && !taken.contains(&path)).then_some((born, path))
        })
        .filter(|(_, path)| {
            let Ok(file) = std::fs::File::open(path) else {
                return false;
            };
            let mut first = String::new();
            let _ = BufReader::new(file).read_line(&mut first);
            serde_json::from_str::<Value>(&first)
                .ok()
                .and_then(|v| {
                    v.pointer("/payload/cwd")
                        .and_then(Value::as_str)
                        .map(PathBuf::from)
                })
                .is_some_and(|c| c.canonicalize().unwrap_or(c) == cwd)
        })
        .collect();
    found.sort();
    found.into_iter().next().map(|(_, p)| p)
}

/// A command as one line: the script of `zsh -lc "<script>"`, else the words joined.
fn command_line(command: &Value) -> String {
    match command {
        Value::String(s) => s.clone(),
        Value::Array(parts) => {
            let words: Vec<&str> = parts.iter().filter_map(Value::as_str).collect();
            match words.as_slice() {
                [_, flag, script] if flag.starts_with('-') && flag.contains('c') => {
                    (*script).to_owned()
                }
                _ => words.join(" "),
            }
        }
        _ => String::new(),
    }
}

/// The paths a file change item touched (a list of `{path}` or a map keyed by path).
fn changed_paths(changes: Option<&Value>) -> Vec<Value> {
    match changes {
        Some(Value::Array(list)) => list.iter().filter_map(|c| c.get("path").cloned()).collect(),
        Some(Value::Object(map)) => map.keys().map(|k| Value::String(k.clone())).collect(),
        _ => Vec::new(),
    }
}

/// The thread's tokens so far (a `token_count` or `token_usage_record` total). Output
/// includes reasoning; cached input is billed at its own rate.
fn total_usage(u: &Value) -> AgentEvent {
    let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
    let cached = n("cached_input_tokens");
    let written = n("cache_write_input_tokens");
    AgentEvent::Usage {
        key: "total".into(),
        usage: Usage {
            input: n("input_tokens").saturating_sub(cached + written),
            output: n("output_tokens"),
            cache_read: cached,
            cache_write: written,
        },
        cost: None,
    }
}

/// A line of the rollout (what the live runner tails); `None` for other logs' lines.
fn rollout_line(v: &Value) -> Option<Vec<AgentEvent>> {
    Some(match v.get("type").and_then(Value::as_str)? {
        "event_msg" => v.get("payload").map(rollout_event).unwrap_or_default(),
        // Each turn names its model: the CLI's own business, never priced.
        "turn_context" => Vec::new(),
        // One per model request: the thread's running total, so `token_count` repeats nothing.
        "token_usage_record" => v
            .pointer("/payload/thread_token_usage")
            .map(|u| vec![total_usage(u)])
            .unwrap_or_default(),
        _ => return None,
    })
}

/// One `event_msg` of the rollout: finished items and the running token count.
fn rollout_event(payload: &Value) -> Vec<AgentEvent> {
    match payload.get("type").and_then(Value::as_str) {
        Some("item_completed") => payload.get("item").map(rollout_item).unwrap_or_default(),
        Some("token_count") => payload
            .pointer("/info/total_token_usage")
            .map(|u| vec![total_usage(u)])
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// One `item_completed` of the rollout.
fn rollout_item(item: &Value) -> Vec<AgentEvent> {
    let s = |k: &str| item.get(k).and_then(Value::as_str).map(str::to_owned);
    let id = s("id").unwrap_or_default();
    match item.get("type").and_then(Value::as_str) {
        Some("AgentMessage") => {
            let text = item
                .get("content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|p| p.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n");
            if text.trim().is_empty() {
                Vec::new()
            } else {
                vec![AgentEvent::Text { text }]
            }
        }
        Some("CommandExecution") => vec![
            AgentEvent::Tool {
                id: id.clone(),
                name: "shell".into(),
                input: serde_json::json!({
                    "command": command_line(item.get("command").unwrap_or(&Value::Null)),
                }),
            },
            AgentEvent::ToolResult {
                id,
                ok: item.get("exit_code").and_then(Value::as_i64) == Some(0),
                output: clip(&s("aggregated_output").unwrap_or_default(), MAX_OUTPUT),
            },
        ],
        Some("FileChange") => vec![
            AgentEvent::Tool {
                id: id.clone(),
                name: "apply_patch".into(),
                input: serde_json::json!({ "paths": changed_paths(item.get("changes")) }),
            },
            AgentEvent::ToolResult {
                id,
                ok: s("status")
                    .as_deref()
                    .is_none_or(|st| !st.contains("ailed")),
                output: String::new(),
            },
        ],
        _ => Vec::new(),
    }
}

impl Harness for Codex {
    fn id(&self) -> &'static str {
        "codex"
    }

    fn label(&self) -> &'static str {
        "Codex"
    }

    fn binary(&self) -> &'static str {
        "codex"
    }

    fn npm_package(&self) -> Option<&'static str> {
        Some("@openai/codex")
    }

    /// The Codex the ChatGPT and Codex desktop apps ship, and where its install script puts it.
    fn known_installs(&self) -> Vec<PathBuf> {
        let mut apps = vec![PathBuf::from("/Applications")];
        apps.extend(home().map(|h| h.join("Applications")));
        let mut found: Vec<PathBuf> = apps
            .iter()
            .flat_map(|a| {
                [
                    a.join("ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
                    a.join("Codex.app/Contents/Resources/codex"),
                ]
            })
            .collect();
        // Not the ChatGPT app's Linux copy (`/usr/lib/chatgpt/resources/codex`): it runs only
        // inside that app and stops at once without a full Codex install.
        // Codex's own install script: a link in CODEX_INSTALL_DIR to its copy in CODEX_HOME.
        let codex_home = env_dir("CODEX_HOME").or_else(|| home().map(|h| h.join(".codex")));
        let bin_dirs = [
            env_dir("CODEX_INSTALL_DIR"),
            codex_home.map(|h| h.join("packages/standalone/current/bin")),
            env_dir("LOCALAPPDATA").map(|l| l.join("Programs/OpenAI/Codex/bin")),
            env_dir("LOCALAPPDATA").map(|l| l.join("OpenAI/Codex/bin")),
        ];
        found.extend(
            bin_dirs
                .into_iter()
                .flatten()
                .flat_map(|d| exe_names("codex").into_iter().map(move |n| d.join(n))),
        );
        found
    }

    /// `auth.json` in Codex's home: `chatgpt` is a ChatGPT plan login.
    fn login(&self) -> Option<String> {
        let dir = std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .or_else(|| home().map(|h| h.join(".codex")))?;
        let text = std::fs::read_to_string(dir.join("auth.json")).ok()?;
        let auth: Value = serde_json::from_str(&text).ok()?;
        match auth.get("auth_mode").and_then(Value::as_str) {
            Some("chatgpt") => Some("ChatGPT plan".to_owned()),
            _ if auth.get("OPENAI_API_KEY").is_some_and(|k| !k.is_null()) => {
                Some("Codex's own API key".to_owned())
            }
            _ => None,
        }
    }

    fn roles(&self) -> &'static [Role] {
        &[Role::Coding, Role::Art]
    }

    fn command(&self, launch: &Launch) -> CommandSpec {
        let mut args = Vec::new();
        if let Some(id) = &launch.resume {
            args.push("resume".to_owned());
            args.push(id.clone());
        }
        args.extend(
            [
                "--sandbox",
                "workspace-write",
                "--ask-for-approval",
                "never",
                // Inline, so the terminal's scrollback keeps the whole conversation.
                "--no-alt-screen",
            ]
            .map(str::to_owned),
        );
        // Folders outside the workspace the agent reads (the user's dropped sources).
        for dir in &launch.read_dirs {
            args.push("--add-dir".into());
            args.push(dir.display().to_string());
        }
        if let Some(hook) = &launch.hook {
            // Codex asks the user to trust any new or changed hook before it runs, which would
            // stall the session on a prompt. The hook is Mosim's own, so skip that check.
            args.push("--dangerously-bypass-hook-trust".into());
            // Codex runs `notify` after each turn with the turn's JSON as the last argument.
            let mut notify = hook.clone();
            notify.push("notify".into());
            let list = notify
                .iter()
                .map(|a| serde_json::to_string(a).unwrap_or_default())
                .collect::<Vec<_>>()
                .join(",");
            args.push("-c".into());
            args.push(format!("notify=[{list}]"));
            // The prompt hook adds where the user is. Not verified yet that `-c` loads hooks.
            let mut prompt = hook.clone();
            prompt.push("prompt".into());
            let command =
                serde_json::to_string(&super::harness::shell_line(&prompt)).unwrap_or_default();
            args.push("-c".into());
            args.push(format!(
                "hooks.UserPromptSubmit=[{{hooks=[{{type=\"command\",command={command}}}]}}]"
            ));
        }
        if launch.resume.is_none() {
            // `--image=<path>`: the bare flag takes several values and would eat the prompt.
            args.extend(
                launch
                    .images
                    .iter()
                    .map(|p| format!("--image={}", p.display())),
            );
        }
        // Codex has no system-prompt flag: the stable blocks lead the prompt.
        // An idle session (no message yet) sends just the guide as the first prompt: Codex has no
        // other way here to take it, and it then waits for the user to type.
        let prompt = if launch.system.trim().is_empty() || launch.resume.is_some() {
            launch.message.clone()
        } else if launch.message.trim().is_empty() {
            launch.system.trim().to_owned()
        } else {
            format!("{}\n\n---\n\n{}", launch.system.trim(), launch.message)
        };
        if !prompt.trim().is_empty() {
            args.push("--".into());
            args.push(prompt);
        }
        CommandSpec {
            program: self.program(),
            args,
            env: Vec::new(),
            files: Vec::new(),
        }
    }

    fn parse_line(&self, line: &str) -> Vec<AgentEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
        // The rollout (what the live runner tails).
        if let Some(events) = rollout_line(&v) {
            return events;
        }
        // `codex exec --json` lines, in transcripts of sessions from before the terminal.
        match v.get("type").and_then(Value::as_str) {
            Some("thread.started") => s(&v, "thread_id").map_or_else(Vec::new, |cli_session| {
                vec![AgentEvent::Init {
                    cli_session,
                    model: None,
                }]
            }),
            Some("item.started" | "item.completed") => {
                let completed = v.get("type").and_then(Value::as_str) == Some("item.completed");
                let Some(item) = v.get("item") else {
                    return Vec::new();
                };
                let id = s(item, "id").unwrap_or_default();
                match (item.get("type").and_then(Value::as_str), completed) {
                    (Some("agent_message"), true) => s(item, "text")
                        .map(|text| vec![AgentEvent::Text { text }])
                        .unwrap_or_default(),
                    (Some("command_execution"), false) => vec![AgentEvent::Tool {
                        id,
                        name: "shell".into(),
                        input: serde_json::json!({ "command": s(item, "command") }),
                    }],
                    (Some("command_execution"), true) => vec![AgentEvent::ToolResult {
                        id,
                        ok: item.get("exit_code").and_then(Value::as_i64) == Some(0),
                        output: clip(
                            &s(item, "aggregated_output").unwrap_or_default(),
                            MAX_OUTPUT,
                        ),
                    }],
                    (Some("file_change"), true) => {
                        let paths: Vec<Value> = item
                            .get("changes")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter_map(|c| c.get("path").cloned())
                            .collect();
                        vec![
                            AgentEvent::Tool {
                                id: id.clone(),
                                name: "apply_patch".into(),
                                input: serde_json::json!({ "paths": paths }),
                            },
                            AgentEvent::ToolResult {
                                id,
                                ok: s(item, "status").as_deref() != Some("failed"),
                                output: String::new(),
                            },
                        ]
                    }
                    (Some("error"), true) => s(item, "message")
                        .map(|message| vec![AgentEvent::Error { message }])
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            }
            Some("turn.completed") => {
                let u = v.get("usage").cloned().unwrap_or(Value::Null);
                let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
                let cached = n("cached_input_tokens");
                vec![AgentEvent::TurnEnd(TurnEnd {
                    text: None,
                    cost_usd: None,
                    usage: Usage {
                        input: n("input_tokens").saturating_sub(cached),
                        output: n("output_tokens"),
                        cache_read: cached,
                        cache_write: 0,
                    },
                    error: None,
                })]
            }
            Some("turn.failed") => vec![AgentEvent::TurnEnd(TurnEnd {
                error: Some(
                    v.pointer("/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("the turn failed")
                        .to_owned(),
                ),
                ..TurnEnd::default()
            })],
            Some("error") => s(&v, "message")
                .map(|message| vec![AgentEvent::Error { message }])
                .unwrap_or_default(),
            _ => Vec::new(),
        }
    }

    fn reports_writes_before(&self) -> bool {
        false
    }

    fn parse_hook(&self, kind: &str, payload: &Value) -> Vec<AgentEvent> {
        if kind == "prompt" {
            return vec![AgentEvent::Prompt];
        }
        if kind != "notify"
            || payload.get("type").and_then(Value::as_str) != Some("agent-turn-complete")
            || is_title_thread(payload)
        {
            return Vec::new();
        }
        let mut out = Vec::new();
        if let Some(thread) = payload.get("thread-id").and_then(Value::as_str) {
            out.push(AgentEvent::Init {
                cli_session: thread.to_owned(),
                model: None,
            });
            if let Some(path) = find_rollout(thread) {
                out.push(AgentEvent::Log { path });
            }
        }
        out.push(AgentEvent::TurnEnd(TurnEnd {
            text: payload
                .get("last-assistant-message")
                .and_then(Value::as_str)
                .map(str::to_owned),
            ..TurnEnd::default()
        }));
        out
    }

    fn find_log(&self, cwd: &Path, since: SystemTime, taken: &[PathBuf]) -> Option<PathBuf> {
        new_rollout(&codex_home()?.join("sessions"), cwd, since, taken)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_exec_json() {
        let h = Codex;
        assert_eq!(
            h.parse_line(r#"{"type":"thread.started","thread_id":"th_1"}"#),
            vec![AgentEvent::Init {
                cli_session: "th_1".into(),
                model: None
            }]
        );
        let started = h.parse_line(
            r#"{"type":"item.started","item":{"id":"i1","type":"command_execution","command":"ls"}}"#,
        );
        assert!(matches!(&started[0], AgentEvent::Tool { name, .. } if name == "shell"));
        let end = h.parse_line(
            r#"{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":7}}"#,
        );
        let AgentEvent::TurnEnd(end) = &end[0] else {
            panic!()
        };
        assert_eq!(end.usage.input, 60);
        assert_eq!(end.usage.cache_read, 40);
        let spec = h.command(&Launch {
            resume: Some("th_1".into()),
            message: "again".into(),
            ..Launch::default()
        });
        assert_eq!(&spec.args[..2], &["resume", "th_1"]);
        assert_eq!(spec.args.last().map(String::as_str), Some("again"));
        assert!(!spec.args.contains(&"exec".to_owned()));
        // References ride along as images on a new conversation, never as the prompt.
        let spec = h.command(&Launch {
            message: "draw it".into(),
            images: vec!["/p/.mosim/art/gem/reference/style.png".into()],
            hook: Some(vec!["/bin/mosim".into(), "session".into(), "hook".into()]),
            ..Launch::default()
        });
        assert!(
            spec.args
                .contains(&"--image=/p/.mosim/art/gem/reference/style.png".to_owned())
        );
        assert!(
            spec.args
                .contains(&r#"notify=["/bin/mosim","session","hook","notify"]"#.to_owned())
        );
        // Mosim's own hook must not stop the session on Codex's trust prompt.
        assert!(
            spec.args
                .contains(&"--dangerously-bypass-hook-trust".to_owned())
        );
        assert!(spec.args.contains(
            &r#"hooks.UserPromptSubmit=[{hooks=[{type="command",command="/bin/mosim session hook prompt"}]}]"#
                .to_owned()
        ));
        assert_eq!(spec.args.last().map(String::as_str), Some("draw it"));
        // No model or effort: the user sets those inside Codex. Dropped folders are read in place.
        let spec = h.command(&Launch {
            read_dirs: vec!["/study/.mosim".into()],
            ..Launch::default()
        });
        let args = spec.args.join(" ");
        assert!(!args.contains("--model") && !args.contains("model_reasoning_effort"));
        assert!(args.contains("--add-dir /study/.mosim"));
    }
}
