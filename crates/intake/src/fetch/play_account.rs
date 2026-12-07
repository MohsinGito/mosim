//! `play-account`: Google Play through `goopdl` with the user's Google account (an AAS token
//! from Settings › Accounts, kept in the OS keychain). The region of the account, and apps the
//! anonymous accounts can't see. The token reaches goopdl only through its environment.
//!
//! Signing in: Mosim's own browser window opens Google's `EmbeddedSetup`, reads the one-time
//! `oauth_token` cookie, and [`aas_token`] exchanges it for the long-lived AAS token (the same
//! request goopdl's `auth login` makes). The form goes to curl on stdin, never on its command line.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::{AccountKind, AppRef, Ctx, FetchError, FetchOpts, Fetched, Fetcher, Need, Platform};
use crate::sources::percent_encode;

pub struct PlayAccount;

impl Fetcher for PlayAccount {
    fn id(&self) -> &'static str {
        "play-account"
    }

    fn label(&self) -> &'static str {
        "Google Play, your Google account"
    }

    fn platform(&self) -> Option<Platform> {
        Some(Platform::Android)
    }

    fn tools(&self) -> &'static [&'static str] {
        &["goopdl"]
    }

    fn needs(&self) -> Need {
        Need::Account(AccountKind::Google)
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
        let account =
            cx.accounts
                .get(AccountKind::Google)
                .ok_or_else(|| FetchError::AuthNeeded {
                    why: AccountKind::Google.missing().to_owned(),
                })?;
        super::play_anon::download(cx, Some(&account), app, opts, out)
    }

    fn probe(&self, cx: &Ctx<'_>) -> Result<String, FetchError> {
        let account =
            cx.accounts
                .get(AccountKind::Google)
                .ok_or_else(|| FetchError::AuthNeeded {
                    why: AccountKind::Google.missing().to_owned(),
                })?;
        super::play_anon::probe(cx, Some(&account))
    }
}

const AUTH_URL: &str = "https://android.clients.google.com/auth";

/// Google's own reasons, the only text of an answer ever shown.
const AUTH_ERRORS: &[&str] = &[
    "BadAuthentication",
    "NeedsBrowser",
    "TokenExpired",
    "ServiceUnavailable",
    "NoAASToken",
];

/// Exchanges `EmbeddedSetup`'s one-time `oauth2_4/…` token for an AAS token.
pub fn aas_token(email: &str, oauth_token: &str) -> Result<String, String> {
    let email = email.trim();
    let oauth_token = oauth_token.trim();
    if email.is_empty() || !email.contains('@') {
        return Err("the Google account's email is missing".to_owned());
    }
    if !oauth_token.starts_with("oauth2_4/") {
        return Err("that isn't Google's oauth_token (it starts with oauth2_4/)".to_owned());
    }
    let form = [
        ("Email", email),
        ("Token", oauth_token),
        ("ACCESS_TOKEN", "1"),
        ("add_account", "1"),
        ("callerPkg", "com.google.android.gms"),
        ("callerSig", "38918a453d07199354f8b19af05ec6562ced5788"),
        ("device_country", "us"),
        ("droidguard_results", "null"),
        ("get_accountid", "1"),
        ("google_play_services_version", "240913000"),
        ("lang", "en"),
        ("sdk_version", "28"),
        ("service", "ac2dm"),
    ]
    .iter()
    .map(|(k, v)| format!("{k}={}", percent_encode(v)))
    .collect::<Vec<_>>()
    .join("&");
    let curl = which::which("curl").map_err(|_| "curl isn't installed".to_owned())?;
    let ran = crate::app::run_capture(
        Command::new(curl).args([
            "--silent",
            "--show-error",
            "--proto",
            "=https",
            "--max-time",
            "30",
            "--header",
            "Content-Type: application/x-www-form-urlencoded",
            "--header",
            "Accept-Encoding: identity",
            "--header",
            "app: com.google.android.gms",
            "--user-agent",
            "",
            "--data-binary",
            "@-",
            AUTH_URL,
        ]),
        Duration::from_secs(40),
        Some(form.as_bytes()),
    )?;
    parse_auth(&ran.stdout).unwrap_or_else(|| {
        Err(if ran.code == Some(0) {
            "Google sent no token".to_owned()
        } else {
            "Google's sign-in service didn't answer".to_owned()
        })
    })
}

/// `Token=…` from Google's answer, or its reason.
fn parse_auth(body: &str) -> Option<Result<String, String>> {
    let mut token = None;
    let mut error = None;
    for line in body.lines() {
        if let Some((k, v)) = line.split_once('=') {
            match k {
                "Token" if !v.is_empty() => token = Some(v.to_owned()),
                "Error" => error = Some(v.to_owned()),
                _ => {}
            }
        }
    }
    if let Some(t) = token {
        return Some(Ok(t));
    }
    let e = error?;
    Some(Err(if AUTH_ERRORS.contains(&e.as_str()) {
        format!("Google refused the sign-in ({e}); sign in again")
    } else {
        "Google refused the sign-in; sign in again".to_owned()
    }))
}
