//! Devices (doc 16, Device): what can run a build. Platforms list theirs ([`crate::platform::
//! Platform::devices`]): phones over USB or Wi-Fi, emulators (running or not), browsers. The
//! daemon keeps the list live and runs the actions; nothing here knows a tool's flags.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::now_ms;
use crate::target::{PlatformId, Profile, Target};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, rename = "BuildDeviceKind")]
pub enum DeviceKind {
    /// A phone on a cable.
    Usb,
    /// A phone over the network (paired).
    Wifi,
    /// A running emulator or simulator.
    Emulator,
    /// An emulator that exists but is off: Run boots it.
    Virtual,
    /// A browser on this machine.
    Browser,
    /// This computer: desktop builds run here.
    Local,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum DeviceState {
    Online,
    /// Connected but not answering (booting, or a stale Wi-Fi link).
    Offline,
    /// The phone hasn't allowed this computer yet.
    Unauthorized,
    /// An emulator that is off.
    Off,
    Booting,
}

/// Something that runs a build.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "BuildDevice")]
pub struct Device {
    /// `android:<serial>`, `avd:<name>`, `browser:chrome`, `sim:<udid>`, `ios:<udid>`, `local:macos`.
    pub id: String,
    pub platform: PlatformId,
    pub name: String,
    pub kind: DeviceKind,
    pub state: DeviceState,
    /// `Android 15`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub os: Option<String>,
    /// What to do when it isn't usable ("Allow USB debugging on the phone").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hint: Option<String>,
}

impl Device {
    #[must_use]
    pub fn usable(&self) -> bool {
        matches!(self.state, DeviceState::Online | DeviceState::Off)
    }

    /// The part after `<kind>:`: an adb serial, an AVD name, a browser id.
    #[must_use]
    pub fn handle(&self) -> &str {
        self.id.split_once(':').map_or(&self.id, |(_, h)| h)
    }
}

/// What the Device page's buttons do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DeviceAction {
    /// Starts an emulator that is off.
    Boot,
    /// Starts the target's app.
    Launch,
    Stop,
    Restart,
    /// Installs the target's latest build (or `build`).
    Install,
    Uninstall,
    /// Clears the app's data (a fresh save).
    Clear,
    /// A screenshot, saved to Studio.
    Shot,
    /// Starts recording the screen.
    Record,
    /// Stops recording and saves the video to Studio.
    StopRecord,
    /// Opens a live mirror window.
    Mirror,
    /// Opens the browser's `DevTools` for the web layer.
    Devtools,
    /// Forgets a Wi-Fi device.
    Disconnect,
}

/// What an action needs.
pub struct ActionCtx<'a> {
    pub device: &'a Device,
    pub target: Option<&'a Target>,
    /// The artifact to install (an `.apk`).
    pub artifact: Option<&'a Path>,
    /// Where shots and recordings go.
    pub media_dir: &'a Path,
    /// The game URL with the live link (browsers open it).
    pub dev_url: Option<&'a str>,
}

/// What an action did.
pub struct ActionOutcome {
    pub message: String,
    /// A file it made (a screenshot), or the one a recording will be saved to.
    pub file: Option<PathBuf>,
    /// A process it started that the daemon keeps (a recording, a mirror window).
    pub child: Option<std::process::Child>,
}

impl ActionOutcome {
    #[must_use]
    pub fn said(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            file: None,
            child: None,
        }
    }
}

/// What installing and launching a build on a device needs.
pub struct RunCtx<'a> {
    pub device: &'a Device,
    pub target: &'a Target,
    pub profile: Profile,
    /// The build to install; `None` when the device loads the dev server (a browser).
    pub artifact: Option<&'a Path>,
    /// The game URL with the live link.
    pub dev_url: Option<&'a str>,
    /// Ports on the device that reach this computer: `(device, host)` (the dev server, the
    /// live link).
    pub reverse: &'a [(u16, u16)],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum LogLevel {
    Verbose,
    Debug,
    Info,
    Warn,
    Error,
}

impl LogLevel {
    #[must_use]
    pub fn parse(s: &str) -> Self {
        match s.to_ascii_lowercase().as_str() {
            "v" | "verbose" | "trace" => Self::Verbose,
            "d" | "debug" => Self::Debug,
            "w" | "warn" | "warning" => Self::Warn,
            "e" | "f" | "a" | "error" | "fatal" | "assert" => Self::Error,
            _ => Self::Info,
        }
    }
}

/// One frame of a stack trace, mapped to the game's source when Mosim could.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LogFrame {
    /// Project-relative when mapped (`src/shop.ts`), else the URL or path as printed.
    pub file: String,
    pub line: u32,
    pub col: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub func: Option<String>,
    /// Mapped through a source map (or the dev server's original file).
    pub mapped: bool,
    /// The file is in the project (Open file works).
    pub local: bool,
}

/// One log line from a device, whatever printed it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LogLine {
    #[ts(type = "number")]
    pub seq: u64,
    /// Unix ms.
    pub time: f64,
    pub level: LogLevel,
    /// `game` (the game's console and the runtime), `android`, `system`.
    pub source: String,
    /// The logging tag, when the platform has one (`chromium`, `ActivityManager`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tag: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub frames: Vec<LogFrame>,
}

