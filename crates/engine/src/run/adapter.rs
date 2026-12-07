//! Runs adapter functions (doc 09): game code in `.mosim/adapters/*.ts` that Mosim calls with
//! Node or Bun in a child process. No agent, no tokens.
//!
//! The sandbox: a separate process with a timeout, the project root as its folder, no daemon
//! token in its environment. Under Node 22.15+ it also runs with the permission model: reads
//! and previews cannot write files, start processes or workers; an apply may write inside the
//! project only. Bun has no permission model, so Node is preferred when it is new enough.

use std::collections::BTreeSet;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};

const RUNNER: &str = include_str!("runner.mjs");
const MARK: &str = "\u{1e}MOSIM ";
/// Output kept from an adapter: results bigger than this are refused.
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
/// Log lines kept for the UI and `mosim ops check`.
const MAX_LOGS: usize = 20;

/// Default time an adapter function may take.
pub const TIMEOUT: Duration = Duration::from_secs(15);

/// Why a function runs: a read, an action's dry run, or an action's apply.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Read,
    Preview,
    Apply,
}

/// The JS runtime adapters run on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Runtime {
    pub program: PathBuf,
    pub kind: RuntimeKind,
    /// `22.15.0`.
    pub version: String,
    /// Extra flags for every run.
    flags: Vec<String>,
    /// The permission flag (`--permission`), when the sandbox is available.
    permission: Option<String>,
    /// Whether `--allow-net` exists (newer Node gates the network too).
    allow_net: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum RuntimeKind {
    Node,
    Bun,
}

impl Runtime {
    /// `node 22.15.0 (sandboxed)`.
    #[must_use]
    pub fn label(&self) -> String {
        let kind = match self.kind {
            RuntimeKind::Node => "node",
            RuntimeKind::Bun => "bun",
        };
        let sandbox = if self.permission.is_some() {
            " (sandboxed)"
        } else {
            ""
        };
        format!("{kind} {}{sandbox}", self.version)
    }
}

fn version_of(program: &Path) -> Option<String> {
    let out = Command::new(program).arg("--version").output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    Some(text.trim().trim_start_matches('v').to_owned()).filter(|v| !v.is_empty())
}

fn parse_version(v: &str) -> (u32, u32) {
    let mut parts = v.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

fn accepts_flags(program: &Path, flags: &[&str]) -> bool {
    Command::new(program)
        .args(flags)
        .args(["-e", "0"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn node_runtime(program: PathBuf) -> Option<Runtime> {
    let version = version_of(&program)?;
    let (major, minor) = parse_version(&version);
    // Type stripping arrived in 22.6; in-thread loader hooks (which work under the permission
    // model) in 22.15.
    if (major, minor) < (22, 6) {
        return None;
    }
    let mut flags = vec!["--no-warnings".to_owned()];
    if (major, minor) < (23, 6) {
        flags.push("--experimental-strip-types".to_owned());
    }
    let permission = ((major, minor) >= (22, 15)).then(|| {
        if (major, minor) >= (23, 5) {
            "--permission".to_owned()
        } else {
            "--experimental-permission".to_owned()
        }
    });
    let allow_net = permission
        .as_deref()
        .is_some_and(|p| accepts_flags(&program, &[p, "--allow-net"]));
    Some(Runtime {
        program,
        kind: RuntimeKind::Node,
        version,
        flags,
        permission,
        allow_net,
    })
}

fn bun_runtime(program: PathBuf) -> Option<Runtime> {
    let version = version_of(&program)?;
    Some(Runtime {
        program,
        kind: RuntimeKind::Bun,
        version,
        flags: Vec::new(),
        permission: None,
        allow_net: false,
    })
}

/// The runtime adapters run on: Node 22.15+ (sandboxed), else Bun, else an older Node 22.6+.
/// `MOSIM_ADAPTER_RUNTIME=node|bun` picks one. Detected once per process.
#[must_use]
pub fn runtime() -> Option<&'static Runtime> {
    static RUNTIME: OnceLock<Option<Runtime>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            let node = || which::which("node").ok().and_then(node_runtime);
            let bun = || which::which("bun").ok().and_then(bun_runtime);
            match std::env::var("MOSIM_ADAPTER_RUNTIME").as_deref() {
                Ok("node") => return node(),
                Ok("bun") => return bun(),
                _ => {}
            }
            let node = node();
            if node.as_ref().is_some_and(|n| n.permission.is_some()) {
                return node;
            }
            bun().or(node)
        })
        .as_ref()
}

/// What one run returned.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RunOutput {
    #[ts(type = "unknown")]
    pub value: Value,
    pub ms: u32,
    /// The adapter's own log lines (stderr), last ones kept.
    pub logs: Vec<String>,
}

