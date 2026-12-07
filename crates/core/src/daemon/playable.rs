//! Studio's formats and playable ads (plan `studio-content`, Phases 5 and 6). The engine keeps
//! the playable's document and packs it (`mosim_engine::studio::playable`); the editor shows the
//! packed live view and changes the document.

use std::sync::Arc;

use mosim_engine::studio::formats::{self, StudioFormat};
use mosim_engine::studio::playable::networks::{self, Network};
use mosim_engine::studio::playable::{self, PackOutcome, PlayableDoc, PlayableState};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, RpcResult};
use crate::api::Empty;

/// `playable.create`: a new playable in Studio (the agent makes its copy of the game).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PlayableCreateParams {
    pub project: String,
    #[serde(default)]
    pub name: Option<String>,
}

/// `playable.open`: one playable.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PlayableParams {
    pub project: String,
    pub id: String,
}

/// `playable.save`: its whole document.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PlayableSaveParams {
    pub project: String,
    pub id: String,
    pub doc: PlayableDoc,
}

/// `playable.pack`: the live view and one file per network (or only `networks`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct PlayablePackParams {
    pub project: String,
    pub id: String,
    #[serde(default)]
    pub networks: Option<Vec<String>>,
}

impl Daemon {
    pub(crate) async fn studio_formats(
        self: &Arc<Self>,
        _p: Empty,
    ) -> RpcResult<Vec<StudioFormat>> {
        blocking(|| Ok(formats::all())).await
    }

    pub(crate) async fn playable_networks(self: &Arc<Self>, _p: Empty) -> RpcResult<Vec<Network>> {
        blocking(|| Ok(networks::all())).await
    }

    pub(crate) async fn playable_create(
        self: &Arc<Self>,
        params: PlayableCreateParams,
    ) -> RpcResult<PlayableState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let out =
            blocking(move || Ok(playable::create(&h.project(), params.name.as_deref())?)).await?;
        self.publish_parts(&handle, &["studio", "playables"]).await;
        Ok(out)
    }

    pub(crate) async fn playable_open(
        self: &Arc<Self>,
        params: PlayableParams,
    ) -> RpcResult<PlayableState> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(playable::open(&handle.project(), &params.id)?)).await
    }

    pub(crate) async fn playable_save(
        self: &Arc<Self>,
        params: PlayableSaveParams,
    ) -> RpcResult<PlayableState> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let out =
            blocking(move || Ok(playable::save(&h.project(), &params.id, &params.doc)?)).await?;
        self.publish_parts(&handle, &["studio", "playables"]).await;
        Ok(out)
    }

    pub(crate) async fn playable_delete(
        self: &Arc<Self>,
        params: PlayableParams,
    ) -> RpcResult<crate::api::Ack> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        blocking(move || Ok(playable::delete(&h.project(), &params.id)?)).await?;
        self.publish_parts(&handle, &["studio", "playables"]).await;
        Ok(crate::api::Ack { ok: true })
    }

    pub(crate) async fn playable_pack(
        self: &Arc<Self>,
        params: PlayablePackParams,
    ) -> RpcResult<PackOutcome> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let out = blocking(move || {
            Ok(playable::pack(
                &h.project(),
                &params.id,
                params.networks.as_deref(),
            )?)
        })
        .await?;
        self.publish_parts(&handle, &["playables"]).await;
        Ok(out)
    }
}
