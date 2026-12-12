//! `mosim cost` (doc 10 cost control) and `mosim session …`: list, show, wait for, stop and tell
//! agent sessions, and the hooks the session runner installs in agent CLIs: `snapshot`
//! (pre-write), `guard` (pre-shell) and `hook` (session start, prompt and turn end).

use std::io::Read as _;

use anyhow::{Context, Result};
use clap::Subcommand;
use mosim_engine::sessions::{self, cost, transcript};
use mosim_engine::settings::Settings;

use serde_json::json;

use crate::agent::{ProjectArgs, open_project, print_json};
use crate::daemon_client;

#[derive(Debug, Subcommand)]
pub enum SessionCommand {
    /// The latest sessions: status, agent, cost, title.
    List {
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// One session's transcript, one line per entry.
    Show { id: String },
    /// Wait until agents finish. No ids: the ones this session started (`MOSIM_SESSION`), or
    /// every running one outside a session. Exit 0 when all are finished, 3 when some are still
    /// running after `timeout` seconds (run it again).
    Wait {
        ids: Vec<String>,
        #[arg(long, default_value_t = 100)]
        timeout: u64,
    },
    /// Stop agents you started (`MOSIM_SESSION`): their CLI ends, what they already made stays.
    /// Outside a session, any agent.
    Stop {
        #[arg(required = true)]
        ids: Vec<String>,
    },
    /// Tell an agent you started something while it works (a fix to its brief, "stop after this
    /// one"): it reads it as its next message, like the user typing in its terminal.
    Tell { id: String, text: String },
    /// Keep a file as it is before an agent writes it (the pre-write hook). Reads the tool
    /// call as JSON on stdin; the session is `MOSIM_SESSION`.
    #[command(hide = true)]
    Snapshot,
    /// Block a release command before it runs (the pre-shell hook). Reads the tool call as
    /// JSON on stdin; exits 2 with the reason on stderr when the command is blocked.
    #[command(hide = true)]
    Guard,
    /// Tell the session runner about a CLI event (`start`, `prompt`, `stop`, `notify`): appends
    /// it to `MOSIM_HOOKS`. The CLI's JSON is the last argument (Codex) or stdin (Claude Code, OMP).
    /// Prints nothing and always exits 0, so it never changes what the agent does.
    #[command(hide = true)]
    Hook {
        kind: String,
        payload: Option<String>,
    },
}

fn settings() -> Settings {
    let dir = std::env::var_os("MOSIM_DATA_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| dirs_home().map(|h| h.join(".mosim")))
        .unwrap_or_default();
    Settings::load(&dir.join("settings.json"))
}

fn dirs_home() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(std::path::PathBuf::from)
}

/// `mosim cost`.
pub fn cmd_cost(args: &ProjectArgs) -> Result<bool> {
    let project = open_project(args)?;
    let report = cost::report(&project, &settings());
    if args.json {
        print_json(&report)?;
        return Ok(true);
    }
    let budget = |b: Option<f64>| b.map_or_else(|| "no limit".to_owned(), |b| format!("${b:.2}"));
    println!(
        "today ${:.2} ({}) · week ${:.2} · all ${:.2} · {} sessions, {} running",
        report.today,
        budget(report.per_day_budget),
        report.week,
        report.total,
        report.sessions,
        report.running
    );
    for (title, rows) in [
        ("by section", &report.by_section),
        ("by agent", &report.by_agent),
        ("by job", &report.by_job),
    ] {
        if rows.is_empty() {
            continue;
        }
        println!("{title}:");
        for r in rows.iter().take(8) {
            // A row whose CLI reports no cost has nothing measured to show.
            let cost = if r.unmeasured == r.sessions && r.cost == 0.0 {
                "not measured".to_owned()
            } else {
                format!("${:>7.2}", r.cost)
            };
            println!("  {:<22} {cost:>12} · {} sessions", r.key, r.sessions);
        }
    }
    Ok(true)
}

/// A session's cost, or "not measured" when its CLI reports none and nothing paid was added.
fn cost_text(r: &sessions::SessionRecord) -> String {
    if !r.cost_known && r.cost == 0.0 {
        "not measured".to_owned()
    } else {
        format!("${:.2}", r.cost)
    }
}

/// `mosim session …`.
pub fn cmd_session(args: &ProjectArgs, command: SessionCommand) -> Result<bool> {
    match command {
        SessionCommand::List { limit } => {
            let project = open_project(args)?;
            let list = sessions::shown(&project);
            if list.is_empty() {
                println!("No sessions yet. Start one from the Make dock, the Board or a job.");
            }
            for r in list.iter().take(limit) {
                println!(
                    "{}  {:<8} {:<11} {:>12}  {}.{}  {}",
                    r.id,
                    format!("{:?}", r.status).to_lowercase(),
                    r.harness,
                    cost_text(r),
                    r.section,
                    r.job,
                    r.title
                );
            }
            Ok(true)
        }
        SessionCommand::Show { id } => {
            let project = open_project(args)?;
            let view = transcript::view(&project, &id)?;
            let r = &view.record;
            println!(
                "{} · {}.{} · {} · {:?} · {} · {} turns",
                r.title,
                r.section,
                r.job,
                r.harness,
                r.status,
                cost_text(r),
                r.turns
            );
            for e in &view.entries {
                let line = match e {
                    transcript::Entry::Brief { message, .. } => {
                        format!("brief: {}", first(message))
                    }
                    transcript::Entry::User { text, .. } => format!("you: {}", first(text)),
                    transcript::Entry::Text { text, .. } => format!("agent: {}", first(text)),
                    transcript::Entry::Tool { summary, ok, .. } => format!(
                        "  {} {summary}",
                        match ok {
                            Some(true) => "✓",
                            Some(false) => "✗",
                            None => "…",
                        }
                    ),
                    transcript::Entry::Mosim { text, .. } => format!("mosim: {}", first(text)),
                    transcript::Entry::Spend {
                        source,
                        usd,
                        estimated,
                        detail,
                        ..
                    } => format!(
                        "spend · {source} {}${usd:.3} · {detail}",
                        if *estimated { "~" } else { "" }
                    ),
                    transcript::Entry::Turn { cost, error, .. } => match error {
                        Some(e) => format!("turn failed: {e}"),
                        None => format!("turn · ${:.2}", cost.unwrap_or(0.0)),
                    },
                };
                println!("{line}");
            }
            Ok(true)
        }
        SessionCommand::Wait { ids, timeout } => {
            let project = open_project(args)?;
            wait(&project, &ids, timeout)
        }
        SessionCommand::Stop { ids } => stop(&open_project(args)?, &ids),
        SessionCommand::Tell { id, text } => tell(&open_project(args)?, &id, &text),
        SessionCommand::Guard => {
            let mut input = String::new();
            std::io::stdin().read_to_string(&mut input)?;
            if let Some(why) = guard(&input) {
                // Exit 2 makes Claude Code skip the tool call and show the agent the reason.
                eprintln!("Blocked by Mosim: {why}.");
                std::process::exit(2);
            }
            Ok(true)
        }
        SessionCommand::Hook { kind, payload } => {
            if let Err(err) = hook(&kind, payload) {
                tracing::warn!(%err, "session hook");
            }
            Ok(true)
        }
        SessionCommand::Snapshot => {
            // A hook must never block the agent: problems are logged, the exit code is 0.
            if let Err(err) = snapshot(args) {
                tracing::warn!(%err, "snapshot hook");
            }
            Ok(true)
        }
    }
}

/// `mosim session wait`: polls `session.json` until the sessions are no longer working.
fn wait(project: &mosim_project::Project, ids: &[String], timeout: u64) -> Result<bool> {
    let me = std::env::var("MOSIM_SESSION").ok();
    let mine = |r: &sessions::SessionRecord| {
        if !ids.is_empty() {
            ids.contains(&r.id)
        } else if let Some(me) = &me {
            r.spawned_by.as_deref() == Some(me.as_str())
        } else {
            r.status.is_active()
        }
    };
    let started = std::time::Instant::now();
    loop {
        let list: Vec<_> = sessions::list(project)
            .into_iter()
            .filter(|r| mine(r))
            .collect();
        if let Some(missing) = ids.iter().find(|id| !list.iter().any(|r| &&r.id == id)) {
            anyhow::bail!("no session {missing} (mosim session list)");
        }
        let running = list.iter().filter(|r| r.status.is_active()).count();
        if running == 0 {
            if list.is_empty() {
                println!("no agents to wait for");
            }
            for r in &list {
                println!(
                    "{}  {:<8} {}",
                    r.id,
                    format!("{:?}", r.status).to_lowercase(),
                    r.title
                );
            }
            return Ok(true);
        }
        if started.elapsed() > std::time::Duration::from_secs(timeout) {
            println!("{running} still running: run mosim session wait again");
            std::process::exit(3);
        }
        std::thread::sleep(std::time::Duration::from_secs(2));
    }
}

/// `mosim session stop`: each session's status after it stopped.
fn stop(project: &mosim_project::Project, ids: &[String]) -> Result<bool> {
    for id in ids {
        let record = control(project, id, "session.stop", json!({}))?;
        println!(
            "{id}  {}  {}",
            format!("{:?}", record.status).to_lowercase(),
            record.title
        );
    }
    Ok(true)
}

/// `mosim session tell`: the text goes in as the session's next message.
fn tell(project: &mosim_project::Project, id: &str, text: &str) -> Result<bool> {
    control(project, id, "session.reply", json!({ "text": text }))?;
    println!("{id} got it: it reads it as its next message");
    Ok(true)
}

/// Sends `method` for one session, after checking this agent may: it started it, or the call
/// isn't from an agent. An agent never stops itself, its parent or the user's other sessions.
pub(crate) fn control(
    project: &mosim_project::Project,
    id: &str,
    method: &str,
    mut params: serde_json::Value,
) -> Result<sessions::SessionRecord> {
    let record = sessions::load(project, id)
        .with_context(|| format!("no session {id} (mosim session list)"))?;
    let me = std::env::var("MOSIM_SESSION").ok();
    if let Some(me) = &me
        && record.spawned_by.as_deref() != Some(me.as_str())
    {
        anyhow::bail!("{id} wasn't started by you: only the user can change it (from Mosim)");
    }
    params["by"] = json!(me);
    params["project"] = json!(daemon_client::open_project(project.root())?);
    params["id"] = json!(id);
    let value = daemon_client::call(method, &params)?;
    Ok(serde_json::from_value(value)?)
}

/// Why the hook's shell call is blocked, or `None`. Input that isn't a tool call with a
/// command is let through: the stream check in the runner still sees every command.
fn guard(input: &str) -> Option<String> {
    let call: serde_json::Value = serde_json::from_str(input).ok()?;
    let command = call
        .get("tool_input")
        .unwrap_or(&call)
        .get("command")?
        .as_str()?;
    sessions::blocked_command(command)
}

fn first(text: &str) -> String {
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    if line.chars().count() > 100 {
        format!("{}…", line.chars().take(100).collect::<String>())
    } else {
        line.to_owned()
    }
}

fn hook(kind: &str, payload: Option<String>) -> Result<()> {
    use std::io::Write as _;
    let file = std::env::var_os("MOSIM_HOOKS").context("MOSIM_HOOKS is not set")?;
    let text = if let Some(p) = payload {
        p
    } else {
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input)?;
        input
    };
    let payload: serde_json::Value =
        serde_json::from_str(text.trim()).unwrap_or(serde_json::Value::Null);
    if kind == "status" {
        // Never fails the agent's screen: a problem here is only logged.
        if let Err(err) = status_cost(std::path::Path::new(&file), &payload) {
            tracing::warn!(%err, "could not keep the agent's cost");
        }
        print!("{}", own_status_line(&text));
        return Ok(());
    }
    let line = serde_json::json!({ "kind": kind, "payload": payload });
    let mut out = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file)?;
    // One write per line, so calls from parallel hooks never interleave.
    out.write_all(format!("{line}\n").as_bytes())?;
    if kind == "prompt" {
        // Never fails the agent: a problem here is only logged.
        if let Err(err) = prompt_here(std::path::Path::new(&file), &payload) {
            tracing::warn!(%err, "could not add where the user is to the prompt");
        }
    }
    Ok(())
}

