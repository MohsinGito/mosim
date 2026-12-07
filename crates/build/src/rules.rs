//! Store rules and the catalog (doc 16, Free checks): what a store refuses, checked from the
//! target file, the catalog and the build's files with 0 tokens. Each platform states its own
//! store's rules (`Platform::store_rules`); this module adds what every platform shares and
//! turns them into the Setup rows.

use std::path::Path;

use mosim_project::Project;
use serde_json::Value;

use crate::capabilities::CodeFacts;
use crate::checks::{BuildCheck, CheckLevel};
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::target::{Profile, Target};

/// The store's rules for a target (none without a store).
#[must_use]
pub fn store_rules(project: &Project, target: &Target, facts: &CodeFacts) -> Vec<BuildCheck> {
    if target.store.is_none() {
        return Vec::new();
    }
    crate::platform::get(target.platform)
        .map(|p| p.store_rules(project, target, facts))
        .unwrap_or_default()
}

/// The Store rules row: `None` when the target ships to no store.
#[must_use]
pub fn store_row(project: &Project, target: &Target, facts: &CodeFacts) -> Option<ReadyRow> {
    let store = target.store.as_deref()?;
    let found = store_rules(project, target, facts);
    let label = store_label(store);
    Some(match found.iter().max_by_key(|c| c.level) {
        None => ReadyRow::new(
            "store-rules",
            "Store rules",
            ReadyStatus::Ok,
            format!("Meets {label}'s rules Mosim checks"),
        ),
        Some(worst) => {
            let status = if worst.level == CheckLevel::Error {
                ReadyStatus::Error
            } else {
                ReadyStatus::Warn
            };
            let more = found.len() - 1;
            let detail = if more > 0 {
                format!("{} (+{more} more)", worst.message)
            } else {
                worst.message.clone()
            };
            let row = ReadyRow::new("store-rules", "Store rules", status, detail);
            match &worst.path {
                Some(field) if field.starts_with("settings.") || field.starts_with("identity.") => {
                    row.fix("Edit", FixAction::Settings, field.clone())
                }
                _ => row.fix("Fix with agent", FixAction::Agent, "setup"),
            }
        }
    })
}

/// `Google Play` for `google-play`.
#[must_use]
pub fn store_label(store: &str) -> String {
    match store {
        "google-play" => "Google Play".into(),
        "app-store" => "the App Store".into(),
        "steam" => "Steam".into(),
        "itch" => "itch.io".into(),
        other => other.to_owned(),
    }
}

/// Stores that sell in-app products, with the keys a catalog product's `store` map may use.
fn catalog_keys(store: &str) -> Option<&'static [&'static str]> {
    match store {
        "google-play" => Some(&["google-play", "googlePlay", "play", "android"]),
        "app-store" => Some(&["app-store", "appStore", "apple", "ios"]),
        _ => None,
    }
}

/// Products in `.mosim/content/catalog/monetization.json` with no id for this target's store.
#[must_use]
pub fn catalog(project: &Project, target: &Target, profile: Profile) -> Vec<BuildCheck> {
    let Some(store) = target.store.as_deref() else {
        return Vec::new();
    };
    let Some(keys) = catalog_keys(store) else {
        return Vec::new();
    };
    let path = project.content_dir().join("catalog/monetization.json");
    let Ok(catalog) = mosim_project::fsutil::read_json::<Value>(&path) else {
        return Vec::new();
    };
    let rel = project
        .relative(&path)
        .unwrap_or_else(|| "catalog/monetization.json".into());
    let products = catalog
        .get("products")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let missing: Vec<&str> = products
        .iter()
        .filter(|p| {
            let ids = p.get("store").and_then(Value::as_object);
            !keys.iter().any(|k| {
                ids.and_then(|m| m.get(*k))
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            })
        })
        .filter_map(|p| p.get("id").and_then(Value::as_str))
        .collect();
    if missing.is_empty() {
        return Vec::new();
    }
    let strict = profile.optimized();
    let shown: Vec<&str> = missing.iter().take(5).copied().collect();
    let more = missing.len().saturating_sub(shown.len());
    vec![
        BuildCheck::new(
            if strict {
                CheckLevel::Error
            } else {
                CheckLevel::Warning
            },
            "catalog.store-id",
            format!(
                "{} product{} with no {} id (store.{}): {}{}",
                missing.len(),
                if missing.len() == 1 { "" } else { "s" },
                store_label(store),
                keys[0],
                shown.join(", "),
                if more > 0 {
                    format!(" and {more} more")
                } else {
                    String::new()
                }
            ),
        )
        .at(rel),
    ]
}

