//! Free build checks (doc 16): identity, secrets in committed files, size budgets. Platforms add
//! their own (`Platform::checks`). Errors fail the build; warnings show in the report.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::report::BuildReport;
use crate::target::{Target, build_dir};
use crate::{MB, format_bytes};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum CheckLevel {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildCheck {
    pub level: CheckLevel,
    /// Stable code: `budget.download`, `web.index`…
    pub code: String,
    pub message: String,
    /// A field path (`identity.version`) or a file the check is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
}

impl BuildCheck {
    pub fn new(level: CheckLevel, code: &str, message: impl Into<String>) -> Self {
        Self {
            level,
            code: code.to_owned(),
            message: message.into(),
            path: None,
        }
    }

    #[must_use]
    pub fn at(mut self, path: impl Into<String>) -> Self {
        self.path = Some(path.into());
        self
    }
}

/// Name, version and app id are well formed.
#[must_use]
pub fn identity(target: &Target) -> Vec<BuildCheck> {
    let id = &target.identity;
    let mut out = Vec::new();
    if id.name.trim().is_empty() {
        out.push(
            BuildCheck::new(
                CheckLevel::Error,
                "identity.name",
                "The display name is empty",
            )
            .at("identity.name"),
        );
    }
    if !is_version(&id.version) {
        out.push(
            BuildCheck::new(
                CheckLevel::Error,
                "identity.version",
                format!("Version {:?} isn't like 1.4.0", id.version),
            )
            .at("identity.version"),
        );
    }
    if let Some(app_id) = &id.app_id {
        let ok = app_id.split('.').count() >= 2
            && app_id.split('.').all(|p| {
                p.starts_with(|c: char| c.is_ascii_alphabetic())
                    && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            });
        if !ok {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "identity.app-id",
                    format!("App id {app_id:?} isn't like com.studio.game"),
                )
                .at("identity.appId"),
            );
        }
    }
    out
}

/// `1.4.0`, `2.0.0-beta.1`.
#[must_use]
pub fn is_version(v: &str) -> bool {
    let core = v.split(['-', '+']).next().unwrap_or("");
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// Keystores, certificates and private keys under `.mosim/build/` or anywhere in the files git
/// tracks, and password-like values in target files that aren't `secret:` refs. They belong in
/// the OS keychain. Cached for a few seconds: the Build topic asks on every change.
#[must_use]
pub fn secrets(project: &Project) -> Vec<BuildCheck> {
    static CACHE: Mutex<Option<(PathBuf, Instant, Vec<BuildCheck>)>> = Mutex::new(None);
    const FRESH: Duration = Duration::from_secs(10);
    let root = project.root().to_path_buf();
    if let Some((r, at, found)) = &*CACHE.lock().expect("secrets cache poisoned")
        && *r == root
        && at.elapsed() < FRESH
    {
        return found.clone();
    }
    let mut out = Vec::new();
    scan_secrets(project, &build_dir(project), &mut out);
    committed_secrets(project, &mut out);
    *CACHE.lock().expect("secrets cache poisoned") = Some((root, Instant::now(), out.clone()));
    out
}

/// Files git tracks that hold a key: key-file extensions, PEM private keys, service-account
/// JSON, and `.env` files with secret values. `.mosim/build/` is scanned on its own.
fn committed_secrets(project: &Project, out: &mut Vec<BuildCheck>) {
    let Ok(output) = std::process::Command::new("git")
        .args(["ls-files", "-z", "--cached"])
        .current_dir(project.root())
        .stderr(std::process::Stdio::null())
        .output()
    else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let listed = String::from_utf8_lossy(&output.stdout);
    for rel in listed.split('\0').filter(|r| !r.is_empty()) {
        if rel.starts_with(".mosim/build/") || rel.contains("node_modules/") {
            continue;
        }
        let path = project.root().join(rel);
        let name = rel.rsplit('/').next().unwrap_or(rel);
        let ext = Path::new(name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if matches!(
            ext.as_str(),
            "jks" | "keystore" | "p12" | "pfx" | "p8" | "mobileprovision"
        ) {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "secrets.file",
                    format!("{rel} is a key file in git: remove it and keep it in the keychain"),
                )
                .at(rel),
            );
            continue;
        }
        let env_file = name == ".env" || (name.starts_with(".env.") && !name.ends_with(".example"));
        let readable = env_file
            || matches!(
                ext.as_str(),
                "pem"
                    | "key"
                    | "json"
                    | "txt"
                    | "yml"
                    | "yaml"
                    | "properties"
                    | "plist"
                    | "cfg"
                    | "ini"
                    | "toml"
            );
        if !readable || std::fs::metadata(&path).map_or(0, |m| m.len()) > 512 * 1024 {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let why = if text.contains("PRIVATE KEY-----") {
            Some("holds a private key")
        } else if env_file && env_secret(&text) {
            Some("sets a password, token or key")
        } else {
            None
        };
        if let Some(why) = why {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "secrets.committed",
                    format!("{rel} {why} and git tracks it: move it to the keychain"),
                )
                .at(rel),
            );
        }
    }
}

/// `API_KEY=abc` in an env file (empty values and `VITE_`/`PUBLIC_` client values aside: those
/// ship in the game anyway).
fn env_secret(text: &str) -> bool {
    text.lines().any(|line| {
        let Some((key, value)) = line.trim().split_once('=') else {
            return false;
        };
        let key = key
            .trim()
            .trim_start_matches("export ")
            .to_ascii_uppercase();
        let value = value.trim().trim_matches(['"', '\'']);
        !key.starts_with('#')
            && !key.starts_with("VITE_")
            && !key.starts_with("PUBLIC_")
            && !value.is_empty()
            && [
                "PASSWORD", "SECRET", "TOKEN", "PRIVATE", "API_KEY", "APIKEY",
            ]
            .iter()
            .any(|w| key.contains(w))
    })
}

