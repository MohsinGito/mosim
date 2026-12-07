//! `phone`: the exact copy installed on the user's Android phone, pulled with `adb` (USB
//! debugging on). Only reads: nothing is installed or run on the phone or here.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::{AppRef, Ctx, FetchError, FetchOpts, Fetched, Fetcher, Need, Platform};

pub struct Phone;

impl Fetcher for Phone {
    fn id(&self) -> &'static str {
        "phone"
    }

    fn label(&self) -> &'static str {
        "Your Android phone"
    }

    fn platform(&self) -> Option<Platform> {
        Some(Platform::Android)
    }

    fn tools(&self) -> &'static [&'static str] {
        &["adb"]
    }

    fn needs(&self) -> Need {
        Need::Device
    }

    fn ask(&self, cx: &Ctx<'_>) -> Option<String> {
        let adb = cx.tool("adb").ok()?;
        (phones(&adb) == 0).then(|| {
            "connect an Android phone with USB debugging on and the game installed".to_owned()
        })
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
        pull(&cx.tool("adb")?, pkg, out)?;
        let files = super::files_with(out, &["apk"]);
        Ok(Fetched {
            what: super::describe_android(&files),
            files,
            version: None,
        })
    }

    fn probe(&self, cx: &Ctx<'_>) -> Result<String, FetchError> {
        let n = phones(&cx.tool("adb")?);
        Ok(crate::sources::plural(n, "phone"))
    }
}

/// Phones `adb devices` lists as ready.
fn phones(adb: &Path) -> usize {
    crate::app::run_tool(Command::new(adb).arg("devices"), Duration::from_secs(15)).map_or(
        0,
        |out| {
            out.lines()
                .skip(1)
                .filter(|l| l.split_whitespace().nth(1) == Some("device"))
                .count()
        },
    )
}

/// Pulls an installed package's APKs (base and splits) into `out`.
pub fn pull(adb: &Path, package: &str, out: &Path) -> Result<(), FetchError> {
    if package.is_empty()
        || !package
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
    {
        return Err(FetchError::Missing {
            why: format!("{package:?} is not a package id"),
        });
    }
    let listed = crate::app::run_tool(
        Command::new(adb).args(["shell", "pm", "path", package]),
        Duration::from_secs(30),
    )
    .map_err(|e| FetchError::Broken {
        why: format!("adb: {e}"),
    })?;
    let paths: Vec<&str> = listed
        .lines()
        .filter_map(|l| l.trim().strip_prefix("package:"))
        .filter(|p| p.ends_with(".apk"))
        .collect();
    if paths.is_empty() {
        return Err(FetchError::Missing {
            why: format!("{package} is not installed on the connected phone"),
        });
    }
    std::fs::create_dir_all(out).map_err(|e| FetchError::Broken { why: e.to_string() })?;
    for p in &paths {
        let name = p.rsplit('/').next().unwrap_or("base.apk");
        crate::app::run_tool(
            Command::new(adb).arg("pull").arg(p).arg(out.join(name)),
            Duration::from_secs(1800),
        )
        .map_err(|e| FetchError::Broken {
            why: format!("adb pull: {e}"),
        })?;
    }
    Ok(())
}
