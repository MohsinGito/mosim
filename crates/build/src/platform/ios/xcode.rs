//! Xcode (doc 16, Toolchains): Mosim can't install it (the App Store does), so it finds it,
//! says exactly what to do when it's missing or old, runs the licence step for the user, and
//! reads the signing teams Xcode knows. Every command Mosim runs gets `DEVELOPER_DIR`, so the
//! Xcode found here is the one that builds, whatever `xcode-select` points at.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::target::PlatformId;
use crate::toolchain::{
    self, InstallKind, InstallPlan, InstallStep, Licence, Located, ToolSource, ToolState,
    ToolStatus,
};
use crate::{Error, Result};

/// The oldest Xcode Capacitor 8's iOS project builds with.
pub const XCODE_MIN: u32 = 16;
/// App Store Connect takes builds made with the iOS 26 SDK (Xcode 26) or newer.
pub const XCODE_STORE_MIN: u32 = 26;
/// Where the App Store sells Xcode.
pub const XCODE_URL: &str = "https://apps.apple.com/app/xcode/id497799835";
/// The licence id Mosim shows for Xcode's agreement.
pub const LICENCE: &str = "xcode";

/// An Xcode found on this Mac.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Xcode {
    /// `/Applications/Xcode.app`.
    pub app: PathBuf,
    /// `27.2`.
    pub version: String,
    pub source: ToolSource,
}

impl Xcode {
    /// `<app>/Contents/Developer`: what `DEVELOPER_DIR` points at.
    #[must_use]
    pub fn developer_dir(&self) -> PathBuf {
        self.app.join("Contents/Developer")
    }

    #[must_use]
    pub fn major(&self) -> u32 {
        toolchain::major(&self.version).unwrap_or(0)
    }
}

/// `Xcode.app`'s version from its `Info.plist` (no process needed).
fn app_version(app: &Path) -> Option<String> {
    let out = Command::new("plutil")
        .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"])
        .arg(app.join("Contents/Info.plist"))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let v = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (out.status.success() && !v.is_empty()).then_some(v)
}

/// `/Applications/Xcode.app/Contents/Developer` → `/Applications/Xcode.app`.
fn app_of(developer_dir: &Path) -> Option<PathBuf> {
    let app = developer_dir.parent()?.parent()?;
    app.extension()
        .is_some_and(|e| e == "app")
        .then(|| app.to_owned())
}

/// The Xcode builds use: the one the user located, `DEVELOPER_DIR`, `xcode-select -p`, then the
/// newest `/Applications/Xcode*.app`. `None` off macOS or without Xcode (the Command Line Tools
/// alone can't build iOS apps).
#[must_use]
pub fn xcode() -> Option<Xcode> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    toolchain::cached("ios.xcode", find)
}

fn find() -> Option<Xcode> {
    let found = |app: PathBuf, source| {
        let version = app_version(&app)?;
        Some(Xcode {
            app,
            version,
            source,
        })
    };
    if let Some(l) = toolchain::remembered("xcode") {
        if let Some(x) = found(l.path, l.source) {
            return Some(x);
        }
    }
    if let Some(dir) = std::env::var_os("DEVELOPER_DIR").filter(|d| !d.is_empty()) {
        if let Some(x) = app_of(Path::new(&dir)).and_then(|a| found(a, ToolSource::System)) {
            return Some(x);
        }
    }
    let selected = Command::new("xcode-select")
        .arg("-p")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
    if let Some(x) = selected
        .as_deref()
        .and_then(app_of)
        .and_then(|a| found(a, ToolSource::System))
    {
        return Some(x);
    }
    let mut apps: Vec<Xcode> = std::fs::read_dir("/Applications")
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("Xcode"))
                && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app"))
        })
        .filter_map(|a| found(a, ToolSource::System))
        .collect();
    apps.sort_by(|a, b| compare_versions(&b.version, &a.version));
    apps.into_iter().next()
}

