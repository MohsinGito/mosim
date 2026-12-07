//! `apkpure`: the `APKPure` mirror through `apkeep` (no account). The latest APK or XAPK only.
//! First in the Android order: it needs no one's token service.

use std::path::Path;
use std::process::Command;

use super::{AppRef, Ctx, FetchError, FetchOpts, Fetched, Fetcher, Need, Platform};

pub struct ApkPure;

/// A small, stable free app for the probe.
const PROBE_APP: &str = "com.google.android.calculator";

impl Fetcher for ApkPure {
    fn id(&self) -> &'static str {
        "apkpure"
    }

    fn label(&self) -> &'static str {
        "APKPure mirror"
    }

    fn platform(&self) -> Option<Platform> {
        Some(Platform::Android)
    }

    fn tools(&self) -> &'static [&'static str] {
        &["apkeep"]
    }

    fn needs(&self) -> Need {
        Need::Nothing
    }

    fn fetch(
        &self,
        cx: &Ctx<'_>,
        app: &AppRef,
        _: &FetchOpts,
        out: &Path,
    ) -> Result<Fetched, FetchError> {
        let pkg = app.android.as_deref().ok_or_else(|| FetchError::Missing {
            why: "no Play package".to_owned(),
        })?;
        let ran = super::run(
            Command::new(cx.tool("apkeep")?)
                .args([
                    "-a",
                    pkg,
                    "-d",
                    "apk-pure",
                    "-o",
                    "acknowledge_dangers=true",
                ])
                .arg(out),
            cx,
        )?;
        let files = super::files_with(out, &["apk", "xapk", "apks"]);
        if !files.is_empty() {
            return Ok(Fetched {
                what: super::describe_android(&files),
                files,
                version: None,
            });
        }
        if ran.code == Some(0) {
            return Err(FetchError::Missing {
                why: format!("no file for {pkg}"),
            });
        }
        match super::classify(&ran.tail()) {
            // apkeep says little; a failure with no file is most often an app APKPure lacks.
            FetchError::Broken { why } if !looks_like_network(&why) => {
                Err(FetchError::Missing { why })
            }
            other => Err(other),
        }
    }

    fn probe(&self, cx: &Ctx<'_>) -> Result<String, FetchError> {
        let ran = super::run(
            Command::new(cx.tool("apkeep")?).args(["-l", "-a", PROBE_APP, "-d", "apk-pure"]),
            cx,
        )?;
        let listed = ran
            .stdout
            .lines()
            .any(|l| l.chars().any(|c| c.is_ascii_digit()));
        if ran.code == Some(0) && listed {
            Ok("lists versions".to_owned())
        } else {
            Err(FetchError::Broken {
                why: format!("can't list {PROBE_APP}: {}", ran.tail()),
            })
        }
    }
}

fn looks_like_network(why: &str) -> bool {
    let l = why.to_ascii_lowercase();
    [
        "connect",
        "timed out",
        "timeout",
        "dns",
        "tls",
        "network",
        "403",
        "500",
        "502",
        "503",
    ]
    .iter()
    .any(|w| l.contains(w))
}
