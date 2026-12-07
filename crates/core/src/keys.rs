//! API keys for agent processes (doc 10, Settings · Agent). Values live in the OS
//! keychain (macOS Keychain, Windows Credential Manager, Secret Service on Linux); the UI only
//! ever sees which ones are set. They are exported to agent processes and nowhere else.
//!
//! When no keychain is reachable (a headless Linux box) or `MOSIM_KEYCHAIN=off`, values go to
//! `<data dir>/keys.json` with owner-only permissions instead, and the state says so.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

const SERVICE: &str = "mosim";

#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    #[error(
        "the {name} key is set, but the keychain wouldn't give it to Mosim ({reason}): the user \
         enters the key again in Settings · Agent, then try again"
    )]
    Refused { name: String, reason: String },
}

/// A key Mosim knows how to export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct KeyInfo {
    /// `anthropic`, `openai`, `elevenlabs`, `seedance`, `openrouter` or a custom name.
    pub name: String,
    pub label: String,
    /// The environment variable agent processes get.
    pub env: String,
    pub set: bool,
    /// What it's for.
    pub hint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct KeysState {
    pub keys: Vec<KeyInfo>,
    /// `keychain` or `file`.
    pub store: String,
}

const KNOWN: [(&str, &str, &str, &str); 5] = [
    (
        "anthropic",
        "Anthropic",
        "ANTHROPIC_API_KEY",
        "Only if you don't use your Claude login",
    ),
    (
        "openai",
        "OpenAI / Codex",
        "OPENAI_API_KEY",
        "Codex when not signed in to Codex; AI picture tools",
    ),
    (
        "elevenlabs",
        "ElevenLabs",
        "ELEVENLABS_API_KEY",
        "Sound and voice generation (Audio)",
    ),
    (
        "seedance",
        "Seedance",
        "SEEDANCE_API_KEY",
        "Video for Studio clips and ads",
    ),
    (
        "openrouter",
        "OpenRouter",
        "OPENROUTER_API_KEY",
        "Pictures and video from many models",
    ),
];

/// The environment variable for a key name.
#[must_use]
pub fn env_name(name: &str) -> String {
    KNOWN.iter().find(|k| k.0 == name).map_or_else(
        || {
            let up: String = name
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() {
                        c.to_ascii_uppercase()
                    } else {
                        '_'
                    }
                })
                .collect();
            format!("{up}_API_KEY")
        },
        |k| k.2.to_owned(),
    )
}

/// Store accounts (`account-…`) and build-host tokens (`build-host-…`): Build reads them, the
/// Publish page lists them, and no agent process ever gets them.
#[must_use]
pub fn is_build_secret(name: &str) -> bool {
    name.starts_with("account-") || name.starts_with("build-host-")
}

pub struct Keys {
    dir: PathBuf,
    keychain: bool,
}

impl Keys {
    #[must_use]
    pub fn new(data_dir: &Path) -> Self {
        let off = std::env::var("MOSIM_KEYCHAIN").is_ok_and(|v| v == "off" || v == "0");
        let keychain = !off && Self::probe();
        Self {
            dir: data_dir.to_owned(),
            keychain,
        }
    }

    /// Whether the keychain answers (a missing entry is a fine answer).
    fn probe() -> bool {
        match keyring::Entry::new(SERVICE, "__probe__") {
            Ok(entry) => matches!(entry.get_password(), Ok(_) | Err(keyring::Error::NoEntry)),
            Err(_) => false,
        }
    }

    fn names_path(&self) -> PathBuf {
        self.dir.join("keys-index.json")
    }

    fn file_path(&self) -> PathBuf {
        self.dir.join("keys.json")
    }

    #[must_use]
    pub fn names(&self) -> Vec<String> {
        mosim_project::fsutil::read_json(&self.names_path()).unwrap_or_default()
    }

    fn file(&self) -> BTreeMap<String, String> {
        mosim_project::fsutil::read_json(&self.file_path()).unwrap_or_default()
    }

    fn write_file(&self, map: &BTreeMap<String, String>) -> std::io::Result<()> {
        let path = self.file_path();
        mosim_project::fsutil::write_json(&path, map).map_err(std::io::Error::other)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }

