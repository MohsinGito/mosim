//! `play-anon`: Google Play itself through `goopdl`, with anonymous tokens from Aurora's
//! dispenser (no account). Base APK, splits, OBBs and asset packs, each checked against Google's
//! SHA-256 (`--integrity-manifest`). Also the goopdl runner `play-account` shares: only this file
//! and that one know goopdl's flags.
//!
//! goopdl keeps its tokens in its own folder under `~/.mosim/fetch/goopdl/` (never the user's
//! `~/.config/goopdl`), one for anonymous and one for the account, so the two never mix.

use std::path::Path;
use std::process::Command;

use super::{Account, AppRef, Ctx, FetchError, FetchOpts, Fetched, Fetcher, Need, Platform};

pub struct PlayAnon;

/// A small, stable free app for the probe.
pub(super) const PROBE_APP: &str = "com.google.android.calculator";

impl Fetcher for PlayAnon {
    fn id(&self) -> &'static str {
        "play-anon"
    }

    fn label(&self) -> &'static str {
        "Google Play, anonymous"
    }

    fn platform(&self) -> Option<Platform> {
        Some(Platform::Android)
    }

    fn tools(&self) -> &'static [&'static str] {
        &["goopdl"]
    }

    fn needs(&self) -> Need {
        Need::Nothing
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
        download(cx, None, app, opts, out)
    }

    fn probe(&self, cx: &Ctx<'_>) -> Result<String, FetchError> {
        probe(cx, None)
    }
}

/// goopdl with its cache in Mosim's folder and, for `play-account`, the account in its env.
pub(super) fn goopdl(cx: &Ctx<'_>, account: Option<&Account>) -> Result<Command, FetchError> {
    let mut cmd = Command::new(cx.tool("goopdl")?);
    let dir = cx
        .home
        .join("fetch/goopdl")
        .join(if account.is_some() { "account" } else { "anon" });
    let _ = std::fs::create_dir_all(&dir);
    cmd.env("GOOPDL_CONFIG_DIR", &dir)
        .env_remove("GOOPDL_ACCOUNT_EMAIL")
        .env_remove("GOOPDL_AAS_TOKEN")
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .env("COLUMNS", "200");
    if let Some(a) = account {
        cmd.env("GOOPDL_ACCOUNT_EMAIL", &a.email)
            .env("GOOPDL_AAS_TOKEN", a.secret.as_deref().unwrap_or_default());
    }
    Ok(cmd)
}

/// `goopdl download <pkg> --splits --extras` into `out`.
pub(super) fn download(
    cx: &Ctx<'_>,
    account: Option<&Account>,
    app: &AppRef,
    opts: &FetchOpts,
    out: &Path,
) -> Result<Fetched, FetchError> {
    let pkg = app.android.as_deref().ok_or_else(|| FetchError::Missing {
        why: "no Play package".to_owned(),
    })?;
    let mut cmd = goopdl(cx, account)?;
    cmd.args(["download", pkg, "--splits", "--extras", "-o"])
        .arg(out)
        .arg("--integrity-manifest")
        .arg(out.join(".integrity.json"));
    if let Some(v) = &opts.version {
        cmd.args(["-v", v]);
    }
    let ran = super::run(&mut cmd, cx)?;
    if ran.code != Some(0) {
        return Err(error(&ran, account.is_some()));
    }
    let files = super::files_with(out, &["apk", "obb"]);
    if files.is_empty() {
        return Err(FetchError::Missing {
            why: format!("goopdl wrote no file for {pkg}"),
        });
    }
    Ok(Fetched {
        version: version_code(pkg, &files),
        what: super::describe_android(&files),
        files,
    })
}

/// `goopdl info <small app>`: a details call, no download.
pub(super) fn probe(cx: &Ctx<'_>, account: Option<&Account>) -> Result<String, FetchError> {
    let mut cmd = goopdl(cx, account)?;
    let ran = super::run(cmd.args(["info", PROBE_APP]), cx)?;
    if ran.code == Some(0) {
        Ok("details ok".to_owned())
    } else {
        Err(error(&ran, account.is_some()))
    }
}

/// goopdl's exit codes: 2 bad configuration, 3 authentication, 4 version unavailable, 5 rate
/// limited; 1 is anything else (read from its message).
fn error(ran: &crate::app::Ran, account: bool) -> FetchError {
    let why = ran.tail();
    match ran.code {
        Some(2 | 3) if account => FetchError::AuthNeeded { why },
        Some(3) => FetchError::Broken {
            why: format!("token dispenser: {why}"),
        },
        Some(4) => FetchError::Missing {
            why: format!("version not available: {why}"),
        },
        Some(5) => FetchError::RateLimited { secs: None },
        // A file Google sent no digest for: this app, not the way.
        _ if why.contains("digest") || why.contains("integrity") => FetchError::Missing {
            why: format!("not verifiable: {why}"),
        },
        _ => super::classify(&why),
    }
}

/// The version code from the base APK's name (`{pkg}-{vc}.apk`).
fn version_code(pkg: &str, files: &[std::path::PathBuf]) -> Option<String> {
    files.iter().find_map(|f| {
        let name = f.file_name()?.to_str()?;
        let vc = name
            .strip_prefix(pkg)?
            .strip_prefix('-')?
            .strip_suffix(".apk")?;
        vc.chars()
            .all(|c| c.is_ascii_digit())
            .then(|| vc.to_owned())
    })
}
