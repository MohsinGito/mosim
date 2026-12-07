//! Capabilities (doc 16, Setup and Free checks): the device features the game's code uses (from
//! the index: `navigator.vibrate`, `Haptics`, `getUserMedia`, geolocation…) against what the
//! target declares. Android declares permissions (`settings.permissions`); iOS declares a usage
//! string per feature (`settings.usage`, written to `Info.plist`). A used feature that isn't
//! declared fails on the device or in review; a declared one nothing uses is flagged by stores.

use mosim_index::CapabilityUse;
use serde_json::{Map, Value, json};

use crate::checks::{BuildCheck, CheckLevel};
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::target::{PlatformId, Profile, Target};

/// What the free checks know from the game's code, read from the index by the caller.
#[derive(Debug, Clone, Default)]
pub struct CodeFacts {
    pub capabilities: Vec<CapabilityUse>,
}

/// One capability's declaration on a platform.
struct Declare {
    cap: &'static str,
    /// The permission or `Info.plist` key that declares it.
    name: &'static str,
    /// Other names that declare it too (coarse location).
    also: &'static [&'static str],
    /// Declared even when the code never uses it (the `WebView` needs the internet).
    always: bool,
}

const ANDROID: [Declare; 7] = [
    Declare {
        cap: "network",
        name: "INTERNET",
        also: &[],
        always: true,
    },
    Declare {
        cap: "vibrate",
        name: "VIBRATE",
        also: &[],
        always: false,
    },
    Declare {
        cap: "camera",
        name: "CAMERA",
        also: &[],
        always: false,
    },
    Declare {
        cap: "microphone",
        name: "RECORD_AUDIO",
        also: &["MODIFY_AUDIO_SETTINGS"],
        always: false,
    },
    Declare {
        cap: "location",
        name: "ACCESS_FINE_LOCATION",
        also: &["ACCESS_COARSE_LOCATION"],
        always: false,
    },
    Declare {
        cap: "notifications",
        name: "POST_NOTIFICATIONS",
        also: &[],
        always: false,
    },
    Declare {
        cap: "wake-lock",
        name: "WAKE_LOCK",
        also: &[],
        always: false,
    },
];

/// iOS needs a usage string (`settings.usage.<cap>`) for these; the rest need nothing.
const IOS: [Declare; 4] = [
    Declare {
        cap: "camera",
        name: "NSCameraUsageDescription",
        also: &[],
        always: false,
    },
    Declare {
        cap: "microphone",
        name: "NSMicrophoneUsageDescription",
        also: &[],
        always: false,
    },
    Declare {
        cap: "location",
        name: "NSLocationWhenInUseUsageDescription",
        also: &[],
        always: false,
    },
    Declare {
        cap: "tracking",
        name: "NSUserTrackingUsageDescription",
        also: &[],
        always: false,
    },
];

/// `Info.plist` usage keys for `settings.usage` (the iOS wrapper writes them).
#[must_use]
pub fn ios_usage_keys(target: &Target) -> Vec<(&'static str, Option<String>)> {
    let usage = target.settings.get("usage").and_then(Value::as_object);
    IOS.iter()
        .map(|d| {
            let text = usage
                .and_then(|u| u.get(d.cap))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            (d.name, text)
        })
        .collect()
}

/// A capability the code uses that the target doesn't declare.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Missing {
    pub cap: String,
    /// What to declare (`VIBRATE`, `NSCameraUsageDescription`).
    pub name: String,
    /// The first place the code uses it (`src/feel.ts:12`).
    pub at: String,
}

/// A declaration nothing in the code uses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unused {
    pub cap: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Review {
    pub missing: Vec<Missing>,
    pub unused: Vec<Unused>,
    /// Declared and used.
    pub used: Vec<String>,
}

fn declares(platform: PlatformId) -> &'static [Declare] {
    match platform {
        PlatformId::Android => &ANDROID,
        PlatformId::Ios => &IOS,
        _ => &[],
    }
}

/// Whether the platform declares capabilities at all (web and desktop don't).
#[must_use]
pub fn applies(target: &Target) -> bool {
    !declares(target.platform).is_empty()
}

fn declared(target: &Target) -> Vec<String> {
    match target.platform {
        PlatformId::Android => crate::platform::android::wrapper::permissions(target),
        PlatformId::Ios => ios_usage_keys(target)
            .into_iter()
            .filter(|(_, text)| text.is_some())
            .map(|(key, _)| key.to_owned())
            .collect(),
        _ => Vec::new(),
    }
}

/// The target's declarations against the code's uses.
#[must_use]
pub fn review(target: &Target, facts: &CodeFacts) -> Review {
    let have = declared(target);
    let mut out = Review::default();
    for d in declares(target.platform) {
        let first = facts.capabilities.iter().find(|u| u.cap == d.cap);
        let is_declared = have
            .iter()
            .any(|h| h == d.name || d.also.contains(&h.as_str()));
        match (first, is_declared) {
            (Some(u), false) => out.missing.push(Missing {
                cap: d.cap.to_owned(),
                name: d.name.to_owned(),
                at: format!("{}:{}", u.path, u.line),
            }),
            (None, true) if !d.always => {
                let name = have
                    .iter()
                    .find(|h| *h == d.name || d.also.contains(&h.as_str()))
                    .cloned()
                    .unwrap_or_else(|| d.name.to_owned());
                out.unused.push(Unused {
                    cap: d.cap.to_owned(),
                    name,
                });
            }
            (Some(_), true) => out.used.push(d.name.to_owned()),
            _ => {}
        }
    }
    out
}