/// The Stats strip: the runtime's numbers over the live link, and the OS's where it gives them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DeviceStats {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fps: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub frame_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub draws: Option<f64>,
    /// The app's memory (PSS on Android), MB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub memory_mb: Option<f64>,
    /// JS heap from the runtime, MB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub heap_mb: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub battery: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub battery_temp_c: Option<f64>,
    /// `none`, `light`, `moderate`, `severe`…
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub thermal: Option<String>,
    /// The last minute of fps samples, oldest first.
    #[serde(default)]
    pub fps_history: Vec<f64>,
}

/// Browsers on this machine, as devices (web targets run in them).
#[must_use]
pub fn browsers() -> Vec<Device> {
    let found = |paths: &[&str], bins: &[&str]| {
        paths.iter().any(|p| Path::new(p).exists()) || bins.iter().any(|b| which::which(b).is_ok())
    };
    let mut out = Vec::new();
    let mut add = |id: &str, name: &str| {
        out.push(Device {
            id: format!("browser:{id}"),
            platform: PlatformId::Web,
            name: name.to_owned(),
            kind: DeviceKind::Browser,
            state: DeviceState::Online,
            os: None,
            hint: None,
        });
    };
    if found(
        &[
            "/Applications/Google Chrome.app",
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        ],
        &["google-chrome", "google-chrome-stable", "chromium"],
    ) {
        add("chrome", "Chrome");
    }
    if found(&["/Applications/Microsoft Edge.app"], &["microsoft-edge"]) {
        add("edge", "Edge");
    }
    if found(
        &[
            "/Applications/Firefox.app",
            "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
        ],
        &["firefox"],
    ) {
        add("firefox", "Firefox");
    }
    if cfg!(target_os = "macos") && Path::new("/Applications/Safari.app").exists() {
        add("safari", "Safari");
    }
    add("default", "Default browser");
    out
}

/// Opens a URL in a browser on this machine (`default` is the system's).
pub fn open_in_browser(browser: &str, url: &str) -> std::io::Result<()> {
    use std::process::Command;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let app = match browser {
            "chrome" => Some("Google Chrome"),
            "edge" => Some("Microsoft Edge"),
            "firefox" => Some("Firefox"),
            "safari" => Some("Safari"),
            _ => None,
        };
        let mut c = Command::new("open");
        if let Some(app) = app {
            c.args(["-a", app]);
        }
        c.arg(url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        let exe = match browser {
            "chrome" => "chrome",
            "edge" => "msedge",
            "firefox" => "firefox",
            _ => "",
        };
        c.args(["/C", "start", "", exe, url]);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let bin = match browser {
            "chrome" => "google-chrome",
            "edge" => "microsoft-edge",
            "firefox" => "firefox",
            _ => "xdg-open",
        };
        let mut c = Command::new(bin);
        c.arg(url);
        c
    };
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
}

/// Every device of every available platform (blocking: platforms ask their tools).
#[must_use]
pub fn all() -> Vec<Device> {
    crate::platform::all()
        .into_iter()
        .flat_map(super::platform::Platform::devices)
        .collect()
}

/// `.mosim/studio/device-captures/`: where shots and recordings land, as Studio media.
#[must_use]
pub fn media_dir(project: &mosim_project::Project) -> PathBuf {
    project.meta_dir().join("studio").join("device-captures")
}

/// `pixel-8-20261108-120104.png`: a capture's file name.
#[must_use]
pub fn capture_name(device: &Device, ext: &str) -> String {
    let slug: String = device
        .name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .split('-')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    format!("{slug}-{}.{ext}", crate::run::stamp())
}

/// Random lowercase letters and digits (tokens, pairing codes).
#[must_use]
pub fn random(len: usize, alphabet: &[u8]) -> String {
    let mut bytes = vec![0u8; len];
    if getrandom::fill(&mut bytes).is_err() {
        // No OS randomness: the clock is still unguessable enough for a pairing code.
        let seed = now_ms();
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = u8::try_from((seed >> ((i % 8) * 8)) & 0xff).unwrap_or(0)
                ^ u8::try_from(i & 0xff).unwrap_or(0);
        }
    }
    bytes
        .iter()
        .map(|b| char::from(alphabet[usize::from(*b) % alphabet.len()]))
        .collect()
}

/// The token a device build's live link connects with (`.mosim/local/device-link.token`): it
/// opens `/link` for this project only, never the rest of the API.
#[must_use]
pub fn link_token(project: &mosim_project::Project) -> String {
    let path = project.local_dir().join("device-link.token");
    if let Ok(t) = std::fs::read_to_string(&path) {
        let t = t.trim();
        if t.len() >= 24 {
            return t.to_owned();
        }
    }
    let token = random(32, b"abcdefghijklmnopqrstuvwxyz0123456789");
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&path, &token);
    token
}

/// An SVG QR code for `text` (Wi-Fi pairing).
#[must_use]
pub fn qr_svg(text: &str) -> Option<String> {
    let code = qrcode::QrCode::new(text.as_bytes()).ok()?;
    Some(
        code.render::<qrcode::render::svg::Color<'_>>()
            .min_dimensions(220, 220)
            .quiet_zone(true)
            .build(),
    )
}
