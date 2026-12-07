//! Claude Code, interactive: the real `claude` screen in the session's terminal. Its hooks
//! (`SessionStart`, `UserPromptSubmit`, `Stop`) tell Mosim the transcript path and when a turn
//! ends; the transcript (`~/.claude/projects/…/<id>.jsonl`, the same shape as stream-json)
//! carries the tools and token usage. The process stays alive between turns, so nudges and
//! replies are typed into it with the context still cached; a finished one is resumed with
//! `--resume`.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::harness::{
    AgentEvent, CommandSpec, Harness, Launch, Role, TurnEnd, UpdatePlan, Usage, VersionSource,
    clip, default_update, home, shell_line,
};

pub struct ClaudeCode;

const MAX_OUTPUT: usize = 2000;

fn usage_of(v: &Value) -> Usage {
    let n = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
    Usage {
        input: n("input_tokens"),
        output: n("output_tokens"),
        cache_read: n("cache_read_input_tokens"),
        cache_write: n("cache_creation_input_tokens"),
    }
}

fn content_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// The session's settings file: permissions and the hooks that report to Mosim.
fn session_settings(launch: &Launch) -> Value {
    // Folders outside the game (dropped references, demo characters) are allowed for reading
    // rather than added with `--add-dir`: Claude Code asks the user to trust every added folder
    // in each new session. `//` marks an absolute path in its rules.
    let mut allow = launch.allow.clone();
    for dir in &launch.read_dirs {
        let dir = dir.display().to_string();
        allow.push(format!("Read(/{}/**)", dir.trim_end_matches('/')));
    }
    let mut settings = json!({
        "permissions": {
            "allow": allow,
            "deny": launch.deny,
            "defaultMode": "auto",
        },
    });
    let mut hooks = serde_json::Map::new();
    let mut pre_tool = Vec::new();
    if let Some(hook) = &launch.snapshot_hook {
        pre_tool.push(json!({
            "matcher": "Write|Edit|MultiEdit|NotebookEdit",
            "hooks": [{ "type": "command", "command": hook, "timeout": 10 }],
        }));
    }
    if let Some(hook) = &launch.guard_hook {
        pre_tool.push(json!({
            "matcher": "Bash",
            "hooks": [{ "type": "command", "command": hook, "timeout": 10 }],
        }));
    }
    if !pre_tool.is_empty() {
        hooks.insert("PreToolUse".into(), Value::Array(pre_tool));
    }
    if let Some(hook) = &launch.hook {
        for (event, kind) in [
            ("SessionStart", "start"),
            ("UserPromptSubmit", "prompt"),
            ("Stop", "stop"),
        ] {
            let mut argv = hook.clone();
            argv.push(kind.into());
            hooks.insert(
                event.into(),
                json!([{ "hooks": [{
                    "type": "command", "command": shell_line(&argv), "timeout": 10,
                }] }]),
            );
        }
        // The status line hands Mosim Claude Code's own cost (`cost.total_cost_usd`) each
        // time it redraws; the hook prints the user's own status line, so the screen is as
        // they set it.
        let mut argv = hook.clone();
        argv.push("status".into());
        settings["statusLine"] = json!({
            "type": "command", "command": shell_line(&argv), "padding": 0,
        });
    }
    if !hooks.is_empty() {
        settings["hooks"] = Value::Object(hooks);
    }
    settings
}