#[derive(Deserialize)]
struct Envelope {
    ok: bool,
    #[serde(default)]
    value: Value,
    #[serde(default)]
    error: String,
    #[serde(default)]
    stack: String,
}

fn runner_path(project: &Project) -> Result<PathBuf> {
    let path = project.local_dir().join("cache/run/runner.mjs");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(RUNNER) {
        fsutil::write_atomic(&path, RUNNER.as_bytes())?;
    }
    Ok(path)
}

/// Resolves an adapter path, refusing anything outside the project or missing.
pub fn adapter_file(project: &Project, adapter: &str) -> Result<PathBuf> {
    let path = project.resolve(adapter)?;
    if !path.is_file() {
        return Err(Error::NotFound(format!("adapter {adapter}")));
    }
    Ok(path)
}

/// Runs `func` from `adapter` with `args` (an object) plus `dryRun`, which is `false` only for an
/// apply. Blocking.
pub fn run(
    project: &Project,
    adapter: &str,
    func: &str,
    args: &Value,
    mode: Mode,
    timeout: Duration,
) -> Result<RunOutput> {
    let runtime = runtime().ok_or_else(|| {
        Error::Invalid(
            "adapters need Node 22.6+ (22.15+ to run sandboxed) or Bun on PATH".to_owned(),
        )
    })?;
    if func.is_empty() || !func.split('.').all(is_identifier) {
        return Err(Error::Invalid(format!(
            "{func:?} is not a function name (use `name` or `group.name`)"
        )));
    }
    let file = adapter_file(project, adapter)?;
    let runner = runner_path(project)?;
    let mut input = match args {
        Value::Object(_) => args.clone(),
        Value::Null => Value::Object(serde_json::Map::new()),
        _ => return Err(Error::Invalid("adapter arguments must be an object".into())),
    };
    // Only an apply ever sees `dryRun: false`, so an action called as a read changes nothing.
    input["dryRun"] = Value::Bool(mode != Mode::Apply);

    let mut cmd = Command::new(&runtime.program);
    cmd.args(&runtime.flags);
    if let Some(permission) = &runtime.permission {
        cmd.arg(permission).arg("--allow-fs-read=*");
        if mode == Mode::Apply {
            cmd.arg(format!("--allow-fs-write={}", project.root().display()));
        }
        if runtime.allow_net {
            cmd.arg("--allow-net");
        }
    }
    cmd.arg(&runner)
        .arg(&file)
        .arg(func)
        .current_dir(project.root())
        .env_remove("MOSIM_TOKEN")
        .env("MOSIM_ADAPTER", "1")
        .env("MOSIM_DRY_RUN", if mode == Mode::Apply { "0" } else { "1" })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let started = Instant::now();
    let mut child = cmd
        .spawn()
        .map_err(|e| Error::Invalid(format!("cannot start {}: {e}", runtime.label())))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input.to_string().as_bytes());
    }
    let (status, out, err) = wait_capped(child, started, timeout)?;
    let ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
    let logs = last_lines(&err, MAX_LOGS);
    if status.is_none() {
        return Err(Error::Invalid(format!(
            "{func} took longer than {}s and was stopped",
            timeout.as_secs()
        )));
    }
    let Some(line) = out.lines().rev().find_map(|l| l.strip_prefix(MARK)) else {
        let tail = logs.last().cloned().unwrap_or_default();
        return Err(Error::Invalid(if out.len() >= MAX_OUTPUT {
            format!("{func} returned more than {} MB", MAX_OUTPUT / 1024 / 1024)
        } else {
            format!("{func} did not finish: {tail}")
        }));
    };
    let envelope: Envelope = serde_json::from_str(line)
        .map_err(|e| Error::Invalid(format!("{func} returned bad JSON: {e}")))?;
    if !envelope.ok {
        let at = envelope
            .stack
            .lines()
            .map(str::trim)
            .find(|l| l.contains(".mosim/") || l.contains(project.root().to_str().unwrap_or("")))
            .map(|l| {
                let root = format!("file://{}/", project.root().display());
                let l = l.trim_start_matches("at ").replace(&root, "");
                format!(" ({l})")
            })
            .unwrap_or_default();
        return Err(Error::Invalid(format!("{}{at}", envelope.error)));
    }
    Ok(RunOutput {
        value: envelope.value,
        ms,
        logs,
    })
}

