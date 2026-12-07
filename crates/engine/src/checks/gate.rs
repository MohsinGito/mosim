//! The gate: the game's own typecheck, tests and build, from `project.json`.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime};

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{CheckKind, CheckReport, CheckStatus, Issue, Severity, elapsed_ms, ran_at};

/// Lines of output kept per failing step.
const TAIL_LINES: usize = 40;

/// Set by the runtime's live link (`LINK_MARKER` in `runtime/src/core/link.ts`). Production
/// builds must not contain it (doc 04).
pub const LINK_MARKER: &str = "__mosim_live_link__";

/// One gate command's result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GateStep {
    pub cmd: String,
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub duration_ms: u32,
    /// The last lines of output (stdout and stderr), for failures.
    pub tail: String,
    pub timed_out: bool,
}

fn shell(cmd: &str) -> Command {
    if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", cmd]);
        c
    } else {
        let mut c = Command::new("sh");
        c.args(["-c", cmd]);
        c
    }
}

/// Runs one command in the project root, killing it after `timeout`.
fn run_step(project: &Project, cmd: &str, timeout: Duration) -> GateStep {
    let started = Instant::now();
    let child = shell(&format!("{cmd} 2>&1"))
        .current_dir(project.root())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("CI", "1")
        .env("FORCE_COLOR", "0")
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(err) => {
            return GateStep {
                cmd: cmd.to_owned(),
                ok: false,
                exit_code: None,
                duration_ms: elapsed_ms(started),
                tail: format!("failed to start: {err}"),
                timed_out: false,
            };
        }
    };
    let mut stdout = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(out) = stdout.as_mut() {
            let _ = out.read_to_end(&mut buf);
        }
        buf
    });
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() > timeout => {
                timed_out = true;
                let _ = child.kill();
                break child.wait().ok();
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(_) => break None,
        }
    };
    let output = String::from_utf8_lossy(&reader.join().unwrap_or_default()).into_owned();
    let ok = !timed_out && status.is_some_and(|s| s.success());
    let lines: Vec<&str> = output.lines().collect();
    let tail = if ok {
        String::new()
    } else {
        lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n")
    };
    GateStep {
        cmd: cmd.to_owned(),
        ok,
        exit_code: status.and_then(|s| s.code()),
        duration_ms: elapsed_ms(started),
        tail,
        timed_out,
    }
}

/// Runs every gate command in order and stops at the first failure.
#[must_use]
pub fn run(project: &Project, timeout: Duration) -> CheckReport {
    let started = Instant::now();
    let commands = project.config.gate.clone();
    if commands.is_empty() {
        return CheckReport {
            kind: CheckKind::Gate,
            status: CheckStatus::Skip,
            summary: "No gate commands in project.json".into(),
            issues: Vec::new(),
            duration_ms: 0,
            ran_at: ran_at(),
            steps: Vec::new(),
        };
    }
    let built_after = SystemTime::now();
    let mut steps = Vec::new();
    let mut issues = Vec::new();
    for cmd in &commands {
        let step = run_step(project, cmd, timeout);
        let failed = !step.ok;
        if failed {
            let why = if step.timed_out {
                format!("timed out after {}s", timeout.as_secs())
            } else {
                step.exit_code
                    .map_or_else(|| "was killed".to_owned(), |c| format!("exited with {c}"))
            };
            issues.push(Issue {
                severity: Severity::Error,
                code: "gate.failed".into(),
                message: format!("`{cmd}` {why}"),
                ..Issue::default()
            });
        }
        steps.push(step);
        if failed {
            break;
        }
    }
    let passed = steps.iter().filter(|s| s.ok).count();
    if issues.is_empty() {
        let out = out_dir(project.root());
        for file in find_dev_link(&out, built_after) {
            let rel = file.strip_prefix(project.root()).unwrap_or(&file);
            issues.push(Issue {
                severity: Severity::Error,
                code: "gate.dev-link".into(),
                message: "the live link is in the production build; load it only in dev \
                          (behind `import.meta.env.DEV`, as the Mosim plugins do)"
                    .into(),
                path: Some(rel.to_string_lossy().replace('\\', "/")),
                ..Issue::default()
            });
        }
    }
    let (status, summary) = if issues.is_empty() {
        (
            CheckStatus::Pass,
            format!("{passed}/{} commands passed", commands.len()),
        )
    } else if steps.iter().all(|s| s.ok) {
        (
            CheckStatus::Fail,
            "The live link is in the production build".to_owned(),
        )
    } else {
        (
            CheckStatus::Fail,
            format!(
                "Failed at `{}`",
                steps.last().map_or("", |s| s.cmd.as_str())
            ),
        )
    };
    CheckReport {
        kind: CheckKind::Gate,
        status,
        summary,
        issues,
        duration_ms: elapsed_ms(started),
        ran_at: ran_at(),
        steps,
    }
}

/// The game's build output: Vite's `build.outDir` when the config spells it as a string, else
/// `dist`.
fn out_dir(root: &Path) -> PathBuf {
    for name in [
        "vite.config.ts",
        "vite.config.mts",
        "vite.config.js",
        "vite.config.mjs",
    ] {
        if let Some(dir) = std::fs::read_to_string(root.join(name))
            .ok()
            .and_then(|src| quoted_after(&src, "outDir").map(str::to_owned))
        {
            return root.join(dir);
        }
    }
    root.join("dist")
}

/// The string literal right after `key:` in `src`.
fn quoted_after<'a>(src: &'a str, key: &str) -> Option<&'a str> {
    let rest = &src[src.find(key)? + key.len()..];
    let rest = rest.trim_start().strip_prefix(':')?.trim_start();
    let quote = rest
        .chars()
        .next()
        .filter(|c| matches!(c, '"' | '\'' | '`'))?;
    let body = &rest[1..];
    Some(&body[..body.find(quote)?])
}

/// JS files under `dir` written since `since` (so by this gate run, not an old dev build) that
/// contain the live link. Nothing when `dir` doesn't exist.
#[must_use]
pub fn find_dev_link(dir: &Path, since: SystemTime) -> Vec<PathBuf> {
    // File times can trail the wall clock a little.
    let since = since.checked_sub(Duration::from_secs(2)).unwrap_or(since);
    let mut found = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                if depth < 8 {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            let is_js = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| matches!(e, "js" | "mjs" | "cjs"));
            let fresh = meta.modified().is_ok_and(|m| m >= since);
            if is_js
                && fresh
                && std::fs::read_to_string(&path).is_ok_and(|src| src.contains(LINK_MARKER))
            {
                found.push(path);
            }
        }
    }
    found.sort();
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gate_fails_when_the_build_has_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".mosim")).unwrap();
        std::fs::create_dir_all(root.join("dist")).unwrap();
        std::fs::write(
            root.join(".mosim/project.json"),
            r#"{ "name": "T", "gate": ["exit 0"] }"#,
        )
        .unwrap();
        let project = Project::open(root).unwrap();
        // Just before the gate starts is within the slack, as if its build step wrote it.
        std::fs::write(root.join("dist/main.js"), "x.__mosim_live_link__=1").unwrap();
        let report = run(&project, Duration::from_secs(30));
        assert_eq!(report.status, CheckStatus::Fail);
        assert_eq!(report.issues.len(), 1, "{report:#?}");
        assert_eq!(report.issues[0].path.as_deref(), Some("dist/main.js"));
    }
}
