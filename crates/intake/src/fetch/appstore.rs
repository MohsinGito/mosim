//! `appstore`: the App Store through `ipatool` with the user's Apple ID. Free (or owned) apps
//! only; old versions by their external version id. The `.ipa` stays `FairPlay` encrypted: only the
//! main executable's code is, so assets, bundles, tables, audio and text read as they are. Mosim
//! never decrypts it.
//!
//! ipatool keeps the session in its own keyring after [`sign_in`] (email, password, then the 2FA
//! code); Mosim only notes which Apple ID it is. When Apple asks for a new code, a fetch fails as
//! `AuthNeeded` and Start asks for it.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::{AccountKind, AppRef, Ctx, FetchError, FetchOpts, Fetched, Fetcher, Need, Platform};

pub struct AppStore;

impl Fetcher for AppStore {
    fn id(&self) -> &'static str {
        "appstore"
    }

    fn label(&self) -> &'static str {
        "App Store, your Apple ID"
    }

    fn platform(&self) -> Option<Platform> {
        Some(Platform::Ios)
    }

    fn tools(&self) -> &'static [&'static str] {
        &["ipatool"]
    }

    fn needs(&self) -> Need {
        Need::Account(AccountKind::Apple)
    }

    fn versions(&self) -> bool {
        true
    }

    fn fetch(
        &self,
        cx: &Ctx<'_>,
        app: &AppRef,
        opts: &FetchOpts,
        out: &Path,
    ) -> Result<Fetched, FetchError> {
        let ios = app.ios.as_ref().ok_or_else(|| FetchError::Missing {
            why: "no App Store id".to_owned(),
        })?;
        let name = ios.bundle_id.as_deref().unwrap_or(&ios.track_id);
        let file = out.join(format!("{name}.ipa"));
        let mut cmd = ipatool(&cx.tool("ipatool")?);
        cmd.args(["download", "--purchase"]);
        match &ios.bundle_id {
            Some(b) => cmd.args(["-b", b]),
            None => cmd.args(["-i", &ios.track_id]),
        };
        cmd.arg("-o").arg(&file);
        if let Some(v) = &opts.version {
            cmd.args(["--external-version-id", v]);
        }
        let ran = super::run(&mut cmd, cx)?;
        if let Some(why) = failure(&ran) {
            return Err(classify(&why));
        }
        if !file.is_file() {
            return Err(FetchError::Missing {
                why: "ipatool wrote no .ipa".to_owned(),
            });
        }
        Ok(Fetched {
            files: vec![file],
            version: opts.version.clone(),
            what: "encrypted .ipa (assets readable, code not)".to_owned(),
        })
    }

    /// `ipatool auth info`: is the session still good (no download, no purchase).
    fn probe(&self, cx: &Ctx<'_>) -> Result<String, FetchError> {
        let ran = super::run(ipatool(&cx.tool("ipatool")?).args(["auth", "info"]), cx)?;
        match failure(&ran) {
            Some(why) => Err(FetchError::AuthNeeded { why }),
            None => Ok(json_field(&ran.stdout, "email")
                .map_or_else(|| "signed in".to_owned(), |e| format!("signed in as {e}"))),
        }
    }
}

/// ipatool, non-interactive, JSON lines out.
fn ipatool(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.args(["--format", "json", "--non-interactive"]);
    cmd
}

/// The error ipatool printed (a JSON line with `"error"`), or its exit code's tail.
fn failure(ran: &crate::app::Ran) -> Option<String> {
    let said = ran
        .stdout
        .lines()
        .chain(ran.stderr.lines())
        .find_map(|l| json_field(l, "error"));
    match (said, ran.code) {
        (Some(e), _) => Some(e),
        (None, Some(0)) => None,
        (None, _) => Some(ran.tail()),
    }
}

fn json_field(line: &str, key: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(line.trim())
        .ok()?
        .get(key)?
        .as_str()
        .map(str::to_owned)
}

/// ipatool's errors (`appstore.Err…`) sorted into kinds.
fn classify(why: &str) -> FetchError {
    let l = why.to_ascii_lowercase();
    let why = crate::sources::clip(why, 200);
    if l.contains("auth code")
        || l.contains("password token is expired")
        || l.contains("not logged in")
        || l.contains("failed to get account")
        || l.contains("login")
    {
        FetchError::AuthNeeded { why }
    } else if l.contains("paid apps") || l.contains("subscription required") {
        FetchError::NotFree
    } else if l.contains("app not found") {
        FetchError::Missing { why }
    } else if l.contains("not available in") || l.contains("storefront") {
        FetchError::Region
    } else {
        super::classify(&why)
    }
}

/// How signing in went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignIn {
    Ok,
    /// Apple sent a code to the user's devices: sign in again with it.
    CodeNeeded,
    Failed(String),
}

/// `ipatool auth login` (ipatool keeps the session). The password goes on its command line for
/// the moment it runs: ipatool reads it nowhere else when not on a terminal.
#[must_use]
pub fn sign_in(bin: &Path, email: &str, password: &str, code: Option<&str>) -> SignIn {
    let mut cmd = ipatool(bin);
    cmd.args(["auth", "login", "-e", email, "-p", password]);
    if let Some(c) = code.map(str::trim).filter(|c| !c.is_empty()) {
        cmd.args(["--auth-code", c]);
    }
    // The first sign-in prepares Apple's signing code: minutes, once.
    let ran = match crate::app::run_capture(&mut cmd, Duration::from_secs(900), None) {
        Ok(r) => r,
        Err(e) => return SignIn::Failed(e),
    };
    match failure(&ran) {
        None => SignIn::Ok,
        Some(e) if e.to_ascii_lowercase().contains("auth code") || ran.stdout.contains("2FA") => {
            SignIn::CodeNeeded
        }
        Some(e) => SignIn::Failed(crate::sources::clip(&e.replace(password, "…"), 200)),
    }
}

/// `ipatool auth revoke`.
pub fn sign_out(bin: &Path) -> Result<(), String> {
    let ran = crate::app::run_capture(
        ipatool(bin).args(["auth", "revoke"]),
        Duration::from_secs(60),
        None,
    )?;
    failure(&ran).map_or(Ok(()), Err)
}
