//! `OpenCode` (v2), interactive: the real `opencode` screen in the session's terminal, as a coding
//! agent. It runs on a private server (`--standalone`), so the settings Mosim hands it through
//! `OPENCODE_CONFIG_CONTENT` reach only this session: the brief (`system.md`, as instructions),
//! Mosim's skills folder, the deny rules and one plugin (`opencode-plugin/index.ts`) that calls
//! Mosim's hooks (session start, prompt, the pre-write snapshot, the command guard, the turn end).
//! `OpenCode` keeps its conversations in a database, so the plugin also copies this session's
//! events to `<session>/opencode/<id>.jsonl`: the log Mosim tails, with `OpenCode`'s own tokens and
//! cost per step, so Mosim prices nothing.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::harness::{
    AgentEvent, CommandSpec, Harness, Launch, Role, TurnEnd, UpdatePlan, Usage, VersionSource,
    clip, default_update, home,
};

pub struct OpenCode;

const MAX_OUTPUT: usize = 2000;
const PACKAGE: &str = "@opencode/cli";

/// `OpenCode` session ids start with `ses`; Mosim's own id gets the prefix, the same way each time.
fn session_id(id: &str) -> String {
    if id.starts_with("ses") {
        id.to_owned()
    } else {
        format!("ses_{id}")
    }
}

/// Claude-style deny rules (`Bash(git push:*)`) as `OpenCode` shell rules (`git push *`). Rules
/// for other tools are skipped (the guard still sees commands).
fn shell_rule(rule: &str) -> Option<Value> {
    let inner = rule.strip_prefix("Bash(")?.strip_suffix(')')?;
    let inner = inner
        .strip_suffix(":*")
        .map_or_else(|| inner.to_owned(), |prefix| format!("{prefix} *"));
    (!inner.trim().is_empty())
        .then(|| json!({ "action": "shell", "resource": inner, "effect": "deny" }))
}

/// The plugin: calls Mosim's hooks with JSON on stdin the way Claude Code's do, and copies this
/// session's events to the log. The guard denies a command when it exits 2.
fn plugin(launch: &Launch, session: &str, log: &Path) -> String {
    let js = |v: &Value| serde_json::to_string(v).unwrap_or_else(|_| "null".into());
    let hook = js(&json!(launch.hook));
    let snapshot = js(&json!(launch.snapshot_hook));
    let guard = js(&json!(launch.guard_hook));
    let session = js(&json!(session));
    let log = js(&json!(log.display().to_string()));
    format!(
        r#"// Written by Mosim for one session: calls Mosim's hooks and keeps its log. Don't edit.
import {{ spawnSync }} from "node:child_process";
import {{ appendFileSync, mkdirSync }} from "node:fs";
import {{ dirname }} from "node:path";

const HOOK: string[] | null = {hook};
const SNAPSHOT: string | null = {snapshot};
const GUARD: string | null = {guard};
const SESSION: string = {session};
const LOG: string = {log};

function run(argv: string[], input: unknown) {{
  return spawnSync(argv[0], argv.slice(1), {{
    input: JSON.stringify(input),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 10_000,
  }});
}}

const where = {{ session_id: SESSION, transcript_path: LOG }};

function hook(kind: string, payload: Record<string, unknown> = {{}}) {{
  if (HOOK) run([...HOOK, kind], {{ ...where, ...payload }});
}}

export default {{
  id: "mosim",
  async setup(ctx: any) {{
    mkdirSync(dirname(LOG), {{ recursive: true }});
    hook("start");
    const names = new Map<string, string>();
    let last = "";
    await ctx.session.hook("prompt", (event: any) => {{
      if (event.sessionID === SESSION) hook("prompt", {{ prompt: event.prompt?.text }});
    }});
    await ctx.tool.hook("execute.before", (event: any) => {{
      if (event.sessionID !== SESSION || !SNAPSHOT) return;
      if (event.tool === "write" || event.tool === "edit") {{
        run(["sh", "-c", SNAPSHOT], {{ tool_name: event.tool, tool_input: event.input }});
      }}
    }});
    await ctx.permission.hook("evaluate", (event: any) => {{
      if (event.sessionID !== SESSION || event.action !== "shell" || !GUARD) return;
      for (const command of event.resources ?? []) {{
        const r = run(["sh", "-c", GUARD], {{ tool_name: "shell", tool_input: {{ command }} }});
        if (r.status === 2) {{
          event.effect = "deny";
          event.message = (r.stderr || "Blocked by Mosim").trim();
          return;
        }}
      }}
    }});
    const controller = new AbortController();
    void (async () => {{
      for await (const event of ctx.event.subscribe({{ signal: controller.signal }})) {{
        const data: any = (event as any).data;
        if (data?.sessionID !== SESSION) continue;
        const type = (event as any).type;
        if (type === "session.tool.input.started") names.set(data.id, data.name);
        if (type === "session.tool.called") data.name ??= names.get(data.id);
        if (type === "session.text.ended") last = data.text;
        if (type === "session.execution.started") last = "";
        appendFileSync(LOG, JSON.stringify(event) + "\n");
        // An interrupted turn isn't an end: the log says so and the CLI stays open.
        if (type === "session.execution.succeeded" || type === "session.execution.failed") {{
          hook("stop", {{ last_assistant_message: last }});
        }}
      }}
    }})();
    return () => controller.abort();
  }},
}};
"#
    )
}