const KEY_FILES: [&str; 8] = [
    "jks",
    "keystore",
    "p12",
    "pfx",
    "p8",
    "pem",
    "key",
    "mobileprovision",
];

fn scan_secrets(project: &Project, dir: &Path, out: &mut Vec<BuildCheck>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let rel = project.relative(&path).unwrap_or_default();
        if path.is_dir() {
            scan_secrets(project, &path, out);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if KEY_FILES.contains(&ext.as_str()) {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "secrets.file",
                    format!("{rel} is a key file: move it to the keychain"),
                )
                .at(rel),
            );
        } else if ext == "json" {
            let Ok(value) = mosim_project::fsutil::read_json::<Value>(&path) else {
                continue;
            };
            let mut found = Vec::new();
            secret_values(&value, "", &mut found);
            for key in found {
                out.push(
                    BuildCheck::new(
                        CheckLevel::Error,
                        "secrets.value",
                        format!("{rel}: {key} holds a secret; use a secret:<name> ref"),
                    )
                    .at(rel.clone()),
                );
            }
        }
    }
}

fn secret_values(value: &Value, at: &str, found: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                let path = if at.is_empty() {
                    k.clone()
                } else {
                    format!("{at}.{k}")
                };
                let lower = k.to_ascii_lowercase();
                let secretish = [
                    "password",
                    "passphrase",
                    "secret",
                    "privatekey",
                    "apikey",
                    "token",
                ]
                .iter()
                .any(|w| lower.contains(w));
                match v {
                    Value::String(s) if secretish && !s.is_empty() && !s.starts_with("secret:") => {
                        found.push(path);
                    }
                    _ => secret_values(v, &path, found),
                }
            }
        }
        Value::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                secret_values(v, &format!("{at}[{i}]"), found);
            }
        }
        _ => {}
    }
}

/// A rigged character whose baked rig is heavy for a phone download (doc 19, A5).
#[must_use]
pub fn rig_budget(report: &BuildReport) -> Vec<BuildCheck> {
    report
        .rigs
        .iter()
        .filter(|r| r.download > crate::report::RIG_BUDGET)
        .map(|r| {
            BuildCheck::new(
                CheckLevel::Warning,
                "budget.rig",
                format!(
                    "Rig {} downloads {} (atlas {}, {} moves): over the {} a character should cost. Smaller parts or fewer looks shrink the atlas.",
                    r.id,
                    format_bytes(r.download),
                    format_bytes(r.atlas),
                    r.moves,
                    format_bytes(crate::report::RIG_BUDGET),
                ),
            )
            .at(&r.path)
        })
        .collect()
}

/// Over the target's download or install budget. The message names the biggest files.
#[must_use]
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn budget(target: &Target, report: &BuildReport) -> Vec<BuildCheck> {
    let mut out = Vec::new();
    let mut over = |code: &str, what: &str, limit: Option<f64>, size: u64, field: &str| {
        let Some(limit) = limit else { return };
        let mb = size as f64 / MB;
        if mb > limit {
            let mut message = format!(
                "{what} is {}: over the {limit} MB budget by {}.",
                format_bytes(size),
                format_bytes(size.saturating_sub((limit * MB) as u64)),
            );
            let biggest: Vec<String> = report
                .top
                .iter()
                .take(3)
                .map(|f| {
                    let size = if code == "budget.download" {
                        f.download
                    } else {
                        f.bytes
                    };
                    format!("{} {}", f.path, format_bytes(size))
                })
                .collect();
            if !biggest.is_empty() {
                let _ = write!(message, " Biggest: {}", biggest.join(", "));
            }
            out.push(BuildCheck::new(CheckLevel::Error, code, message).at(field));
        }
    };
    over(
        "budget.download",
        "Download",
        target.budget.download_mb,
        report.download,
        "budget.downloadMB",
    );
    over(
        "budget.install",
        "Install size",
        target.budget.install_mb,
        report.install,
        "budget.installMB",
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_secret_values() {
        let mut found = Vec::new();
        secret_values(
            &serde_json::json!({
                "signing": { "release": "secret:upload-key" },
                "store": { "apiKey": "abc123", "storePassword": "" }
            }),
            "",
            &mut found,
        );
        assert_eq!(found, ["store.apiKey"]);
    }

    #[test]
    fn finds_committed_keys() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let git = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(dir.path())
                .output()
                .is_ok_and(|o| o.status.success())
        };
        if !git(&["init", "-q"]) {
            return; // no git here
        }
        std::fs::write(dir.path().join("upload.jks"), b"x").unwrap();
        std::fs::write(
            dir.path().join("service.json"),
            "{ \"private_key\": \"-----BEGIN PRIVATE KEY-----\\nabc\" }",
        )
        .unwrap();
        std::fs::write(dir.path().join("notes.txt"), "nothing here").unwrap();
        std::fs::write(dir.path().join("ignored.p12"), b"x").unwrap();
        assert!(git(&["add", "upload.jks", "service.json", "notes.txt"]));
        let found = secrets(&project);
        let paths: Vec<&str> = found.iter().filter_map(|c| c.path.as_deref()).collect();
        assert!(paths.contains(&"upload.jks"), "{found:?}");
        assert!(paths.contains(&"service.json"), "{found:?}");
        assert!(!paths.contains(&"notes.txt") && !paths.contains(&"ignored.p12"));
    }
}
