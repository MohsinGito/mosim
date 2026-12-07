//! The runtime's own layout engine and geometry lint, run headless under `node` (doc 04), so
//! Mosim's lint sees what the game sees: stacks, `repeat`, text fit and off-screen nodes.
//!
//! `layout-lint.js` is the runtime's `src/lint` bundled into one file by
//! `npm run build:lint -w @mosim/runtime` (a runtime test fails when it is stale). Without `node`,
//! or when it fails, the lint stays Rust-only and says so once in the log.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;

use super::Severity;

const BUNDLE: &str = include_str!("layout-lint.js");
const TIMEOUT: Duration = Duration::from_secs(30);

static WARNED: AtomicBool = AtomicBool::new(false);

/// One issue from the runtime's `lintLayout`, with where it happened.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct RuntimeIssue {
    pub layout: String,
    pub state: String,
    pub device: String,
    pub code: String,
    pub node: String,
    pub severity: RuntimeSeverity,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeSeverity {
    Error,
    Warning,
}

impl From<RuntimeSeverity> for Severity {
    fn from(s: RuntimeSeverity) -> Self {
        match s {
            RuntimeSeverity::Error => Self::Error,
            RuntimeSeverity::Warning => Self::Warning,
        }
    }
}

/// Whether the runtime lint can run here (`node` is on `PATH`).
#[must_use]
pub fn available() -> bool {
    which::which("node").is_ok()
}

/// Runs the bundled lint on `input` (`HeadlessInput` in `runtime/src/lint/headless.ts`) in one
/// node process. `None` when node is missing or the run fails.
#[must_use]
pub fn run(input: &Value) -> Option<Vec<RuntimeIssue>> {
    match try_run(input) {
        Ok(issues) => Some(issues),
        Err(why) => {
            if !WARNED.swap(true, Ordering::Relaxed) {
                tracing::warn!("layout lint is Rust-only: {why}");
            }
            None
        }
    }
}

fn try_run(input: &Value) -> Result<Vec<RuntimeIssue>, String> {
    let payload = serde_json::to_vec(input).map_err(|e| e.to_string())?;
    let out = run_node("layout-lint", BUNDLE, &payload, TIMEOUT)?;
    serde_json::from_slice(&out).map_err(|e| format!("bad output from node: {e}"))
}

/// Runs a bundled script under `node` with `payload` on stdin and returns its stdout.
pub fn run_node(
    name: &str,
    source: &str,
    payload: &[u8],
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    let node = which::which("node").map_err(|_| "node is not on PATH".to_owned())?;
    let script = script_file(name, source).map_err(|e| format!("can't write {name}: {e}"))?;
    let payload = payload.to_vec();
    let mut cmd = Command::new(node);
    cmd.arg(&script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Its own group: a script that starts Chrome is stopped with Chrome on a timeout.
    crate::util::own_group(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("can't start node: {e}"))?;

    let mut stdin = child.stdin.take();
    let writer = std::thread::spawn(move || {
        if let Some(mut stdin) = stdin.take() {
            let _ = stdin.write_all(&payload);
        }
    });
    let mut stdout = child.stdout.take();
    let out_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(out) = stdout.as_mut() {
            let _ = out.read_to_end(&mut buf);
        }
        buf
    });
    let mut stderr = child.stderr.take();
    let err_reader = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(err) = stderr.as_mut() {
            let _ = err.read_to_string(&mut buf);
        }
        buf
    });

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > timeout => {
                // TERM to the group first: the script removes its Chrome profile on it.
                crate::util::kill_tree(child.id());
                let grace = Instant::now();
                while grace.elapsed() < Duration::from_secs(2)
                    && child.try_wait().is_ok_and(|s| s.is_none())
                {
                    std::thread::sleep(Duration::from_millis(20));
                }
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("node timed out after {}s", timeout.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(5)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let _ = writer.join();
    let out = out_reader.join().unwrap_or_default();
    let err = err_reader.join().unwrap_or_default();
    if !status.success() {
        let first = err.lines().next().unwrap_or("no output");
        return Err(format!("node exited with {status}: {first}"));
    }
    Ok(out)
}

/// Writes a script to the temp dir once per content (named by its hash) and returns its path.
fn script_file(name: &str, source: &str) -> std::io::Result<PathBuf> {
    let path = std::env::temp_dir().join(format!("mosim-{name}-{:016x}.cjs", fnv1a(source)));
    if std::fs::read_to_string(&path).is_ok_and(|s| s == source) {
        return Ok(path);
    }
    // Write beside it and rename, so a concurrent run never sees half a file.
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, source)?;
    std::fs::rename(&tmp, &path)?;
    Ok(path)
}

/// FNV-1a: a hash that is stable across builds and Rust versions.
fn fnv1a(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    })
}
