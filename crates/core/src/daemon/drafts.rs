//! Save and Reset for Play's edits (Scene, Game, Scenarios). A drag or a field in Play shows in
//! the game at once and is written as usual, but stays unsaved: the file's state at the last
//! Save is kept (`edits.rs`, `Draft`). Save keeps the edits; Reset puts every unsaved file back.
//! The unsaved list is remembered in `.mosim/local/unsaved-edits.json`, so a restart doesn't
//! quietly keep them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use super::edits::Draft;
use super::handlers::blocking;
use super::{Daemon, ProjectHandle, RpcResult, rpc_error};
use crate::api::{ProjectRef, RpcErrorCode};

const FILE: &str = "unsaved-edits.json";

fn path(local: &Path) -> PathBuf {
    local.join(FILE)
}

/// The unsaved files remembered from before a restart.
#[must_use]
pub fn load(local: &Path) -> BTreeMap<String, Draft> {
    fsutil::read_json(&path(local)).unwrap_or_default()
}

/// Remembers the unsaved files (or forgets the file when there are none).
pub fn persist(handle: &ProjectHandle) {
    let local = handle.project().local_dir();
    let drafts = handle.edits.drafts();
    let result = if drafts.is_empty() {
        match std::fs::remove_file(path(&local)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    } else {
        fsutil::write_json(&path(&local), &drafts).map_err(|e| e.to_string())
    };
    if let Err(err) = result {
        tracing::warn!(%err, "could not remember unsaved edits");
    }
}

/// `edits.reset`: what was put back, and what was left because something else changed it since.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ResetResult {
    pub reset: Vec<String>,
    /// Changed by someone else (an agent, an editor) after the edit: left as it is.
    pub skipped: Vec<String>,
}

/// The project-relative path of a content file (`ui/shop.layout.json` or `/src/a.json`).
fn content_rel(handle: &ProjectHandle, file: &str) -> String {
    file.strip_prefix('/').map_or_else(
        || format!("{}/{file}", handle.project().config.content),
        str::to_owned,
    )
}

impl Daemon {
    pub(crate) async fn edits_save(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<crate::api::Ack> {
        let handle = self.project(&params.project)?;
        self.flush_edits(&handle).await;
        handle.edits.keep_drafts();
        let h = Arc::clone(&handle);
        blocking(move || {
            persist(&h);
            Ok(())
        })
        .await?;
        self.publish_parts(&handle, &["edits"]).await;
        Ok(crate::api::Ack { ok: true })
    }

    pub(crate) async fn edits_reset(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<ResetResult> {
        let handle = self.project(&params.project)?;
        let drafts = handle.edits.take_drafts();
        let group = format!("reset-{}", mosim_engine::util::now_ms());
        let paths = handle.project().content_paths();
        let mut out = ResetResult {
            reset: Vec::new(),
            skipped: Vec::new(),
        };
        let mut reload = serde_json::Map::new();
        for (file, draft) in drafts {
            match draft {
                Draft::Json { before, after } => {
                    if handle.edits.current(&paths, &file).ok().as_ref() != Some(&after) {
                        out.skipped.push(file);
                        continue;
                    }
                    let ops = [json!({ "op": "add", "path": "", "value": before })];
                    if let Err(err) =
                        handle
                            .edits
                            .patch(&paths, &file, &ops, Some(&group), "Reset unsaved edits")
                    {
                        tracing::warn!(%err, file, "could not reset");
                        out.skipped.push(file);
                        continue;
                    }
                    let rel = content_rel(&handle, &file);
                    let text = fsutil::format_json(&before);
                    let root = handle.root();
                    let _ = super::hand::observe(&root, &rel, Some(&text), None);
                    reload.insert(file.clone(), before);
                    out.reset.push(file);
                }
                Draft::Text { before, after } => {
                    let h = Arc::clone(&handle);
                    let f = file.clone();
                    let g = group.clone();
                    let done = blocking(move || Ok(reset_code(&h, &f, before, &after, &g))).await?;
                    if done {
                        out.reset.push(file);
                    } else {
                        out.skipped.push(file);
                    }
                }
            }
        }
        if !reload.is_empty() {
            handle.links.send(
                None,
                &json!({ "type": "reload", "files": Value::Object(reload) }),
            );
        }
        self.flush_edits(&handle).await;
        let h = Arc::clone(&handle);
        blocking(move || {
            persist(&h);
            Ok(())
        })
        .await?;
        self.publish_parts(&handle, &["edits", "hand"]).await;
        if out.reset.is_empty() && !out.skipped.is_empty() {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "Those files were changed by something else since, so they were left as they are",
            ));
        }
        Ok(out)
    }
}

/// Puts a code file back as it was at the last Save, when it still holds what Mosim last wrote.
/// The page reloads for it (the running game shows the edited values).
fn reset_code(
    handle: &ProjectHandle,
    file: &str,
    before: String,
    after: &str,
    group: &str,
) -> bool {
    let root = handle.root();
    let Ok(abs) = fsutil::join_inside(&root, file) else {
        return false;
    };
    let Ok(now) = std::fs::read_to_string(&abs) else {
        return false;
    };
    if now != after {
        return false;
    }
    if let Err(err) = fsutil::write_atomic(&abs, before.as_bytes()) {
        tracing::warn!(%err, file, "could not reset");
        return false;
    }
    let _ = super::hand::observe(&root, file, Some(&before), None);
    handle
        .edits
        .record_code(file, now, before, "Reset unsaved edits", Some(group), None);
    true
}

#[cfg(test)]
mod tests {
    use super::super::edits::Edits;
    use serde_json::json;

    #[test]
    fn drafts_keep_the_saved_state_and_forget_a_return_to_it() {
        let e = Edits::default();
        e.draft_json("a.json", json!({ "x": 1 }), json!({ "x": 2 }));
        e.draft_json("a.json", json!({ "x": 2 }), json!({ "x": 3 }));
        assert_eq!(e.state().unsaved, vec!["a.json"]);
        let d = e.drafts();
        assert_eq!(
            d["a.json"],
            super::Draft::Json {
                before: json!({ "x": 1 }),
                after: json!({ "x": 3 })
            }
        );
        // Moved back to how it was: nothing unsaved.
        e.draft_json("a.json", json!({ "x": 3 }), json!({ "x": 1 }));
        assert_eq!(e.state().unsaved, Vec::<String>::new());

        e.draft_code("src/a.ts", "a".into(), "b".into());
        e.keep_drafts();
        assert_eq!(e.state().unsaved, Vec::<String>::new());
    }
}
