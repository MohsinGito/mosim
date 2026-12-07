//! Run handlers (doc 09): adapter calls, actions (preview → confirm → apply), `ops check` and
//! game-defined sections.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mosim_engine::run::{self, ActionLog, ActionPreview, CallResult};
use serde_json::Value;

use super::handlers::blocking;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{OpsApplyParams, OpsCallParams, ProjectRef, RpcErrorCode, SectionNewParams};

/// How long a preview can be applied after it was shown.
const PREVIEW_TTL: Duration = Duration::from_secs(15 * 60);

/// Previews waiting for the user to confirm, by id.
#[derive(Default)]
pub struct Previews(Mutex<HashMap<String, (Instant, ActionPreview)>>);

impl Previews {
    fn put(&self, preview: ActionPreview) {
        let mut map = self.0.lock().expect("previews lock poisoned");
        map.retain(|_, (at, _)| at.elapsed() < PREVIEW_TTL);
        map.insert(preview.id.clone(), (Instant::now(), preview));
    }

    /// Takes a preview out, so it applies once.
    fn take(&self, id: &str) -> Option<ActionPreview> {
        let mut map = self.0.lock().expect("previews lock poisoned");
        map.remove(id)
            .filter(|(at, _)| at.elapsed() < PREVIEW_TTL)
            .map(|(_, p)| p)
    }
}

fn args_of(args: Option<Value>) -> Value {
    args.unwrap_or_else(|| Value::Object(serde_json::Map::new()))
}

impl Daemon {
    pub(crate) async fn ops_call(self: &Arc<Self>, params: OpsCallParams) -> RpcResult<CallResult> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let registry = handle
                .registry
                .read()
                .expect("registry lock poisoned")
                .clone();
            Ok(run::call(
                &handle.project(),
                &registry,
                &params.section,
                &params.func,
                &args_of(params.args),
                params.max_age.unwrap_or(run::DEFAULT_REFRESH),
            )?)
        })
        .await
    }

    pub(crate) async fn ops_preview(
        self: &Arc<Self>,
        params: OpsCallParams,
    ) -> RpcResult<ActionPreview> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let preview = blocking(move || {
            let registry = h.registry.read().expect("registry lock poisoned").clone();
            Ok(run::preview(
                &h.project(),
                &registry,
                &params.section,
                &params.func,
                &args_of(params.args),
            )?)
        })
        .await?;
        handle.previews.put(preview.clone());
        Ok(preview)
    }

    /// Applies a previewed action. There is no CLI for this: only the user, in the UI, applies.
    pub(crate) async fn ops_apply(
        self: &Arc<Self>,
        params: OpsApplyParams,
    ) -> RpcResult<ActionLog> {
        let handle = self.project(&params.project)?;
        let preview = handle.previews.take(&params.preview).ok_or_else(|| {
            rpc_error(
                RpcErrorCode::Invalid,
                "that preview expired or was already applied; preview it again",
            )
        })?;
        let h = Arc::clone(&handle);
        let log = blocking(move || {
            let registry = h.registry.read().expect("registry lock poisoned").clone();
            Ok(run::apply(&h.project(), &registry, &preview))
        })
        .await?;
        self.publish_parts(&handle, &["run"]).await;
        Ok(log)
    }

    pub(crate) async fn ops_actions(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<Vec<ActionLog>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(run::recent_actions(&handle.project(), 50))).await
    }

    pub(crate) async fn section_new(
        self: &Arc<Self>,
        params: SectionNewParams,
    ) -> RpcResult<Vec<String>> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let written = blocking(move || {
            let project = h.project();
            let written = run::new_section(&project, &params.id, params.name.as_deref())?;
            let registry = mosim_engine::sections::Registry::load(&project);
            mosim_engine::install::install(
                &project,
                &registry,
                mosim_engine::install::InstallOptions::default(),
            )?;
            *h.registry.write().expect("registry lock poisoned") = registry;
            Ok(written)
        })
        .await?;
        self.publish_parts(&handle, &["sections", "run"]).await;
        Ok(written)
    }
}