/// Waits for a child up to `timeout` (killing it after), collecting its capped output.
fn wait_capped(
    mut child: std::process::Child,
    started: Instant,
    timeout: Duration,
) -> Result<(Option<std::process::ExitStatus>, String, String)> {
    let stdout = child.stdout.take().map(read_capped);
    let stderr = child.stderr.take().map(read_capped);
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|e| Error::Invalid(e.to_string()))?
        {
            break Some(status);
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let out = stdout.and_then(|h| h.join().ok()).unwrap_or_default();
    let err = stderr.and_then(|h| h.join().ok()).unwrap_or_default();
    Ok((status, out, err))
}

fn is_identifier(s: &str) -> bool {
    let mut chars = s.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

fn read_capped(mut r: impl std::io::Read + Send + 'static) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        while let Ok(n) = r.read(&mut chunk) {
            if n == 0 {
                break;
            }
            if buf.len() < MAX_OUTPUT {
                buf.extend_from_slice(&chunk[..n.min(MAX_OUTPUT - buf.len())]);
            }
        }
        String::from_utf8_lossy(&buf).into_owned()
    })
}

fn last_lines(text: &str, n: usize) -> Vec<String> {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(n)..]
        .iter()
        .map(|l| l.chars().take(400).collect())
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Static reading: the files an adapter imports (for its hash) and its exports (for checks).

/// FNV-1a 64: stable across runs.
#[must_use]
pub fn fnv(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// Relative import specifiers in a JS/TS source (`./util`, `../../mosim/ops/events.json`).
fn relative_imports(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    for keyword in ["from", "import"] {
        let mut rest = source;
        while let Some(i) = rest.find(keyword) {
            let after = &rest[i + keyword.len()..];
            rest = after;
            let trimmed = after.trim_start().trim_start_matches('(').trim_start();
            let Some(quote) = trimmed
                .chars()
                .next()
                .filter(|c| matches!(c, '"' | '\'' | '`'))
            else {
                continue;
            };
            let body = &trimmed[1..];
            if let Some(end) = body.find(quote) {
                let spec = &body[..end];
                if spec.starts_with("./") || spec.starts_with("../") {
                    out.push(spec.to_owned());
                }
            }
        }
    }
    out
}

fn resolve_import(from: &Path, spec: &str) -> Option<PathBuf> {
    let base = from.parent()?.join(spec);
    let candidates = [
        "",
        ".ts",
        ".tsx",
        ".mts",
        ".js",
        ".mjs",
        ".json",
        "/index.ts",
        "/index.js",
    ];
    candidates.iter().find_map(|ext| {
        let p = PathBuf::from(format!("{}{ext}", base.display()));
        p.is_file().then_some(p)
    })
}

/// The adapter and the project files it imports (relative imports, followed), sorted.
#[must_use]
pub fn dependencies(entry: &Path) -> Vec<PathBuf> {
    let mut seen = BTreeSet::new();
    let mut stack = vec![entry.to_path_buf()];
    while let Some(path) = stack.pop() {
        if seen.len() > 200 || !seen.insert(path.clone()) {
            continue;
        }
        let is_code = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| matches!(e, "ts" | "tsx" | "mts" | "js" | "mjs" | "cjs"));
        if !is_code {
            continue;
        }
        let Ok(source) = std::fs::read_to_string(&path) else {
            continue;
        };
        for spec in relative_imports(&source) {
            if let Some(dep) = resolve_import(&path, &spec) {
                stack.push(dep);
            }
        }
    }
    seen.into_iter().collect()
}

