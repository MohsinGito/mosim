//! Pi, interactive: the real `pi` screen in the session's terminal, as a coding agent. Mosim gives
//! it two files in the session folder: the brief (`system.md`, appended to its system prompt) and
//! one extension (`mosim.ts`) that calls Mosim's hooks: session start, prompt, the pre-write
//! snapshot, the command guard and the turn end. Its session log (`<session>/pi/*.jsonl`) carries
//! the tools, the tokens and the CLI's own cost per request, so Mosim prices nothing. Pi never
//! asks before a tool call; the guard still blocks.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::harness::{
    AgentEvent, CommandSpec, Harness, Launch, Role, TurnEnd, UpdatePlan, Usage, VersionSource,
    clip, default_update, env_dir, home,
};

pub struct Pi;

const MAX_OUTPUT: usize = 2000;
const PACKAGE: &str = "@earendil-works/pi-coding-agent";

fn usage_event(key: &str, u: &Value) -> AgentEvent {
    let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
    AgentEvent::Usage {
        key: key.to_owned(),
        usage: Usage {
            input: n("input"),
            output: n("output"),
            cache_read: n("cacheRead"),
            cache_write: n("cacheWrite"),
        },
        cost: u
            .pointer("/cost/total")
            .and_then(Value::as_f64)
            .filter(|c| c.is_finite() && *c >= 0.0),
    }
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter(|p| p.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// The extension that calls Mosim's hooks. Each hook gets JSON on stdin the way Claude Code's do
/// (`session_id`, `transcript_path`, `tool_name`/`tool_input`), so `mosim session hook`,
/// `snapshot` and `guard` read it unchanged. The guard blocks a command when it exits 2.
fn extension(launch: &Launch) -> String {
    let js = |v: &Value| serde_json::to_string(v).unwrap_or_else(|_| "null".into());
    let hook = js(&json!(launch.hook));
    let snapshot = js(&json!(launch.snapshot_hook));
    let guard = js(&json!(launch.guard_hook));
    format!(
        r#"// Written by Mosim for one session: calls Mosim's hooks. Don't edit.
import {{ spawnSync }} from "node:child_process";

const HOOK: string[] | null = {hook};
const SNAPSHOT: string | null = {snapshot};
const GUARD: string | null = {guard};

function run(argv: string[], input: unknown) {{
  return spawnSync(argv[0], argv.slice(1), {{
    input: JSON.stringify(input),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 10_000,
  }});
}}

function hook(kind: string, payload: Record<string, unknown>) {{
  return HOOK ? run([...HOOK, kind], payload) : undefined;
}}

/** What Mosim's prompt hook adds out of sight (where the user is, what changed on a board). */
function added(out: string | undefined): string | undefined {{
  try {{
    return JSON.parse(out ?? "").hookSpecificOutput?.additionalContext || undefined;
  }} catch {{
    return undefined;
  }}
}}

function where(ctx: any) {{
  const sm = ctx?.sessionManager;
  return {{ session_id: sm?.getSessionId?.(), transcript_path: sm?.getSessionFile?.() }};
}}

export default function (pi: any) {{
  let last = "";
  pi.on("session_start", async (_event: any, ctx: any) => {{
    hook("start", where(ctx));
  }});
  pi.on("before_agent_start", async (event: any, ctx: any) => {{
    if (event.messageType !== "user") return undefined;
    const note = added(hook("prompt", {{ ...where(ctx), prompt: event.prompt }})?.stdout);
    // A message only the agent sees, sent with the user's.
    return note ? {{ message: {{ customType: "mosim", content: note, display: false }} }} : undefined;
  }});
  pi.on("tool_call", async (event: any) => {{
    const call = {{ tool_name: event.toolName, tool_input: event.input }};
    if (SNAPSHOT && (event.toolName === "write" || event.toolName === "edit")) {{
      run(["sh", "-c", SNAPSHOT], call);
    }}
    if (GUARD && event.toolName === "bash") {{
      const r = run(["sh", "-c", GUARD], call);
      if (r.status === 2) return {{ block: true, reason: (r.stderr || "Blocked by Mosim").trim() }};
    }}
    return undefined;
  }});
  pi.on("agent_end", async (event: any) => {{
    const msg = [...(event.messages ?? [])].reverse().find((m: any) => m?.role === "assistant");
    if (msg) {{
      last = (msg.content ?? [])
        .filter((b: any) => b?.type === "text")
        .map((b: any) => b.text)
        .join("\n");
    }}
  }});
  // Settled is the real end: no retry or queued message follows. An interrupted turn isn't an
  // end: the log says so and the CLI stays open.
  pi.on("agent_settled", async (event: any, ctx: any) => {{
    if (event.aborted) return;
    hook("stop", {{ ...where(ctx), last_assistant_message: last }});
  }});
}}
"#
    )
}

impl Harness for Pi {
    fn id(&self) -> &'static str {
        "pi"
    }

    fn label(&self) -> &'static str {
        "Pi"
    }

    fn binary(&self) -> &'static str {
        "pi"
    }

    fn roles(&self) -> &'static [Role] {
        &[Role::Coding]
    }

    /// Where its install script puts it (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`).
    fn known_installs(&self) -> Vec<PathBuf> {
        let Some(dir) =
            env_dir("PI_CODING_AGENT_DIR").or_else(|| home().map(|h| h.join(".pi/agent")))
        else {
            return Vec::new();
        };
        let name = if cfg!(windows) { "pi.cmd" } else { "pi" };
        vec![dir.join("bin").join(name)]
    }

    fn npm_package(&self) -> Option<&'static str> {
        Some(PACKAGE)
    }

    /// Pi updates itself (`pi update`); Homebrew's copy is Homebrew's to update.
    fn update_plan(&self, program: &Path) -> Option<UpdatePlan> {
        let plan = default_update(program, PACKAGE)?;
        Some(match plan.source {
            VersionSource::Npm(_) => UpdatePlan {
                command: vec![program.display().to_string(), "update".to_owned()],
                ..plan
            },
            _ => plan,
        })
    }

    fn command(&self, launch: &Launch) -> CommandSpec {
        let dir = &launch.session_dir;
        let mut files = Vec::new();
        let mut args: Vec<String> = vec![
            // Only Mosim's extension loads, so nothing the user installed changes a session.
            "--no-extensions".into(),
            "--session-dir".into(),
            dir.join("pi").display().to_string(),
        ];
        if let Some(skills) = launch
            .agent_dir
            .as_ref()
            .map(|d| d.join("skills"))
            .filter(|d| d.is_dir())
        {
            args.push("--skill".into());
            args.push(skills.display().to_string());
        }
        if launch.hook.is_some() || launch.snapshot_hook.is_some() || launch.guard_hook.is_some() {
            let ext = dir.join("mosim.ts");
            files.push((ext.clone(), extension(launch)));
            args.push("-e".into());
            args.push(ext.display().to_string());
        }
        if !launch.system.trim().is_empty() {
            // A path to an existing file is read as the file, so the brief never lands on the
            // command line.
            let system = dir.join("system.md");
            files.push((system.clone(), launch.system.clone()));
            args.push("--append-system-prompt".into());
            args.push(system.display().to_string());
        }
        if let Some(id) = &launch.resume {
            args.push("--session".into());
            args.push(id.clone());
        } else {
            if let Some(id) = &launch.new_session {
                args.push("--session-id".into());
                args.push(id.clone());
            }
            // `@<path>` attaches a file (an image) to the first message.
            args.extend(launch.images.iter().map(|p| format!("@{}", p.display())));
        }
        if !launch.message.trim().is_empty() {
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
        let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
        match v.get("type").and_then(Value::as_str) {
            Some("session") => s(&v, "id").map_or_else(Vec::new, |cli_session| {
                vec![AgentEvent::Init {
                    cli_session,
                    model: None,
                }]
            }),
            // Requests outside the conversation (cache warming, summaries): only tokens and cost.
            Some("usage" | "compaction" | "branch_summary") => {
                match (s(&v, "id"), v.get("usage")) {
                    (Some(key), Some(u)) => vec![usage_event(&key, u)],
                    _ => Vec::new(),
                }
            }
            Some("message") => {
                let Some(m) = v.get("message") else {
                    return Vec::new();
                };
                match m.get("role").and_then(Value::as_str) {
                    Some("assistant") => {
                        let mut out = Vec::new();
                        if let (Some(key), Some(u)) = (s(&v, "id"), m.get("usage")) {
                            out.push(usage_event(&key, u));
                        }
                        for part in m
                            .get("content")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                        {
                            match part.get("type").and_then(Value::as_str) {
                                Some("text") => {
                                    let text = s(part, "text").unwrap_or_default();
                                    if !text.trim().is_empty() {
                                        out.push(AgentEvent::Text { text });
                                    }
                                }
                                Some("toolCall") => out.push(AgentEvent::Tool {
                                    id: s(part, "id").unwrap_or_default(),
                                    name: s(part, "name").unwrap_or_default(),
                                    input: part.get("arguments").cloned().unwrap_or(Value::Null),
                                }),
                                _ => {}
                            }
                        }
                        match m.get("stopReason").and_then(Value::as_str) {
                            Some("aborted") => out.push(AgentEvent::Interrupted),
                            Some("error") => out.push(AgentEvent::Error {
                                message: s(m, "errorMessage")
                                    .unwrap_or_else(|| "Pi stopped with an error".to_owned()),
                            }),
                            _ => {}
                        }
                        out
                    }
                    Some("toolResult") => vec![AgentEvent::ToolResult {
                        id: s(m, "toolCallId").unwrap_or_default(),
                        ok: m.get("isError").and_then(Value::as_bool) != Some(true),
                        output: clip(
                            &text_of(m.get("content").unwrap_or(&Value::Null)),
                            MAX_OUTPUT,
                        ),
                    }],
                    _ => Vec::new(),
                }
            }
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
            out.push(AgentEvent::Log {
                path: PathBuf::from(path),
            });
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
            images: vec!["/p/ref.png".into()],
            new_session: Some("u-1".into()),
            hook: Some(vec!["/bin/mosim".into(), "session".into(), "hook".into()]),
            snapshot_hook: Some("mosim session snapshot".into()),
            guard_hook: Some("mosim session guard".into()),
            ..Launch::default()
        }
    }

    #[test]
    fn builds_a_command() {
        let spec = Pi.command(&launch());
        let args = spec.args.join(" ");
        let dir = "/p/.mosim/local/sessions/s1";
        assert!(args.contains(&format!("--session-dir {dir}/pi")), "{args}");
        assert!(args.contains(&format!("-e {dir}/mosim.ts")));
        assert!(args.contains(&format!("--append-system-prompt {dir}/system.md")));
        assert!(args.contains("--no-extensions") && args.contains("--session-id u-1"));
        assert!(!args.contains("--model") && !args.contains("--thinking"));
        let n = spec.args.len();
        assert_eq!(&spec.args[n - 2..], &["@/p/ref.png", "# Task\nBuild it"]);
        let ext = &spec
            .files
            .iter()
            .find(|(p, _)| p.ends_with("mosim.ts"))
            .unwrap()
            .1;
        assert!(ext.contains(r#"const GUARD: string | null = "mosim session guard";"#));
        for event in [
            "session_start",
            "before_agent_start",
            "tool_call",
            "agent_end",
            "agent_settled",
        ] {
            assert!(ext.contains(&format!("pi.on(\"{event}\"")), "{event}");
        }

        let resumed = Pi.command(&Launch {
            resume: Some("u-1".into()),
            message: "again".into(),
            ..Launch::default()
        });
        let n = resumed.args.len();
        assert_eq!(&resumed.args[n - 3..], &["--session", "u-1", "again"]);
        assert!(!resumed.args.contains(&"-e".to_owned()));
    }

    #[test]
    fn reads_the_log() {
        let h = Pi;
        assert!(matches!(
            &h.parse_line(r#"{"type":"session","version":3,"id":"u-1","cwd":"/p"}"#)[0],
            AgentEvent::Init { cli_session, .. } if cli_session == "u-1"
        ));
        let msg = h.parse_line(
            r#"{"type":"message","id":"e7","parentId":null,"message":{"role":"assistant","content":[{"type":"text","text":"Writing it."},{"type":"toolCall","id":"t1","name":"write","arguments":{"path":"src/a.ts","content":"x"}}],"usage":{"input":10,"output":5,"cacheRead":100,"cacheWrite":0,"cost":{"total":0.0123}},"stopReason":"toolUse"}}"#,
        );
        assert!(
            matches!(&msg[0], AgentEvent::Usage { cost: Some(c), usage, .. } if (*c - 0.0123).abs() < 1e-12 && usage.cache_read == 100)
        );
        assert!(matches!(&msg[1], AgentEvent::Text { text } if text == "Writing it."));
        assert!(
            matches!(&msg[2], AgentEvent::Tool { name, input, .. } if name == "write" && input["path"] == "src/a.ts")
        );
        let result = h.parse_line(
            r#"{"type":"message","id":"e8","message":{"role":"toolResult","toolCallId":"t1","toolName":"write","content":[{"type":"text","text":"ok"}],"isError":false}}"#,
        );
        assert_eq!(
            result,
            vec![AgentEvent::ToolResult {
                id: "t1".into(),
                ok: true,
                output: "ok".into()
            }]
        );
        let side = h.parse_line(
            r#"{"type":"usage","id":"f6","kind":"cache_warm","usage":{"input":0,"output":0,"cacheRead":50000,"cacheWrite":0,"cost":{"total":0.015}}}"#,
        );
        assert!(matches!(&side[0], AgentEvent::Usage { key, .. } if key == "f6"));
        let stopped = h.parse_line(
            r#"{"type":"message","id":"e10","message":{"role":"assistant","content":[],"stopReason":"aborted"}}"#,
        );
        assert_eq!(stopped, vec![AgentEvent::Interrupted]);
    }

    #[test]
    fn reads_its_hooks() {
        let h = Pi;
        let start = h.parse_hook(
            "start",
            &json!({ "session_id": "u-1", "transcript_path": "/p/s1/pi/x.jsonl" }),
        );
        assert!(matches!(&start[1], AgentEvent::Log { path } if path.ends_with("x.jsonl")));
        let stop = h.parse_hook("stop", &json!({ "last_assistant_message": "Done." }));
        assert!(
            matches!(stop.last(), Some(AgentEvent::TurnEnd(end)) if end.text.as_deref() == Some("Done."))
        );
    }
}
