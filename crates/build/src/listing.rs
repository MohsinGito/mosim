//! Store listings (doc 16, Store listing job): `.mosim/build/store/<target>/<locale>.json`, one
//! file per language with the store's text fields. Each store's limits are checked with 0
//! tokens, so the listing agent is nudged until its text fits.

use std::path::PathBuf;

use mosim_project::Project;
use serde_json::Value;

use crate::checks::{BuildCheck, CheckLevel};
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::target::{Target, build_dir};

/// A text field and its limit in characters (`None`: no limit).
pub struct Field {
    pub key: &'static str,
    pub label: &'static str,
    pub max: Option<usize>,
    pub required: bool,
}

const fn field(key: &'static str, label: &'static str, max: usize, required: bool) -> Field {
    Field {
        key,
        label,
        max: if max == 0 { None } else { Some(max) },
        required,
    }
}

const PLAY: [Field; 4] = [
    field("title", "App name", 30, true),
    field("short", "Short description", 80, true),
    field("full", "Full description", 4000, true),
    field("whatsNew", "Release notes", 500, false),
];

const APP_STORE: [Field; 6] = [
    field("title", "Name", 30, true),
    field("subtitle", "Subtitle", 30, false),
    field("promo", "Promotional text", 170, false),
    field("keywords", "Keywords", 100, true),
    field("full", "Description", 4000, true),
    field("whatsNew", "What's New", 4000, false),
];

const STEAM: [Field; 3] = [
    field("title", "Name", 0, true),
    field("short", "Short description", 300, true),
    field("full", "About this game", 0, true),
];

const OTHER: [Field; 3] = [
    field("title", "Title", 0, true),
    field("short", "Tagline", 0, false),
    field("full", "Description", 0, false),
];

/// The store's fields, in the order its console shows them.
#[must_use]
pub fn fields(store: &str) -> &'static [Field] {
    match store {
        "google-play" => &PLAY,
        "app-store" => &APP_STORE,
        "steam" => &STEAM,
        _ => &OTHER,
    }
}

/// `.mosim/build/store/<target>/`.
#[must_use]
pub fn dir(project: &Project, target: &str) -> PathBuf {
    build_dir(project).join("store").join(target)
}

/// `en-US`, `de`, `pt-BR`, `zh-Hans`.
#[must_use]
pub fn is_locale(s: &str) -> bool {
    let mut parts = s.split('-');
    let lang = parts.next().unwrap_or("");
    let region = parts.next();
    parts.next().is_none()
        && (2..=3).contains(&lang.len())
        && lang.bytes().all(|b| b.is_ascii_lowercase())
        && region.is_none_or(|r| {
            (2..=4).contains(&r.len()) && r.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

/// Every listing file: `(locale, file, value or the parse error)`, by locale.
#[must_use]
pub fn list(project: &Project, target: &str) -> Vec<(String, String, Result<Value, String>)> {
    let Ok(entries) = std::fs::read_dir(dir(project, target)) else {
        return Vec::new();
    };
    let mut out: Vec<_> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let locale = name.strip_suffix(".json")?.to_owned();
            let rel = project.relative(&e.path()).unwrap_or(name);
            let value =
                mosim_project::fsutil::read_json::<Value>(&e.path()).map_err(|err| err.to_string());
            Some((locale, rel, value))
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// Each listing against its store's fields and limits.
#[must_use]
pub fn check(project: &Project, target: &Target) -> Vec<BuildCheck> {
    let store = target.store.as_deref().unwrap_or("");
    let mut out = Vec::new();
    for (locale, rel, value) in list(project, &target.id) {
        if !is_locale(&locale) {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "listing.locale",
                    format!("{rel}: {locale:?} isn't a locale like en-US"),
                )
                .at(rel.clone()),
            );
        }
        let value = match value {
            Ok(v) => v,
            Err(err) => {
                out.push(
                    BuildCheck::new(CheckLevel::Error, "listing.json", format!("{rel}: {err}"))
                        .at(rel),
                );
                continue;
            }
        };
        for f in fields(store) {
            let text = value.get(f.key).and_then(Value::as_str).map(str::trim);
            match (text, f.max) {
                (None | Some(""), _) if f.required => out.push(
                    BuildCheck::new(
                        CheckLevel::Error,
                        "listing.missing",
                        format!("{rel}: {} ({}) is empty", f.label, f.key),
                    )
                    .at(rel.clone()),
                ),
                (Some(t), Some(max)) if t.chars().count() > max => out.push(
                    BuildCheck::new(
                        CheckLevel::Error,
                        "listing.too-long",
                        format!(
                            "{rel}: {} ({}) is {} characters; the limit is {max}",
                            f.label,
                            f.key,
                            t.chars().count()
                        ),
                    )
                    .at(rel.clone()),
                ),
                _ => {}
            }
        }
    }
    out
}

/// The Store listing row: `None` for targets with no store.
#[must_use]
pub fn row(project: &Project, target: &Target) -> Option<ReadyRow> {
    target.store.as_ref()?;
    let listings = list(project, &target.id);
    if listings.is_empty() {
        return Some(
            ReadyRow::new(
                "listing",
                "Store listing",
                ReadyStatus::Todo,
                "No store text yet: needed before Publish",
            )
            .fix("Write with agent", FixAction::Agent, "listing"),
        );
    }
    let problems = check(project, target);
    let locales: Vec<&str> = listings.iter().map(|(l, _, _)| l.as_str()).collect();
    Some(match problems.first() {
        None => ReadyRow::new(
            "listing",
            "Store listing",
            ReadyStatus::Ok,
            locales.join(", "),
        ),
        Some(first) => ReadyRow::new(
            "listing",
            "Store listing",
            ReadyStatus::Warn,
            if problems.len() > 1 {
                format!("{} (+{} more)", first.message, problems.len() - 1)
            } else {
                first.message.clone()
            },
        )
        .fix("Fix with agent", FixAction::Agent, "listing"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_limits_per_store() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let target: Target = serde_json::from_value(serde_json::json!({
            "id": "android-play", "platform": "android", "builder": "web", "store": "google-play",
            "identity": { "name": "G", "version": "1.0.0" }
        }))
        .unwrap();
        assert_eq!(row(&project, &target).unwrap().status, ReadyStatus::Todo);
        mosim_project::fsutil::write_json(
            &super::dir(&project, "android-play").join("en-US.json"),
            &serde_json::json!({
                "title": "Wren Hollow",
                "short": "x".repeat(81),
                "full": "A cosy candle game."
            }),
        )
        .unwrap();
        let found = check(&project, &target);
        assert_eq!(found.len(), 1);
        assert!(found[0].message.contains("81 characters; the limit is 80"));
        assert_eq!(row(&project, &target).unwrap().status, ReadyStatus::Warn);
    }
}