/// Claude Code's status line redraws often: only a new cost goes into `hooks.jsonl`, as
/// `{"cost":{"total_cost_usd":…}}` (the rest of its payload is screen detail Mosim doesn't keep).
fn status_cost(hooks: &std::path::Path, payload: &serde_json::Value) -> Result<()> {
    use std::io::Write as _;
    let Some(total) = payload
        .pointer("/cost/total_cost_usd")
        .and_then(serde_json::Value::as_f64)
    else {
        return Ok(());
    };
    let last_file = hooks.with_file_name("status.cost");
    let total_text = format!("{total}");
    if std::fs::read_to_string(&last_file).is_ok_and(|t| t == total_text) {
        return Ok(());
    }
    let line = serde_json::json!({
        "kind": "status",
        "payload": { "cost": { "total_cost_usd": total } },
    });
    let mut out = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(hooks)?;
    out.write_all(format!("{line}\n").as_bytes())?;
    std::fs::write(&last_file, total_text)?;
    Ok(())
}

/// The status line the user set for Claude Code (`statusLine.command` in their own
/// `settings.json`), run on the same input, so a Mosim session's screen looks as theirs does.
/// Empty when they set none.
fn own_status_line(input: &str) -> String {
    use std::io::Write as _;
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| std::path::Path::new(&h).join(".claude")));
    let Some(command) = dir
        .and_then(|d| std::fs::read_to_string(d.join("settings.json")).ok())
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| {
            v.pointer("/statusLine/command")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        })
        .filter(|c| !c.trim().is_empty())
    else {
        return String::new();
    };
    let Ok(mut child) = std::process::Command::new("sh")
        .args(["-c", &command])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
    else {
        return String::new();
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input.as_bytes());
    }
    child
        .wait_with_output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default()
}

