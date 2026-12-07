//! Device presets for Game view and lint.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A screen Mosim previews and lints against. Sizes are CSS pixels in the device's default
/// orientation; `dpr` turns them into the real pixels the linter measures text in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub width: f64,
    pub height: f64,
    pub dpr: f64,
    /// Safe-area insets in CSS pixels: top, right, bottom, left.
    pub safe: [f64; 4],
    pub kind: DeviceKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum DeviceKind {
    Phone,
    Tablet,
    Desktop,
}

impl Device {
    /// Screen size in device pixels.
    #[must_use]
    pub fn pixels(&self) -> (f64, f64) {
        (self.width * self.dpr, self.height * self.dpr)
    }
}

fn device(
    id: &str,
    name: &str,
    size: (f64, f64),
    dpr: f64,
    safe: [f64; 4],
    kind: DeviceKind,
) -> Device {
    Device {
        id: id.to_owned(),
        name: name.to_owned(),
        width: size.0,
        height: size.1,
        dpr,
        safe,
        kind,
    }
}

/// Every device Mosim knows by id.
#[must_use]
pub fn builtin_devices() -> Vec<Device> {
    use DeviceKind::{Desktop, Phone, Tablet};
    vec![
        device(
            "iphone-se",
            "iPhone SE",
            (375.0, 667.0),
            2.0,
            [20.0, 0.0, 0.0, 0.0],
            Phone,
        ),
        device(
            "iphone-15",
            "iPhone 15",
            (393.0, 852.0),
            3.0,
            [59.0, 0.0, 34.0, 0.0],
            Phone,
        ),
        device(
            "iphone-15-pro-max",
            "iPhone 15 Pro Max",
            (430.0, 932.0),
            3.0,
            [59.0, 0.0, 34.0, 0.0],
            Phone,
        ),
        device(
            "pixel-8",
            "Pixel 8",
            (412.0, 915.0),
            2.625,
            [24.0, 0.0, 16.0, 0.0],
            Phone,
        ),
        device(
            "galaxy-s24",
            "Galaxy S24",
            (360.0, 780.0),
            3.0,
            [24.0, 0.0, 16.0, 0.0],
            Phone,
        ),
        device(
            "ipad-mini",
            "iPad mini",
            (744.0, 1133.0),
            2.0,
            [24.0, 0.0, 20.0, 0.0],
            Tablet,
        ),
        device(
            "ipad-pro-13",
            "iPad Pro 13\"",
            (1032.0, 1376.0),
            2.0,
            [24.0, 0.0, 20.0, 0.0],
            Tablet,
        ),
        device(
            "desktop-1080",
            "Desktop 1080p",
            (1920.0, 1080.0),
            1.0,
            [0.0; 4],
            Desktop,
        ),
        device(
            "desktop-1440",
            "Desktop 1440p",
            (2560.0, 1440.0),
            1.0,
            [0.0; 4],
            Desktop,
        ),
    ]
}

/// A custom device id: `custom-<width>x<height>@<dpr>` (CSS pixels), e.g. `custom-390x844@3`.
/// The kind follows the short side: under 600 a phone, under 1024 a tablet, else a desktop.
#[must_use]
pub fn parse_custom(id: &str) -> Option<Device> {
    let spec = id.strip_prefix("custom-")?;
    let (size, dpr) = spec.split_once('@').unwrap_or((spec, "1"));
    let (w, h) = size.split_once('x')?;
    let (w, h, dpr): (f64, f64, f64) = (w.parse().ok()?, h.parse().ok()?, dpr.parse().ok()?);
    if !(w >= 100.0 && h >= 100.0 && w <= 8000.0 && h <= 8000.0 && (0.5..=5.0).contains(&dpr)) {
        return None;
    }
    let short = w.min(h);
    let kind = if short < 600.0 {
        DeviceKind::Phone
    } else if short < 1024.0 {
        DeviceKind::Tablet
    } else {
        DeviceKind::Desktop
    };
    Some(Device {
        id: id.to_owned(),
        name: format!("Custom {w}×{h} @{dpr}x"),
        width: w,
        height: h,
        dpr,
        safe: [0.0; 4],
        kind,
    })
}

/// Resolves the project's device ids to presets and custom devices, skipping unknown ids.
#[must_use]
pub fn resolve_devices(ids: &[String]) -> Vec<Device> {
    let all = builtin_devices();
    ids.iter()
        .filter_map(|id| {
            all.iter()
                .find(|d| &d.id == id)
                .cloned()
                .or_else(|| parse_custom(id))
        })
        .collect()
}