impl Harness for ClaudeCode {
    fn id(&self) -> &'static str {
        "claude-code"
    }

    fn hidden_context(&self) -> bool {
        true
    }

    fn label(&self) -> &'static str {
        "Claude Code"
    }

    fn binary(&self) -> &'static str {
        "claude"
    }

    fn known_installs(&self) -> Vec<PathBuf> {
        home()
            .map(|h| vec![h.join(".claude/local/claude")])
            .unwrap_or_default()
    }

    fn npm_package(&self) -> Option<&'static str> {
        Some("@anthropic-ai/claude-code")
    }

    /// `claude update` knows how it was installed (npm, native, local); Homebrew's copy is
    /// Homebrew's to update.
    fn update_plan(&self, program: &Path) -> Option<UpdatePlan> {
        let plan = default_update(program, "@anthropic-ai/claude-code")?;
        Some(match plan.source {
            VersionSource::Npm(_) => UpdatePlan {
                command: vec![program.display().to_string(), "update".to_owned()],
                ..plan
            },
            _ => plan,
        })
    }

    /// `oauthAccount` in Claude Code's config: signed in with a Claude account.
    fn login(&self) -> Option<String> {
        let config = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(|d| PathBuf::from(d).join(".claude.json"))
            .or_else(|| home().map(|h| h.join(".claude.json")))?;
        let value: Value = serde_json::from_str(&std::fs::read_to_string(config).ok()?).ok()?;
        let account = value.get("oauthAccount")?;
        Some(match account.get("emailAddress").and_then(Value::as_str) {
            Some(email) => format!("Claude account ({email})"),
            None => "Claude account".to_owned(),
        })
    }

    fn roles(&self) -> &'static [Role] {
        &[Role::Coding]
    }

    fn command(&self, launch: &Launch) -> CommandSpec {
        let settings_path = launch.session_dir.join("claude-settings.json");
        let settings = session_settings(launch);
        // Auto mode: it decides tool calls itself instead of stopping to ask the user. The deny
        // rules and the guard hook still block what Mosim never allows.
        let mut args: Vec<String> = vec!["--permission-mode".into(), "auto".into()];
        args.push("--settings".into());
        args.push(settings_path.display().to_string());
        // Mosim's skills load as a session-only plugin, so the game's `.claude/` stays untouched.
        let mut files = vec![(
            settings_path,
            serde_json::to_string_pretty(&settings).unwrap_or_default(),
        )];
        if let Some(dir) = launch
            .agent_dir
            .as_ref()
            .filter(|d| d.join("skills").is_dir())
        {
            files.push((
                dir.join(".claude-plugin/plugin.json"),
                serde_json::to_string_pretty(&json!({
                    "name": "mosim",
                    "description": "Mosim's section skills for this game.",
                }))
                .unwrap_or_default(),
            ));
            args.push("--plugin-dir".into());
            args.push(dir.display().to_string());
        }
        if !launch.system.trim().is_empty() {
            args.push("--append-system-prompt".into());
            args.push(launch.system.clone());
        }
        if let Some(id) = &launch.resume {
            args.push("--resume".into());
            args.push(id.clone());
        } else if let Some(id) = &launch.new_session {
            args.push("--session-id".into());
            args.push(id.clone());
        }
        if !launch.message.trim().is_empty() {
            // `--` so a message starting with `-` is never read as a flag.
            args.push("--".into());
            args.push(launch.message.clone());
        }
        CommandSpec {
            program: self.program(),
            args,
            env: Vec::new(),
            files,
        }
    }

    fn parse_line(&self, line: &str) -> Vec<AgentEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let str_of = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
        match v.get("type").and_then(Value::as_str) {
            Some("system") if str_of("subtype").as_deref() == Some("init") => str_of("session_id")
                .map_or_else(Vec::new, |cli_session| {
                    vec![AgentEvent::Init {
                        cli_session,
                        model: str_of("model"),
                    }]
                }),
            Some("assistant") => {
                let parts = v
                    .pointer("/message/content")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                // The transcript repeats a message's usage on each of its content blocks:
                // keyed by message id, so it counts once.
                let usage = match (
                    v.pointer("/message/id").and_then(Value::as_str),
                    v.pointer("/message/usage"),
                ) {
                    (Some(key), Some(u)) => Some(AgentEvent::Usage {
                        key: key.to_owned(),
                        usage: usage_of(u),
                        cost: None,
                    }),
                    _ => None,
                };
                usage
                    .into_iter()
                    .chain(parts.iter().filter_map(
                        |p| match p.get("type").and_then(Value::as_str) {
                            Some("text") => {
                                let text = p.get("text").and_then(Value::as_str)?.to_owned();
                                (!text.trim().is_empty()).then_some(AgentEvent::Text { text })
                            }
                            Some("tool_use") => Some(AgentEvent::Tool {
                                id: p.get("id").and_then(Value::as_str)?.to_owned(),
                                name: p.get("name").and_then(Value::as_str)?.to_owned(),
                                input: p.get("input").cloned().unwrap_or(Value::Null),
                            }),
                            _ => None,
                        },
                    ))
                    .collect()
            }
            Some("user") => {
                let parts = v
                    .pointer("/message/content")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                // Esc in the terminal writes this as the user's message; no `stop` hook fires.
                let interrupted = parts.iter().any(|p| {
                    p.get("type").and_then(Value::as_str) == Some("text")
                        && p.get("text")
                            .and_then(Value::as_str)
                            .is_some_and(|t| t.starts_with("[Request interrupted by user"))
                });
                if interrupted {
                    return vec![AgentEvent::Interrupted];
                }
                parts
                    .iter()
                    .filter(|p| p.get("type").and_then(Value::as_str) == Some("tool_result"))
                    .filter_map(|p| {
                        Some(AgentEvent::ToolResult {
                            id: p.get("tool_use_id").and_then(Value::as_str)?.to_owned(),
                            ok: !p.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                            output: clip(
                                &content_text(p.get("content").unwrap_or(&Value::Null)),
                                MAX_OUTPUT,
                            ),
                        })
                    })
                    .collect()
            }
            Some("result") => {
                let is_error = v.get("is_error").and_then(Value::as_bool).unwrap_or(false)
                    || str_of("subtype").is_some_and(|s| s.starts_with("error"));
                let text = str_of("result");
                vec![AgentEvent::TurnEnd(TurnEnd {
                    error: is_error.then(|| {
                        text.clone()
                            .filter(|t| !t.is_empty())
                            .or_else(|| str_of("subtype"))
                            .unwrap_or_else(|| "the turn failed".to_owned())
                    }),
                    text: if is_error { None } else { text },
                    cost_usd: v.get("total_cost_usd").and_then(Value::as_f64),
                    usage: v.get("usage").map(usage_of).unwrap_or_default(),
                })]
            }
            _ => Vec::new(),
        }
    }

    fn parse_hook(&self, kind: &str, payload: &Value) -> Vec<AgentEvent> {
        let str_of = |k: &str| payload.get(k).and_then(Value::as_str).map(str::to_owned);
        let mut out = Vec::new();
        if kind == "start"
            && let Some(cli_session) = str_of("session_id")
        {
            out.push(AgentEvent::Init {
                cli_session,
                model: str_of("model"),
            });
        }
        if let Some(path) = str_of("transcript_path").filter(|p| !p.is_empty()) {
            out.push(AgentEvent::Log { path: path.into() });
        }
        match kind {
            "prompt" => out.push(AgentEvent::Prompt),
            "status" => {
                if let Some(total_usd) = payload
                    .pointer("/cost/total_cost_usd")
                    .and_then(Value::as_f64)
                    .filter(|c| c.is_finite() && *c >= 0.0)
                {
                    out.push(AgentEvent::CliCost { total_usd });
                }
            }
            "stop" => out.push(AgentEvent::TurnEnd(TurnEnd {
                text: str_of("last_assistant_message"),
                ..TurnEnd::default()
            })),
            _ => {}
        }
        out
    }

    /// `<transcript>/subagents/agent-*.jsonl`: each Task subagent's own transcript.
    fn side_logs(&self, log: &std::path::Path) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = std::fs::read_dir(log.with_extension("").join("subagents"))
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
            .collect();
        out.sort();
        out
    }

    /// `<id>.jsonl` and the folder beside it (`<id>/`: subagent transcripts, tool output).
    fn conversation_files(&self, log: &std::path::Path, cli_session: &str) -> Vec<PathBuf> {
        if !super::harness::named_for(log, cli_session) {
            return Vec::new();
        }
        vec![log.to_path_buf(), log.with_extension("")]
    }

    fn write_tools(&self) -> &'static [(&'static str, &'static str)] {
        &[
            ("Write", "file_path"),
            ("Edit", "file_path"),
            ("MultiEdit", "file_path"),
            ("NotebookEdit", "notebook_path"),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_stream() {
        let h = ClaudeCode;
        let init = h.parse_line(
            r#"{"type":"system","subtype":"init","session_id":"abc","model":"claude-sonnet"}"#,
        );
        assert_eq!(
            init,
            vec![AgentEvent::Init {
                cli_session: "abc".into(),
                model: Some("claude-sonnet".into())
            }]
        );
        let msg = h.parse_line(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"On it."},{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"a.json"}}]}}"#,
        );
        assert_eq!(msg.len(), 2);
        assert!(matches!(&msg[1], AgentEvent::Tool { name, .. } if name == "Edit"));
        let res = h.parse_line(
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"ok"}]}]}}"#,
        );
        assert_eq!(
            res,
            vec![AgentEvent::ToolResult {
                id: "t1".into(),
                ok: true,
                output: "ok".into()
            }]
        );
        // Esc in the terminal.
        let stop = h.parse_line(
            r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#,
        );
        assert_eq!(stop, vec![AgentEvent::Interrupted]);
        let end = h.parse_line(
            r#"{"type":"result","subtype":"success","is_error":false,"result":"Done.\nSTATUS: done","total_cost_usd":0.12,"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":100}}"#,
        );
        let AgentEvent::TurnEnd(end) = &end[0] else {
            panic!()
        };
        assert_eq!(end.cost_usd, Some(0.12));
        assert_eq!(end.usage.cache_read, 100);
        assert!(end.error.is_none());
        let failed = h.parse_line(
            r#"{"type":"result","subtype":"success","is_error":true,"result":"Credit balance is too low"}"#,
        );
        let AgentEvent::TurnEnd(failed) = &failed[0] else {
            panic!()
        };
        assert_eq!(failed.error.as_deref(), Some("Credit balance is too low"));
    }

    #[test]
    fn builds_a_command() {
        let h = ClaudeCode;
        let spec = h.command(&Launch {
            system: "sys".into(),
            message: "-hi".into(),
            new_session: Some("u-1".into()),
            hook: Some(vec!["/bin/mosim".into(), "session".into(), "hook".into()]),
            ..Launch::default()
        });
        let args = spec.args.join(" ");
        assert!(!args.contains("--model"));
        assert!(!args.contains("--effort"));
        assert!(args.contains("--session-id u-1"));
        assert!(args.contains("--permission-mode auto"));
        let settings: serde_json::Value = serde_json::from_str(&spec.files[0].1).unwrap();
        assert_eq!(settings["permissions"]["defaultMode"], "auto");
        assert!(!args.contains("-p "));
        assert_eq!(&spec.args[spec.args.len() - 2..], &["--", "-hi"]);
        let settings: serde_json::Value = serde_json::from_str(&spec.files[0].1).unwrap();
        assert_eq!(
            settings["hooks"]["Stop"][0]["hooks"][0]["command"],
            "/bin/mosim session hook stop"
        );
        // The status line hands Mosim Claude Code's own cost.
        assert_eq!(
            settings["statusLine"]["command"],
            "/bin/mosim session hook status"
        );
        let cost = h.parse_hook(
            "status",
            &serde_json::json!({ "cost": { "total_cost_usd": 0.42 } }),
        );
        assert_eq!(cost, vec![AgentEvent::CliCost { total_usd: 0.42 }]);
        let resumed = h.command(&Launch {
            resume: Some("abc".into()),
            ..Launch::default()
        });
        assert_eq!(resumed.args.last().map(String::as_str), Some("abc"));
        let guarded = h.command(&Launch {
            snapshot_hook: Some("mosim session snapshot".into()),
            guard_hook: Some("mosim session guard".into()),
            ..Launch::default()
        });
        let settings: serde_json::Value = serde_json::from_str(&guarded.files[0].1).unwrap();
        let pre = settings["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre.len(), 2);
        assert_eq!(pre[1]["matcher"], "Bash");
        assert_eq!(pre[1]["hooks"][0]["command"], "mosim session guard");
        // A folder the user dropped is read where it is.
        let reads = h.command(&Launch {
            read_dirs: vec!["/study/.mosim".into()],
            ..Launch::default()
        });
        assert!(!reads.args.contains(&"--add-dir".to_owned()));
        let settings: serde_json::Value = serde_json::from_str(&reads.files[0].1).unwrap();
        assert_eq!(
            settings["permissions"]["allow"],
            serde_json::json!(["Read(//study/.mosim/**)"])
        );
    }
}