/// A hash of the adapter and everything it imports: cached results are only reused while it
/// is unchanged. `None` when the adapter does not exist.
#[must_use]
pub fn code_hash(project: &Project, adapter: &str) -> Option<String> {
    let entry = project.resolve(adapter).ok().filter(|p| p.is_file())?;
    let mut all = Vec::new();
    for dep in dependencies(&entry) {
        all.extend(dep.to_string_lossy().as_bytes());
        all.extend(std::fs::read(&dep).unwrap_or_default());
    }
    Some(format!("{:016x}", fnv(&all)))
}

/// Top-level export names of a JS/TS source (`economy`, `upcomingEvents`, `default`).
#[must_use]
pub fn exports(source: &str) -> Vec<String> {
    let mut out = BTreeSet::new();
    for line in source.lines() {
        let Some(rest) = line.trim_start().strip_prefix("export ") else {
            continue;
        };
        let rest = rest.trim_start();
        if let Some(list) = rest.strip_prefix('{') {
            for item in list.split('}').next().unwrap_or_default().split(',') {
                let name = item.rsplit(" as ").next().unwrap_or(item).trim();
                if is_identifier(name) {
                    out.insert(name.to_owned());
                }
            }
            continue;
        }
        if rest.starts_with("default") {
            out.insert("default".to_owned());
            continue;
        }
        let rest = rest.trim_start_matches("async ").trim_start();
        let rest = ["function*", "function", "const", "let", "var", "class"]
            .iter()
            .find_map(|k| rest.strip_prefix(k))
            .map(str::trim_start);
        if let Some(rest) = rest {
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$')
                .collect();
            if !name.is_empty() {
                out.insert(name);
            }
        }
    }
    out.into_iter().collect()
}

/// Whether `func` (`economy.gemsIn`) can be found in `exports`, judged on its first segment.
#[must_use]
pub fn is_exported(exports: &[String], func: &str) -> bool {
    let first = func.split('.').next().unwrap_or(func);
    exports.iter().any(|e| e == first || e == "default")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_imports_and_exports() {
        let src = r#"
import events from "../../mosim/ops/events.json";
import { helper } from './util';
import fs from "node:fs";
const lazy = await import("./lazy.ts");
export const economy = { gemsIn: () => 1 };
export async function upcoming() {}
export function* gen() {}
export { a, b as c };
export default {};
"#;
        assert_eq!(
            relative_imports(src),
            ["../../mosim/ops/events.json", "./util", "./lazy.ts"]
        );
        assert_eq!(
            exports(src),
            ["a", "c", "default", "economy", "gen", "upcoming"]
        );
        assert!(is_exported(&exports(src), "economy.gemsIn"));
        assert!(!is_exported(&["x".to_owned()], "economy.gemsIn"));
        assert!(is_identifier("gemsIn") && !is_identifier("a-b") && !is_identifier(""));
    }
}