fn usage_event(key: &str, data: &Value) -> Option<AgentEvent> {
    let t = data.get("tokens")?;
    let n = |p: &str| t.pointer(p).and_then(Value::as_u64).unwrap_or(0);
    Some(AgentEvent::Usage {
        key: key.to_owned(),
        usage: Usage {
            input: n("/input"),
            // Reasoning is billed as output and counted apart from it.
            output: n("/output") + n("/reasoning"),
            cache_read: n("/cache/read"),
            cache_write: n("/cache/write"),
        },
        cost: data
            .get("cost")
            .and_then(Value::as_f64)
            .filter(|c| c.is_finite() && *c >= 0.0),
    })
}

fn text_of(content: Option<&Value>) -> String {
    content
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| p.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

impl Harness for OpenCode {
    fn id(&self) -> &'static str {
        "opencode"
    }

    fn label(&self) -> &'static str {
        "OpenCode"
    }

    fn binary(&self) -> &'static str {
        "opencode"
    }

    fn roles(&self) -> &'static [Role] {
        &[Role::Coding]
    }

    /// Where its install script puts it.
    fn known_installs(&self) -> Vec<PathBuf> {
        home()
            .map(|h| vec![h.join(".opencode/bin/opencode")])
            .unwrap_or_default()
    }

    fn npm_package(&self) -> Option<&'static str> {
        Some(PACKAGE)
    }

    /// `OpenCode` updates itself (`opencode upgrade`); Homebrew's copy is Homebrew's to update.
    fn update_plan(&self, program: &Path) -> Option<UpdatePlan> {
        let plan = default_update(program, PACKAGE)?;
        Some(match plan.source {
            VersionSource::Npm(_) => UpdatePlan {
                command: vec![program.display().to_string(), "upgrade".to_owned()],
                ..plan
            },
            _ => plan,
        })
    }

    fn command(&self, launch: &Launch) -> CommandSpec {
        let dir = &launch.session_dir;
        let session = session_id(
            launch
                .resume
                .as_deref()
                .or(launch.new_session.as_deref())
                .unwrap_or_default(),
        );
        let mut files = Vec::new();
        let mut config = json!({
            "permissions": launch.deny.iter().filter_map(|r| shell_rule(r)).collect::<Vec<_>>(),
        });
        if launch.hook.is_some() || launch.snapshot_hook.is_some() || launch.guard_hook.is_some() {
            let plugin_dir = dir.join("opencode-plugin");
            let log = dir.join("opencode").join(format!("{session}.jsonl"));
            files.push((plugin_dir.join("index.ts"), plugin(launch, &session, &log)));
            config["plugins"] = json!([plugin_dir]);
        }
        if !launch.system.trim().is_empty() {
            let system = dir.join("system.md");
            files.push((system.clone(), launch.system.clone()));
            config["instructions"] = json!([system]);
        }
        if let Some(skills) = launch
            .agent_dir
            .as_ref()
            .map(|d| d.join("skills"))
            .filter(|d| d.is_dir())
        {
            config["skills"] = json!([skills]);
        }
        let mut args: Vec<String> = vec![
            // A private server reads this session's settings; the shared one would not.
            "--standalone".into(),
            // It decides tool calls itself; the deny rules and the guard still block.
            "--auto".into(),
        ];
        if launch.resume.is_some() || launch.new_session.is_some() {
            args.push("--session".into());
            args.push(session);
        }
        if !launch.message.trim().is_empty() {
            args.push("--prompt".into());
            args.push(launch.message.clone());
        }
        CommandSpec {
            program: self.program(),
            args,
            env: vec![(
                "OPENCODE_CONFIG_CONTENT".to_owned(),
                serde_json::to_string(&config).unwrap_or_default(),
            )],
            files,
        }
    }

    fn parse_line(&self, line: &str) -> Vec<AgentEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let Some(data) = v.get("data") else {
            return Vec::new();
        };
        let s = |k: &str| data.get(k).and_then(Value::as_str).map(str::to_owned);
        let key = v.get("id").and_then(Value::as_str).unwrap_or_default();
        match v.get("type").and_then(Value::as_str) {
            Some("session.text.ended") => s("text")
                .filter(|t| !t.trim().is_empty())
                .map(|text| vec![AgentEvent::Text { text }])
                .unwrap_or_default(),
            Some("session.tool.called") => vec![AgentEvent::Tool {
                id: s("id").unwrap_or_default(),
                name: s("name").unwrap_or_default(),
                input: data.get("input").cloned().unwrap_or(Value::Null),
            }],
            Some("session.tool.success") => vec![AgentEvent::ToolResult {
                id: s("id").unwrap_or_default(),
                ok: true,
                output: clip(&text_of(data.get("content")), MAX_OUTPUT),
            }],
            Some("session.tool.failed") => vec![AgentEvent::ToolResult {
                id: s("id").unwrap_or_default(),
                ok: false,
                output: clip(
                    data.pointer("/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                    MAX_OUTPUT,
                ),
            }],
            Some("session.step.ended" | "session.compaction.ended") => {
                usage_event(key, data).into_iter().collect()
            }
            Some("session.execution.interrupted") => vec![AgentEvent::Interrupted],
            Some("session.execution.failed") => vec![AgentEvent::Error {
                message: data
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("OpenCode stopped with an error")
                    .to_owned(),
            }],
            _ => Vec::new(),
        }
    }

    fn parse_hook(&self, kind: &str, payload: &Value) -> Vec<AgentEvent> {
        let str_of = |k: &str| {
            payload
                .get(k)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        };
        let mut out = Vec::new();
        if let Some(cli_session) = str_of("session_id") {
            out.push(AgentEvent::Init {
                cli_session,
                model: None,
            });
        }
        if let Some(path) = str_of("transcript_path") {
            out.push(AgentEvent::Log { path: path.into() });
        }
        match kind {
            "prompt" => out.push(AgentEvent::Prompt),
            "stop" => out.push(AgentEvent::TurnEnd(TurnEnd {
                text: str_of("last_assistant_message"),
                ..TurnEnd::default()
            })),
            _ => {}
        }
        out
    }

    fn write_tools(&self) -> &'static [(&'static str, &'static str)] {
        &[("write", "path"), ("edit", "path")]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch() -> Launch {
        Launch {
            session_dir: "/p/.mosim/local/sessions/s1".into(),
            system: "# How Mosim works".into(),
            message: "# Task\nBuild it".into(),
            new_session: Some("u-1".into()),
            deny: vec!["Bash(git push:*)".into(), "Read(./node_modules/**)".into()],
            hook: Some(vec!["/bin/mosim".into(), "session".into(), "hook".into()]),
            snapshot_hook: Some("mosim session snapshot".into()),
            guard_hook: Some("mosim session guard".into()),
            ..Launch::default()
        }
    }

    #[test]
    fn builds_a_command() {
        let spec = OpenCode.command(&launch());
        let dir = "/p/.mosim/local/sessions/s1";
        assert_eq!(
            spec.args,
            [
                "--standalone",
                "--auto",
                "--session",
                "ses_u-1",
                "--prompt",
                "# Task\nBuild it"
            ]
        );
        let config: Value = serde_json::from_str(&spec.env[0].1).unwrap();
        assert_eq!(spec.env[0].0, "OPENCODE_CONFIG_CONTENT");
        assert_eq!(
            config["permissions"],
            json!([{ "action": "shell", "resource": "git push *", "effect": "deny" }])
        );
        assert_eq!(config["plugins"], json!([format!("{dir}/opencode-plugin")]));
        assert_eq!(config["instructions"], json!([format!("{dir}/system.md")]));
        let plugin = &spec
            .files
            .iter()
            .find(|(p, _)| p.ends_with("opencode-plugin/index.ts"))
            .unwrap()
            .1;
        assert!(plugin.contains(r#"const SESSION: string = "ses_u-1";"#));
        assert!(plugin.contains(&format!(
            r#"const LOG: string = "{dir}/opencode/ses_u-1.jsonl";"#
        )));

        // A resumed id keeps its prefix; no message, no prompt.
        let resumed = OpenCode.command(&Launch {
            resume: Some("ses_u-1".into()),
            ..Launch::default()
        });
        assert_eq!(
            resumed.args,
            ["--standalone", "--auto", "--session", "ses_u-1"]
        );
    }

    #[test]
    fn reads_the_log() {
        let h = OpenCode;
        let line = |t: &str, data: &str| {
            format!(r#"{{"id":"ev1","created":1,"type":"{t}","durable":{{}},"data":{data}}}"#)
        };
        assert!(matches!(
            &h.parse_line(&line("session.text.ended", r#"{"sessionID":"ses_1","assistantMessageID":"m","ordinal":0,"text":"Writing it."}"#))[0],
            AgentEvent::Text { text } if text == "Writing it."
        ));
        assert!(matches!(
            &h.parse_line(&line("session.tool.called", r#"{"sessionID":"ses_1","id":"t1","name":"write","input":{"path":"a.ts"},"executed":true}"#))[0],
            AgentEvent::Tool { id, name, input } if id == "t1" && name == "write" && input["path"] == "a.ts"
        ));
        assert_eq!(
            h.parse_line(&line(
                "session.tool.success",
                r#"{"sessionID":"ses_1","id":"t1","content":[{"type":"text","text":"ok"}],"executed":true}"#
            )),
            vec![AgentEvent::ToolResult {
                id: "t1".into(),
                ok: true,
                output: "ok".into()
            }]
        );
        let usage = h.parse_line(&line(
            "session.step.ended",
            r#"{"sessionID":"ses_1","finish":"stop","cost":0.02,"tokens":{"input":10,"output":5,"reasoning":3,"cache":{"read":100,"write":7}}}"#,
        ));
        assert_eq!(
            usage,
            vec![AgentEvent::Usage {
                key: "ev1".into(),
                usage: Usage {
                    input: 10,
                    output: 8,
                    cache_read: 100,
                    cache_write: 7
                },
                cost: Some(0.02),
            }]
        );
        assert_eq!(
            h.parse_line(&line(
                "session.execution.interrupted",
                r#"{"sessionID":"ses_1","reason":"user"}"#
            )),
            vec![AgentEvent::Interrupted]
        );
    }

    #[test]
    fn reads_its_hooks() {
        let stop = OpenCode.parse_hook(
            "stop",
            &json!({ "session_id": "ses_1", "transcript_path": "/s/opencode/ses_1.jsonl", "last_assistant_message": "Done." }),
        );
        assert!(matches!(&stop[0], AgentEvent::Init { cli_session, .. } if cli_session == "ses_1"));
        assert!(
            matches!(stop.last(), Some(AgentEvent::TurnEnd(end)) if end.text.as_deref() == Some("Done."))
        );
    }
}
