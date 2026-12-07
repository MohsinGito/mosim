//! Talking to the running daemon (doc 11): `~/.mosim/daemon.json` gives its URL and token;
//! `POST /rpc` runs one method. Loopback only, so plain HTTP/1.1 over a socket is enough.

use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use mosim_core::server::DaemonFile;
use serde_json::{Value, json};

/// The data dir the daemon uses: `MOSIM_DATA_DIR`, else `~/.mosim`.
pub fn data_dir() -> PathBuf {
    std::env::var_os("MOSIM_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|h| PathBuf::from(h).join(".mosim"))
        })
        .unwrap_or_default()
}

/// The running daemon, if any.
pub fn running() -> Option<DaemonFile> {
    DaemonFile::read(&data_dir())
}

/// Calls `method` on the running daemon. Fails with what to do when none runs.
pub fn call(method: &str, params: &Value) -> Result<Value> {
    call_within(method, params, Duration::from_secs(600))
}

/// [`call`] for methods that can take long (a generated video): waits up to 30 minutes.
pub fn call_long(method: &str, params: &Value) -> Result<Value> {
    call_within(method, params, Duration::from_secs(1800))
}

fn call_within(method: &str, params: &Value, wait: Duration) -> Result<Value> {
    let daemon = running().context("Mosim isn't running. Start the app, or `mosim daemon`.")?;
    let addr = daemon
        .url
        .strip_prefix("http://")
        .context("daemon.json has an unexpected URL")?
        .trim_end_matches('/')
        .to_owned();
    let body = json!({ "method": method, "params": params }).to_string();
    let mut stream = TcpStream::connect(&addr).with_context(|| format!("can't reach {addr}"))?;
    stream.set_read_timeout(Some(wait))?;
    let auth = daemon
        .token
        .as_deref()
        .map(|t| format!("Authorization: Bearer {t}\r\n"))
        .unwrap_or_default();
    write!(
        stream,
        "POST /rpc HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{auth}Connection: close\r\n\r\n{body}",
        body.len()
    )?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw)?;
    let text = String::from_utf8_lossy(&raw);
    let (head, body) = text
        .split_once("\r\n\r\n")
        .context("bad response from Mosim")?;
    if !head.starts_with("HTTP/1.1 200") {
        bail!(
            "Mosim refused the call: {}",
            head.lines().next().unwrap_or("")
        );
    }
    let reply: Value = serde_json::from_str(body.trim()).context("bad JSON from Mosim")?;
    if let Some(err) = reply.get("err") {
        bail!(
            "{}",
            err.get("message")
                .and_then(Value::as_str)
                .unwrap_or("failed")
        );
    }
    Ok(reply.get("ok").cloned().unwrap_or(Value::Null))
}

/// Opens the project in the running daemon and returns its id.
pub fn open_project(root: &std::path::Path) -> Result<String> {
    let summary = call(
        "project.open",
        &json!({ "path": root.display().to_string() }),
    )?;
    summary["id"]
        .as_str()
        .map(str::to_owned)
        .context("project.open returned no id")
}
