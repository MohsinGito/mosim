//! Mosim core: the local daemon the desktop app, the browser UI and the CLI talk to.
//!
//! It serves `GET /health`, the `/ws` WebSocket (`MessagePack` RPC and topic subscriptions,
//! see [`api::ClientFrame`]), project files at `/f/<project>/<path>`, and optionally the built
//! web UI. Projects, their indexes and watchers live in [`daemon::Daemon`].

pub mod api;
pub mod config;
pub mod daemon;
pub mod error;
pub mod generate;
pub mod keys;
pub mod rpc;
pub mod server;
mod ws;

pub use config::Config;
pub use error::{Error, Result};

/// Version of the core crate, which is also the Mosim app version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