    /// A key's value (Build reads store credentials and build-host tokens through this). A
    /// keychain that refuses counts as unset here; use [`Keys::read`] to tell the two apart.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<String> {
        self.read(name).ok().flatten()
    }

    /// A key's value, `None` when it isn't set, or why the keychain wouldn't give it (on macOS,
    /// usually the access prompt denied or left unanswered for an entry an older Mosim saved).
    pub fn read(&self, name: &str) -> Result<Option<String>, KeyError> {
        if !self.keychain {
            return Ok(self.file().get(name).cloned());
        }
        store::get(name).map_err(|reason| KeyError::Refused {
            name: name.to_owned(),
            reason,
        })
    }

    /// Sets (or with an empty value, removes) a key.
    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        let name = name.trim().to_ascii_lowercase();
        if name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err("a key name is letters, digits, - and _".to_owned());
        }
        let value = value.trim();
        if self.keychain {
            // Remove first even when replacing: on macOS an updated entry keeps trusting the
            // program that first saved it, so re-entering a key wouldn't help.
            match store::delete(&name) {
                Ok(()) => {}
                Err(e) if value.is_empty() => return Err(e),
                Err(e) => {
                    tracing::warn!(key = %name, "couldn't remove the old keychain entry: {e}");
                }
            }
            if !value.is_empty() {
                store::set(&name, value)?;
            }
        } else {
            let mut map = self.file();
            if value.is_empty() {
                map.remove(&name);
            } else {
                map.insert(name.clone(), value.to_owned());
            }
            self.write_file(&map).map_err(|e| e.to_string())?;
        }
        let mut names = self.names();
        names.retain(|n| *n != name);
        if !value.is_empty() {
            names.push(name);
        }
        names.sort();
        mosim_project::fsutil::write_json(&self.names_path(), &names).map_err(|e| e.to_string())
    }

    /// Which keys are set (never their values).
    #[must_use]
    pub fn state(&self) -> KeysState {
        let names = self.names();
        let mut keys: Vec<KeyInfo> = KNOWN
            .iter()
            .map(|(name, label, env, hint)| KeyInfo {
                name: (*name).to_owned(),
                label: (*label).to_owned(),
                env: (*env).to_owned(),
                set: names.iter().any(|n| n == name),
                hint: (*hint).to_owned(),
            })
            .collect();
        for name in names
            .iter()
            .filter(|n| !KNOWN.iter().any(|k| k.0 == n.as_str()) && !is_build_secret(n))
        {
            keys.push(KeyInfo {
                name: name.clone(),
                label: name.clone(),
                env: env_name(name),
                set: true,
                hint: "Custom".to_owned(),
            });
        }
        KeysState {
            keys,
            store: if self.keychain { "keychain" } else { "file" }.to_owned(),
        }
    }

    /// `(VAR, value)` for every key that is set, for an agent process's environment. Build's
    /// secrets (store accounts, build hosts) are never exported: agents prepare, the user ships.
    /// Nor are paid generation keys (ElevenLabs, Seedance): agents generate through `mosim gen`,
    /// which Mosim prices and counts.
    #[must_use]
    pub fn env(&self) -> Vec<(String, String)> {
        self.names()
            .into_iter()
            .filter(|n| !is_build_secret(n) && !crate::generate::owns_key(n))
            .filter_map(|n| match self.read(&n) {
                Ok(value) => Some((env_name(&n), value?)),
                Err(e) => {
                    tracing::warn!("{e}");
                    None
                }
            })
            .collect()
    }
}

/// The OS keychain. On macOS every read and write goes through Apple's `/usr/bin/security`: an
/// entry trusts the program that saved it, and `security` stays the same program while each
/// Mosim build is a new one (a rebuilt app or `mosim` would be refused a key it saved itself).
#[cfg(target_os = "macos")]
mod store {
    use std::fmt::Write as _;
    use std::io::Write as _;
    use std::process::{Command, Stdio};

    use super::SERVICE;

    const SECURITY: &str = "/usr/bin/security";
    /// `errSecItemNotFound` as `security`'s exit code.
    const NOT_FOUND: i32 = 44;

    fn failed(out: &std::process::Output) -> String {
        let err = String::from_utf8_lossy(&out.stderr);
        let err = err.trim().trim_start_matches("security: ");
        if err.is_empty() {
            format!("security exited with {}", out.status)
        } else {
            err.to_owned()
        }
    }