/// What each Studio work the user dragged into the message (`@work:<rel>`) is, so the agent
/// knows at once what "the second one" or "all three" means. `session` is
/// `<root>/.mosim/local/sessions/<id>`.
fn pointed_works(session: &std::path::Path, prompt: &str) -> Option<String> {
    let refs: Vec<&str> = prompt
        .split_whitespace()
        .filter_map(|w| w.strip_prefix("@work:"))
        .map(|r| r.trim_end_matches([',', '.', ';', ':', ')', '?', '!']))
        .collect();
    if refs.is_empty() {
        return None;
    }
    let root = session.ancestors().nth(4)?;
    let project = mosim_project::Project::open(root).ok()?;
    let lines: Vec<String> = refs
        .iter()
        .filter_map(|r| {
            mosim_engine::studio::describe_work(&project, r).map(|d| format!("- @work:{r} is {d}"))
        })
        .collect();
    (!lines.is_empty()).then(|| format!("Studio work the user pointed at:\n{}", lines.join("\n")))
}

/// What changed on the boards this session reads (its own, and its release's plan board) since it
/// last read them, one short line each. `session` is `<root>/.mosim/local/sessions/<id>`.
fn board_changes(session: &std::path::Path) -> Vec<String> {
    let Some(id) = session.file_name().and_then(|n| n.to_str()) else {
        return Vec::new();
    };
    let Some(local) = session.parent().and_then(std::path::Path::parent) else {
        return Vec::new();
    };
    let Some(root) = local.parent().and_then(std::path::Path::parent) else {
        return Vec::new();
    };
    let Ok(project) = mosim_project::Project::open(root) else {
        return Vec::new();
    };
    let release = std::fs::read_to_string(session.join("session.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .filter(|v| v.get("section").and_then(serde_json::Value::as_str) == Some("release"))
        .and_then(|v| {
            v.get("item")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        });
    [Some(id.to_owned()), release]
        .into_iter()
        .flatten()
        .filter_map(|key| {
            let dir = mosim_engine::board::dir_of(&project, &key).ok()?;
            mosim_engine::board::read::changes(root, local, &dir, &key, id)
                .ok()
                .flatten()
        })
        .collect()
}

/// `hooks` is `<root>/.mosim/local/sessions/<id>/hooks.jsonl`. Adds, out of sight, where the
/// user is (when it changed) and anything Mosim queued for this message (doc 31).
fn prompt_here(hooks: &std::path::Path, payload: &serde_json::Value) -> Result<()> {
    let dir = hooks.parent().context("MOSIM_HOOKS has no folder")?;
    let prompt = payload
        .get("prompt")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let mut parts: Vec<String> = Vec::new();
    if let Some(note) = sessions::take_pending_context(dir) {
        parts.push(note);
    }
    // Comments whose tags are still in the message (doc 32); the ones deleted there go nowhere.
    let comments = sessions::take_comments(dir, prompt);
    let has_comments = comments.is_some();
    if let Some(comments) = comments {
        parts.push(comments);
    }
    parts.extend(board_changes(dir));
    if let Some(note) = pointed_works(dir, prompt) {
        parts.push(note);
    }
    // Each comment says where it was drawn; where they are now would only blur that (doc 33).
    let here = (!has_comments).then(|| sessions::here_line(dir)).flatten();
    if let Some(line) = here {
        let sent_file = dir.join("here.sent");
        let sent = std::fs::read_to_string(&sent_file).ok();
        if let Some(add) =
            mosim_engine::prompts::here::addition(Some(&line), sent.as_deref(), prompt)
        {
            parts.push(add);
        }
        // Written either way, so the same place is never sent twice.
        std::fs::write(&sent_file, &line)?;
    }
    if !parts.is_empty() {
        println!(
            "{}",
            json!({ "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": parts.join("\n\n"),
            } })
        );
    }
    Ok(())
}

/// `mosim done` / `mosim handoff`: marks how this turn ends, beside the session's hooks.
pub fn cmd_end(ending: sessions::Ending) -> Result<bool> {
    let hooks = std::env::var_os("MOSIM_HOOKS")
        .context("not in a Mosim session (MOSIM_HOOKS is not set)")?;
    let dir = std::path::Path::new(&hooks)
        .parent()
        .context("MOSIM_HOOKS has no folder")?;
    sessions::mark_ending(dir, ending)?;
    println!("Noted. End your turn now; Mosim takes it from here.");
    Ok(true)
}

fn snapshot(args: &ProjectArgs) -> Result<()> {
    let id = std::env::var("MOSIM_SESSION").context("MOSIM_SESSION is not set")?;
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let call: serde_json::Value = serde_json::from_str(&input).context("hook input is not JSON")?;
    let tool_input = call.get("tool_input").unwrap_or(&call);
    let Some(path) = ["file_path", "notebook_path", "path"]
        .iter()
        .find_map(|k| tool_input.get(*k).and_then(serde_json::Value::as_str))
    else {
        return Ok(());
    };
    let project = open_project(args)?;
    sessions::snapshot_current(&project, &id, path)?;
    Ok(())
}

#[cfg(test)]
mod here_tests {
    use super::*;

    #[test]
    fn reads_here_json_and_tracks_what_was_sent() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path().join("local");
        let session = local.join("sessions/s1");
        std::fs::create_dir_all(&session).unwrap();
        assert_eq!(sessions::here_line(&session), None);
        std::fs::write(local.join("here.json"), r#"{"line":"In Play.","at":1}"#).unwrap();
        let hooks = session.join("hooks.jsonl");
        prompt_here(&hooks, &json!({ "prompt": "hi" })).unwrap();
        assert_eq!(
            std::fs::read_to_string(session.join("here.sent")).unwrap(),
            "In Play."
        );
        // A prompt that already says it still marks it sent.
        std::fs::remove_file(session.join("here.sent")).unwrap();
        prompt_here(&hooks, &json!({ "prompt": "In Play. go" })).unwrap();
        assert!(session.join("here.sent").exists());
    }

    #[test]
    fn a_pick_on_a_sessions_board_is_told_to_that_session_only() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path().join("local");
        let (s1, s2) = (local.join("sessions/s1"), local.join("sessions/s2"));
        std::fs::create_dir_all(&s1).unwrap();
        std::fs::create_dir_all(&s2).unwrap();
        let here = |key: &str| {
            let v = json!({ "line": "In Play.", "board": { "key": key, "line": "On the board." } });
            std::fs::write(local.join("here.json"), v.to_string()).unwrap();
        };
        here("s1");
        assert_eq!(
            sessions::here_line(&s1).as_deref(),
            Some("In Play. On the board.")
        );
        assert_eq!(sessions::here_line(&s2).as_deref(), Some("In Play."));
        // A release's board is on screen as they talk: whoever they talk to hears of it.
        here("v0-2");
        assert_eq!(
            sessions::here_line(&s2).as_deref(),
            Some("In Play. On the board.")
        );
    }
}