/// The Setup row: `None` on platforms that declare nothing.
#[must_use]
pub fn row(target: &Target, facts: &CodeFacts) -> Option<ReadyRow> {
    if !applies(target) {
        return None;
    }
    let r = review(target, facts);
    let mut parts = Vec::new();
    if !r.missing.is_empty() {
        parts.push(format!(
            "used, not declared: {}",
            r.missing
                .iter()
                .map(|m| format!("{} ({})", m.name, m.at))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    if !r.unused.is_empty() {
        parts.push(format!(
            "declared, never used: {}",
            r.unused
                .iter()
                .map(|u| u.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    Some(if parts.is_empty() {
        ReadyRow::new(
            "capabilities",
            "Capabilities",
            ReadyStatus::Ok,
            if r.used.is_empty() {
                "The code uses no device features that need declaring".to_owned()
            } else {
                format!("{}: each used by the code", r.used.join(", "))
            },
        )
    } else {
        // iOS usage strings are words the player reads: an agent (or the user) writes them.
        let fix = if target.platform == PlatformId::Ios && !r.missing.is_empty() {
            ("Write with agent", FixAction::Agent, "setup")
        } else {
            ("Fix", FixAction::Apply, "capabilities")
        };
        ReadyRow::new(
            "capabilities",
            "Capabilities",
            ReadyStatus::Warn,
            parts.join(" · "),
        )
        .fix(fix.0, fix.1, fix.2)
    })
}

/// Build checks: a missing declaration is an error on a release build for a store (review or
/// the device refuses it), else a warning; unused ones are warnings.
#[must_use]
pub fn checks(target: &Target, profile: Profile, facts: &CodeFacts) -> Vec<BuildCheck> {
    let r = review(target, facts);
    let strict = profile.optimized() && target.store.is_some();
    let mut out = Vec::new();
    for m in r.missing {
        out.push(
            BuildCheck::new(
                if strict {
                    CheckLevel::Error
                } else {
                    CheckLevel::Warning
                },
                "capabilities.missing",
                format!(
                    "The code uses {} ({}) but the target doesn't declare {}",
                    m.cap, m.at, m.name
                ),
            )
            .at(settings_field(target)),
        );
    }
    for u in r.unused {
        out.push(
            BuildCheck::new(
                CheckLevel::Warning,
                "capabilities.unused",
                format!(
                    "{} is declared but nothing in the code uses {}: stores flag unused permissions",
                    u.name, u.cap
                ),
            )
            .at(settings_field(target)),
        );
    }
    out
}

fn settings_field(target: &Target) -> &'static str {
    if target.platform == PlatformId::Ios {
        "settings.usage"
    } else {
        "settings.permissions"
    }
}

/// Adds what's missing and removes what's unused (0 tokens: the Ready row's Fix). iOS usage
/// strings are only removed: their words come from the user or an agent. Returns one line per
/// change.
pub fn apply(target: &mut Target, facts: &CodeFacts) -> Vec<String> {
    let r = review(target, facts);
    let mut changes = Vec::new();
    match target.platform {
        PlatformId::Android => {
            let mut list = crate::platform::android::wrapper::permissions(target);
            for m in &r.missing {
                list.push(m.name.clone());
                changes.push(format!("added {} (used at {})", m.name, m.at));
            }
            for u in &r.unused {
                list.retain(|p| p != &u.name);
                changes.push(format!("removed {} (nothing uses {})", u.name, u.cap));
            }
            target.settings.insert("permissions".into(), json!(list));
        }
        PlatformId::Ios => {
            let mut usage = target
                .settings
                .get("usage")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_else(Map::new);
            for u in &r.unused {
                if usage.remove(&u.cap).is_some() {
                    changes.push(format!(
                        "removed the {} usage string (nothing uses it)",
                        u.cap
                    ));
                }
            }
            target.settings.insert("usage".into(), Value::Object(usage));
        }
        _ => {}
    }
    if !changes.is_empty() {
        let field = settings_field(target).to_owned();
        target.agent_filled.retain(|f| f != &field);
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn uses(caps: &[(&str, &str, u32)]) -> CodeFacts {
        CodeFacts {
            capabilities: caps
                .iter()
                .map(|(cap, path, line)| CapabilityUse {
                    cap: (*cap).into(),
                    path: (*path).into(),
                    line: *line,
                    snippet: None,
                })
                .collect(),
        }
    }

    fn android(permissions: &[&str]) -> Target {
        serde_json::from_value(json!({
            "id": "android", "platform": "android", "builder": "web",
            "identity": { "name": "G", "version": "1.0.0", "appId": "com.a.b" },
            "settings": { "permissions": permissions }
        }))
        .unwrap()
    }

    #[test]
    fn flags_unused_and_missing_android_permissions() {
        let target = android(&["INTERNET", "CAMERA"]);
        let facts = uses(&[("vibrate", "src/feel.ts", 12), ("network", "src/api.ts", 3)]);
        let r = review(&target, &facts);
        assert_eq!(r.missing.len(), 1);
        assert_eq!(r.missing[0].name, "VIBRATE");
        assert_eq!(r.missing[0].at, "src/feel.ts:12");
        assert_eq!(
            r.unused,
            [Unused {
                cap: "camera".into(),
                name: "CAMERA".into()
            }]
        );
        let row = row(&target, &facts).unwrap();
        assert_eq!(row.status, ReadyStatus::Warn);
        assert!(row.detail.contains("declared, never used: CAMERA"));
        let checks = checks(&target, Profile::Release, &facts);
        assert!(checks.iter().any(|c| c.code == "capabilities.unused"));
        // Not a store target: a missing permission warns.
        assert!(checks.iter().all(|c| c.level == CheckLevel::Warning));
    }
}