    pub fn get(name: &str) -> Result<Option<String>, String> {
        let out = Command::new(SECURITY)
            .args(["find-generic-password", "-s", SERVICE, "-a", name, "-g"])
            .stdout(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.code() == Some(NOT_FOUND) {
            return Ok(None);
        }
        if !out.status.success() {
            return Err(failed(&out));
        }
        String::from_utf8_lossy(&out.stderr)
            .lines()
            .find_map(|l| l.strip_prefix("password: "))
            .and_then(parse)
            .map(Some)
            .ok_or_else(|| "the keychain entry has no readable value".to_owned())
    }

    /// `security -g`'s value: `"text"`, or `0x<hex>  "…"` when it isn't plain printable text.
    fn parse(shown: &str) -> Option<String> {
        if let Some(rest) = shown.strip_prefix("0x") {
            let hex = rest.split_whitespace().next()?;
            let bytes = (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok())
                .collect::<Option<Vec<u8>>>()?;
            return String::from_utf8(bytes).ok();
        }
        shown
            .strip_prefix('"')?
            .strip_suffix('"')
            .map(str::to_owned)
    }

    /// Saved through `security -i` on stdin, hex-encoded, so the value is never in an argument
    /// list another process could read.
    pub fn set(name: &str, value: &str) -> Result<(), String> {
        let hex = value.bytes().fold(String::new(), |mut hex, b| {
            let _ = write!(hex, "{b:02x}");
            hex
        });
        let mut child = Command::new(SECURITY)
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let line = format!("add-generic-password -U -s {SERVICE} -a {name} -X {hex}\n");
        child
            .stdin
            .take()
            .ok_or("no stdin for security")?
            .write_all(line.as_bytes())
            .map_err(|e| e.to_string())?;
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(failed(&out))
        }
    }

    pub fn delete(name: &str) -> Result<(), String> {
        let out = Command::new(SECURITY)
            .args(["delete-generic-password", "-s", SERVICE, "-a", name])
            .stdout(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() || out.status.code() == Some(NOT_FOUND) {
            Ok(())
        } else {
            Err(failed(&out))
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod store {
    use super::SERVICE;

    pub fn get(name: &str) -> Result<Option<String>, String> {
        match keyring::Entry::new(SERVICE, name)
            .map_err(|e| e.to_string())?
            .get_password()
        {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(name: &str, value: &str) -> Result<(), String> {
        keyring::Entry::new(SERVICE, name)
            .and_then(|e| e.set_password(value))
            .map_err(|e| e.to_string())
    }

    pub fn delete(name: &str) -> Result<(), String> {
        match keyring::Entry::new(SERVICE, name).and_then(|e| e.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Fetch's Google account (doc 21): `{"email", "token"}`, the token an AAS token. An
/// `account-` name, so it is a build secret: never exported to agents.
pub const FETCH_GOOGLE: &str = "account-fetch-google";
/// Fetch's Apple ID: `{"email"}` only (ipatool keeps the session in its own keyring).
pub const FETCH_APPLE: &str = "account-fetch-apple";

/// The keychain name of a Fetch account.
#[must_use]
pub fn fetch_name(kind: mosim_intake::fetch::AccountKind) -> &'static str {
    match kind {
        mosim_intake::fetch::AccountKind::Google => FETCH_GOOGLE,
        mosim_intake::fetch::AccountKind::Apple => FETCH_APPLE,
    }
}

/// Fetch reads the user's store accounts here: in the app, and in `mosim ref fetch` (the
/// agent's shell never gets them; the tool they run does, through its own environment).
impl mosim_intake::fetch::Accounts for Keys {
    fn get(&self, kind: mosim_intake::fetch::AccountKind) -> Option<mosim_intake::fetch::Account> {
        let raw = Keys::get(self, fetch_name(kind))?;
        let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
        Some(mosim_intake::fetch::Account {
            email: v["email"].as_str()?.to_owned(),
            secret: v["token"].as_str().map(str::to_owned),
        })
    }
}

impl mosim_build::secrets::Secrets for Keys {
    fn get(&self, name: &str) -> Option<String> {
        Keys::get(self, name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_store_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let keys = Keys {
            dir: dir.path().to_owned(),
            keychain: false,
        };
        keys.set("elevenlabs", "sk-1").unwrap();
        keys.set("My Tool", "x").unwrap_err();
        keys.set("mytool", "x").unwrap();
        let state = keys.state();
        assert_eq!(state.store, "file");
        assert!(state.keys.iter().any(|k| k.name == "elevenlabs" && k.set));
        assert!(state.keys.iter().any(|k| k.env == "MYTOOL_API_KEY"));
        assert!(keys.env().contains(&("MYTOOL_API_KEY".into(), "x".into())));
        // Paid generation keys stay with Mosim (`mosim gen`).
        assert!(!keys.env().iter().any(|(k, _)| k == "ELEVENLABS_API_KEY"));
        keys.set("elevenlabs", "").unwrap();
        assert!(
            !keys
                .state()
                .keys
                .iter()
                .any(|k| k.name == "elevenlabs" && k.set)
        );
        // Values never appear in the state.
        assert!(
            !serde_json::to_string(&keys.state())
                .unwrap()
                .contains("sk-1")
        );
    }
}