/// The Catalog row: `None` when the store sells nothing or the catalog has no products.
#[must_use]
pub fn catalog_row(project: &Project, target: &Target) -> Option<ReadyRow> {
    catalog_keys(target.store.as_deref()?)?;
    let products = mosim_project::fsutil::read_json::<Value>(
        &project.content_dir().join("catalog/monetization.json"),
    )
    .ok()?
    .get("products")
    .and_then(Value::as_array)
    .map_or(0, Vec::len);
    if products == 0 {
        return None;
    }
    Some(match catalog(project, target, Profile::Dev).first() {
        None => ReadyRow::new(
            "catalog",
            "Catalog",
            ReadyStatus::Ok,
            format!("Every product ({products}) has a store id"),
        ),
        Some(check) => ReadyRow::new("catalog", "Catalog", ReadyStatus::Warn, &check.message).fix(
            "Open catalog",
            FixAction::Open,
            "#/monetization",
        ),
    })
}

/// Assets the built game loads over plain `http://` (browsers block them on https pages, and
/// stores' webviews refuse them). Reads the builder's output: text files only.
#[must_use]
pub fn insecure_urls(built: &Path) -> Vec<BuildCheck> {
    let re = regex::Regex::new(
        r#"http://[^\s"'`<>()\\]+?\.(?:png|jpe?g|webp|avif|gif|svg|mp3|ogg|opus|wav|m4a|json|js|mjs|css|woff2?|ttf|otf|glb|gltf|ktx2|atlas|fnt)\b"#,
    )
    .expect("valid regex");
    let mut found: Vec<(String, String)> = Vec::new();
    let mut stack = vec![built.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let text_file = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| matches!(e, "html" | "js" | "mjs" | "css" | "json"));
            if !text_file || entry.metadata().map_or(0, |m| m.len()) > 8 * 1024 * 1024 {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            for m in re.find_iter(&text) {
                let url = m.as_str();
                let local = ["http://localhost", "http://127.0.0.1", "http://0.0.0.0"]
                    .iter()
                    .any(|l| url.starts_with(l));
                if !local && found.iter().all(|(u, _)| u != url) {
                    let file = path
                        .strip_prefix(built)
                        .unwrap_or(&path)
                        .to_string_lossy()
                        .replace('\\', "/");
                    found.push((url.to_owned(), file));
                }
            }
        }
    }
    found.sort();
    found
        .iter()
        .take(5)
        .map(|(url, file)| {
            BuildCheck::new(
                CheckLevel::Warning,
                "web.http-asset",
                format!(
                    "{file} loads {url} over http: use https (browsers block it on https pages)"
                ),
            )
            .at(file.clone())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_http_assets() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("assets")).unwrap();
        std::fs::write(
            dir.path().join("index.html"),
            r#"<img src="http://cdn.example.com/logo.png"><a href="http://example.com">x</a>
               <svg xmlns="http://www.w3.org/2000/svg"></svg>"#,
        )
        .unwrap();
        std::fs::write(
            dir.path().join("assets/game.js"),
            r#"load("http://localhost:5173/a.png"); load("https://ok.example/b.png");"#,
        )
        .unwrap();
        let found = insecure_urls(dir.path());
        assert_eq!(found.len(), 1);
        assert!(found[0].message.contains("http://cdn.example.com/logo.png"));
        assert_eq!(found[0].path.as_deref(), Some("index.html"));
    }
}