/// `16.4` < `27.2` < `27.10`.
fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |v: &str| -> Vec<u32> { v.split('.').filter_map(|p| p.parse().ok()).collect() };
    parts(a).cmp(&parts(b))
}

/// `DEVELOPER_DIR` for every command Mosim runs.
#[must_use]
pub fn env() -> Vec<(String, String)> {
    xcode()
        .map(|x| {
            vec![(
                "DEVELOPER_DIR".to_owned(),
                x.developer_dir().display().to_string(),
            )]
        })
        .unwrap_or_default()
}

/// `xcrun` (or another Xcode tool) with `DEVELOPER_DIR` set.
#[must_use]
pub fn tool(name: &str) -> Command {
    let mut cmd = Command::new(name);
    for (k, v) in env() {
        cmd.env(k, v);
    }
    cmd.stdin(Stdio::null());
    cmd
}

/// `xcrun <args>`: its stdout (stderr appended) and success.
pub fn xcrun(args: &[&str]) -> Result<(bool, String)> {
    let out = tool("xcrun")
        .args(args)
        .output()
        .map_err(|e| Error::Invalid(format!("xcrun: {e}")))?;
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok((out.status.success(), text))
}

/// Whether Xcode's licence is accepted and its first-launch packages installed.
#[must_use]
pub fn licence_ok() -> bool {
    if xcode().is_none() {
        return false;
    }
    toolchain::cached("ios.licence", || {
        tool("xcodebuild")
            .arg("-checkFirstLaunchStatus")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

/// iOS simulator runtimes installed: `["26.5", "27.0"]`.
#[must_use]
pub fn runtimes() -> Vec<String> {
    if xcode().is_none() {
        return Vec::new();
    }
    toolchain::cached("ios.runtimes", || {
        xcrun(&["simctl", "list", "runtimes", "-j"])
            .ok()
            .map(|(_, text)| parse_runtimes(&text))
            .unwrap_or_default()
    })
}

#[must_use]
pub fn parse_runtimes(text: &str) -> Vec<String> {
    let json: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    json["runtimes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["isAvailable"].as_bool() != Some(false))
        .filter(|r| {
            r["identifier"]
                .as_str()
                .or_else(|| r["name"].as_str())
                .is_some_and(|i| i.contains("iOS"))
        })
        .filter_map(|r| r["version"].as_str().map(str::to_owned))
        .collect()
}

/// A team Xcode can sign with (from Xcode › Settings › Accounts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Team {
    pub id: String,
    pub name: String,
    /// A free "Personal Team": devices only, apps expire after 7 days, no App Store.
    pub free: bool,
}

/// Teams of the Apple accounts signed in to Xcode.
#[must_use]
pub fn teams() -> Vec<Team> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    toolchain::cached("ios.teams", || {
        let Some(prefs) =
            dirs::home_dir().map(|h| h.join("Library/Preferences/com.apple.dt.Xcode.plist"))
        else {
            return Vec::new();
        };
        Command::new("plutil")
            .args([
                "-extract",
                "IDEProvisioningTeamByIdentifier",
                "json",
                "-o",
                "-",
            ])
            .arg(prefs)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .map(|o| parse_teams(&String::from_utf8_lossy(&o.stdout)))
            .unwrap_or_default()
    })
}

/// `{"<account>": [{"teamID", "teamName", "isFreeProvisioningTeam"}]}`, paid teams first.
#[must_use]
pub fn parse_teams(text: &str) -> Vec<Team> {
    let json: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let mut out: Vec<Team> = Vec::new();
    for team in json
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
        .filter_map(|v| v.as_array())
        .flatten()
    {
        let (Some(id), Some(name)) = (team["teamID"].as_str(), team["teamName"].as_str()) else {
            continue;
        };
        if out.iter().any(|t| t.id == id) {
            continue;
        }
        out.push(Team {
            id: id.to_owned(),
            name: name.to_owned(),
            free: team["isFreeProvisioningTeam"].as_bool().unwrap_or(false),
        });
    }
    out.sort_by(|a, b| a.free.cmp(&b.free).then_with(|| a.name.cmp(&b.name)));
    out
}

/// Whether `id` looks like an Apple team id (`N3MLJQ2JYA`).
#[must_use]
pub fn is_team_id(id: &str) -> bool {
    id.len() == 10
        && id
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

// ---------------------------------------------------------------------------------------------
// The Toolchains rows

pub(crate) fn row(id: &str, label: &str, needs: &str) -> ToolStatus {
    ToolStatus {
        id: id.to_owned(),
        platform: PlatformId::Ios,
        label: label.to_owned(),
        state: ToolState::Missing,
        optional: false,
        version: None,
        path: None,
        source: None,
        needs: needs.to_owned(),
        detail: String::new(),
        install: InstallKind::Managed,
        size: None,
        url: None,
        after: Vec::new(),
    }
}

/// Every iOS tool with what was found.
#[must_use]
pub fn tools() -> Vec<ToolStatus> {
    let mut out = vec![toolchain::node_row(
        PlatformId::Ios,
        "18 or newer (Capacitor's CLI runs on it)",
    )];

    let mut x = row(
        "xcode",
        "Xcode",
        &format!("{XCODE_MIN} or newer ({XCODE_STORE_MIN}+ for the App Store)"),
    );
    x.install = InstallKind::Manual;
    x.url = Some(XCODE_URL.into());
    x.size = Some("~12 GB".into());
    if !cfg!(target_os = "macos") {
        x.detail = "iOS builds need a Mac with Xcode".into();
        x.url = None;
    } else if let Some(found) = xcode() {
        x.version = Some(found.version.clone());
        x.path = Some(found.app.display().to_string());
        x.source = Some(found.source);
        if found.major() < XCODE_MIN {
            x.state = ToolState::Old;
            x.detail = format!(
                "Xcode {} is too old for Capacitor 8: update it from the App Store",
                found.version
            );
        } else if !licence_ok() {
            x.state = ToolState::Licence;
            x.detail = "Accept Xcode's licence: Mosim runs the first-launch step (it asks for your Mac's password)".into();
        } else {
            x.state = ToolState::Ok;
            x.detail = if found.major() < XCODE_STORE_MIN {
                format!("builds for devices; App Store uploads need Xcode {XCODE_STORE_MIN}")
            } else {
                "builds, signs and runs on simulators and iPhones".into()
            };
        }
    } else {
        x.detail = "Install Xcode from the App Store, open it once, then come back".into();
    }
    let xcode_ok = x.ok();
    out.push(x);

    let mut sim = row("ios-simulator", "iOS Simulator", "an iOS simulator runtime");
    sim.optional = true;
    sim.size = Some("~8 GB".into());
    sim.after = vec!["xcode".into()];
    let rts = runtimes();
    if rts.is_empty() {
        sim.detail = if xcode_ok {
            "Only to run without an iPhone: Install downloads the iOS runtime".into()
        } else {
            "Only to run without an iPhone (after Xcode)".into()
        };
    } else {
        sim.state = ToolState::Ok;
        sim.version = rts.last().cloned();
        sim.source = Some(ToolSource::System);
        sim.detail = format!("iOS {}", rts.join(", "));
    }
    out.push(sim);
    out
}

pub fn install_plan(tool: &str) -> Result<InstallPlan> {
    match tool {
        "ios-simulator" => {
            let x = xcode()
                .ok_or_else(|| Error::Invalid("install Xcode from the App Store first".into()))?;
            Ok(InstallPlan {
                tool: tool.into(),
                label: "iOS Simulator runtime".into(),
                steps: vec![InstallStep::Run {
                    label: "Download the iOS platform".into(),
                    program: x.developer_dir().join("usr/bin/xcodebuild"),
                    args: vec!["-downloadPlatform".into(), "iOS".into()],
                    env: env(),
                    stdin: None,
                }],
            })
        }
        "xcode" => Err(Error::Invalid(format!(
            "Install Xcode from the App Store ({XCODE_URL}): Mosim can't install it"
        ))),
        "node" => Err(Error::Invalid(
            "Install Node.js from nodejs.org: Mosim can't install it".into(),
        )),
        other => Err(Error::NotFound(format!("tool {other}"))),
    }
}

/// Points Mosim at an `Xcode.app` (an Xcode beta next to the release, say).
pub fn locate(path: &Path) -> Result<()> {
    let app = if path.extension().is_some_and(|e| e == "app") {
        path.to_owned()
    } else {
        app_of(path)
            .ok_or_else(|| Error::Invalid(format!("{} isn't an Xcode.app", path.display())))?
    };
    if app_version(&app).is_none() || !app.join("Contents/Developer").is_dir() {
        return Err(Error::Invalid(format!(
            "{} doesn't look like Xcode (no Contents/Developer)",
            app.display()
        )));
    }
    toolchain::remember(
        "xcode",
        Some(Located {
            path: app,
            source: ToolSource::User,
        }),
    )
}

// ---------------------------------------------------------------------------------------------
// Licence

/// Xcode's agreement, when it isn't accepted yet.
pub fn licences() -> Result<Vec<Licence>> {
    if xcode().is_none() || licence_ok() {
        return Ok(Vec::new());
    }
    Ok(vec![Licence {
        id: LICENCE.into(),
        platform: PlatformId::Ios,
        text: "Xcode and Apple SDKs Agreement\n\nXcode needs its licence accepted and its first-launch packages installed before it builds. Read the agreement in Xcode › About Xcode › License Agreement, or at https://www.apple.com/legal/sla/docs/xcode.pdf.\n\nAccepting runs `xcodebuild -license accept` and `xcodebuild -runFirstLaunch`. macOS asks for your administrator password: Mosim never sees it.".into(),
    }])
}

/// Accepts Xcode's licence when the user clicked it (macOS's own password prompt).
pub fn accept(ids: &[String]) -> Result<Vec<Licence>> {
    if !ids.iter().any(|i| i == LICENCE) {
        return licences();
    }
    let x = xcode().ok_or_else(|| Error::Invalid("Xcode isn't installed".into()))?;
    let bin = x.developer_dir().join("usr/bin/xcodebuild");
    let quoted = shell_quote(&bin.display().to_string());
    let script = format!(
        "do shell script \"{quoted} -license accept && {quoted} -runFirstLaunch\" with administrator privileges"
    );
    let out = Command::new("osascript")
        .args(["-e", &script])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| Error::Invalid(format!("osascript: {e}")))?;
    toolchain::clear_cache();
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(Error::Invalid(if err.contains("-128") {
            "Cancelled: Xcode's licence is still open".into()
        } else {
            format!("Xcode's licence step failed: {}", err.trim())
        }));
    }
    licences()
}

/// `'…'` for a POSIX shell inside an `AppleScript` string.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''").replace('"', "\\\""))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_teams_paid_first() {
        let teams = parse_teams(
            r#"{"A":[{"teamID":"SLH498MJFN","teamName":"Me (Personal Team)","isFreeProvisioningTeam":true},
                     {"teamID":"N3MLJQ2JYA","teamName":"Cosy Games","isFreeProvisioningTeam":false}],
                "B":[{"teamID":"N3MLJQ2JYA","teamName":"Cosy Games","isFreeProvisioningTeam":false}]}"#,
        );
        assert_eq!(teams.len(), 2);
        assert_eq!(teams[0].id, "N3MLJQ2JYA");
        assert!(teams[1].free);
        assert!(is_team_id("N3MLJQ2JYA"));
        assert!(!is_team_id("n3mljq2jya"));
    }
}
