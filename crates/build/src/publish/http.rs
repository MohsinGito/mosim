//! HTTP for publish steps. [`Curl`] runs `curl` (on every desktop OS) with headers, auth and
//! the body passed through its config on stdin, so tokens never show in a process list or the
//! log. Tests use [`Recorded`]: canned responses by method and URL, every request kept.

use std::fmt::Write as _;
use std::io::Write as _;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Mutex;

use serde_json::Value;

use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Body {
    None,
    Bytes(Vec<u8>),
    /// A file streamed from disk (an `.aab`, a zip).
    File(PathBuf),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Body,
}

impl Request {
    #[must_use]
    pub fn new(method: &str, url: impl Into<String>) -> Self {
        Self {
            method: method.to_owned(),
            url: url.into(),
            headers: Vec::new(),
            body: Body::None,
        }
    }

    #[must_use]
    pub fn get(url: impl Into<String>) -> Self {
        Self::new("GET", url)
    }

    #[must_use]
    pub fn post(url: impl Into<String>) -> Self {
        Self::new("POST", url)
    }

    #[must_use]
    pub fn header(mut self, k: &str, v: impl Into<String>) -> Self {
        self.headers.push((k.to_owned(), v.into()));
        self
    }

    #[must_use]
    pub fn bearer(self, token: &str) -> Self {
        self.header("Authorization", format!("Bearer {token}"))
    }

    #[must_use]
    pub fn json(mut self, value: &Value) -> Self {
        self.body = Body::Bytes(value.to_string().into_bytes());
        self.header("Content-Type", "application/json")
    }

    #[must_use]
    pub fn form(mut self, pairs: &[(&str, &str)]) -> Self {
        let body = pairs
            .iter()
            .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
            .collect::<Vec<_>>()
            .join("&");
        self.body = Body::Bytes(body.into_bytes());
        self.header("Content-Type", "application/x-www-form-urlencoded")
    }

    #[must_use]
    pub fn file(mut self, path: PathBuf, content_type: &str) -> Self {
        self.body = Body::File(path);
        self.header("Content-Type", content_type)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
    pub headers: Vec<(String, String)>,
}

impl Response {
    #[must_use]
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    #[must_use]
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    #[must_use]
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    #[must_use]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// The JSON body when the status is 2xx, else an error saying what the service said.
    pub fn expect_json(&self, what: &str) -> Result<Value> {
        if self.ok() {
            return Ok(self.json());
        }
        let body = self.json();
        let said = body["error"]["message"]
            .as_str()
            .or_else(|| body["errors"][0]["detail"].as_str())
            .or_else(|| body["message"].as_str())
            .or_else(|| body["error_description"].as_str())
            .or_else(|| body["error"].as_str())
            .map_or_else(|| self.text().chars().take(300).collect(), str::to_owned);
        Err(Error::Invalid(format!(
            "{what}: HTTP {} {said}",
            self.status
        )))
    }
}

/// How steps reach services.
pub trait Http: Send + Sync {
    fn send(&self, request: &Request) -> Result<Response>;
}

/// Percent-encodes a URL component.
#[must_use]
pub fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// A curl config line value, quoted.
fn quoted(s: &str) -> String {
    format!(
        "\"{}\"",
        s.replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
    )
}

/// `curl`, configured through stdin.
pub struct Curl;

impl Http for Curl {
    fn send(&self, request: &Request) -> Result<Response> {
        let tmp = std::env::temp_dir().join(format!("mosim-http-{}", crate::run::stamp_nanos()));
        std::fs::create_dir_all(&tmp).map_err(|e| Error::io(tmp.display().to_string(), e))?;
        let out_body = tmp.join("body");
        let out_head = tmp.join("head");
        let mut config = String::new();
        config.push_str("silent\nshow-error\n");
        let _ = writeln!(config, "request = {}", quoted(&request.method));
        let _ = writeln!(config, "url = {}", quoted(&request.url));
        let _ = writeln!(
            config,
            "output = {}",
            quoted(&out_body.display().to_string())
        );
        let _ = writeln!(
            config,
            "dump-header = {}",
            quoted(&out_head.display().to_string())
        );
        config.push_str("write-out = \"%{http_code}\"\nmax-time = 3600\n");
        for (k, v) in &request.headers {
            let _ = writeln!(config, "header = {}", quoted(&format!("{k}: {v}")));
        }
        match &request.body {
            Body::None => {}
            Body::Bytes(b) => {
                let f = tmp.join("send");
                std::fs::write(&f, b).map_err(|e| Error::io(f.display().to_string(), e))?;
                let _ = writeln!(
                    config,
                    "data-binary = {}",
                    quoted(&format!("@{}", f.display()))
                );
            }
            Body::File(p) => {
                let _ = writeln!(config, "upload-file = {}", quoted(&p.display().to_string()));
            }
        }
        let mut child = Command::new("curl")
            .args(["--config", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error::io("curl", e))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(config.as_bytes());
        }
        let out = child.wait_with_output().map_err(|e| Error::io("curl", e))?;
        let status: u16 = String::from_utf8_lossy(&out.stdout)
            .trim()
            .parse()
            .unwrap_or(0);
        let body = std::fs::read(&out_body).unwrap_or_default();
        let headers = std::fs::read_to_string(&out_head)
            .unwrap_or_default()
            .lines()
            .filter_map(|l| {
                l.split_once(':')
                    .map(|(k, v)| (k.trim().to_owned(), v.trim().to_owned()))
            })
            .collect();
        let _ = std::fs::remove_dir_all(&tmp);
        if status == 0 {
            return Err(Error::Invalid(format!(
                "couldn't reach {}: {}",
                host_of(&request.url),
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
        Ok(Response {
            status,
            body,
            headers,
        })
    }
}

fn host_of(url: &str) -> &str {
    url.split("://")
        .nth(1)
        .and_then(|r| r.split('/').next())
        .unwrap_or(url)
}

/// Canned responses for tests: the first route whose method matches and whose URL the request's
/// starts with answers (routes added later win).
#[derive(Default)]
pub struct Recorded {
    routes: Mutex<Vec<(String, String, Response)>>,
    pub requests: Mutex<Vec<Request>>,
}

impl Recorded {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn on(&self, method: &str, url_prefix: &str, status: u16, body: &Value) {
        self.routes.lock().expect("routes").push((
            method.to_owned(),
            url_prefix.to_owned(),
            Response {
                status,
                body: body.to_string().into_bytes(),
                headers: Vec::new(),
            },
        ));
    }

    /// `METHOD url` of every request so far.
    #[must_use]
    pub fn calls(&self) -> Vec<String> {
        self.requests
            .lock()
            .expect("requests")
            .iter()
            .map(|r| format!("{} {}", r.method, r.url))
            .collect()
    }
}

impl Http for Recorded {
    fn send(&self, request: &Request) -> Result<Response> {
        self.requests
            .lock()
            .expect("requests")
            .push(request.clone());
        let routes = self.routes.lock().expect("routes");
        routes
            .iter()
            .rev()
            .find(|(m, u, _)| *m == request.method && request.url.starts_with(u.as_str()))
            .map(|(_, _, r)| r.clone())
            .ok_or_else(|| {
                Error::Invalid(format!("no fixture for {} {}", request.method, request.url))
            })
    }
}
