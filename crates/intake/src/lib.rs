//! Intake (plan docs 15, 24): from "here's what I have" to the other games Mosim knows. The
//! study learns references; Design (`mosim_engine::design`) decides our game.
//!
//! - [`sources`]: what the user brought (their words, paths and links, noted as they are) and
//!   what is in `.mosim/reference/`; decoded on demand by 0-token steps into digests and findings.
//! - [`bank`]: the areas and the checklist of what a finished study covers.
//! - [`state`]: the topic state: sources, the study session, coverage.
//! - [`jobs`]: what the study session is told and what is checked when it is done.
//! - [`study`]: one game as Study shows it: its X-ray, screens, systems, feel, characters and
//!   what the user wants from it.
//!
//! - [`app`]: app sources: unpack, engine detect, decoder plugins (`unity`, `cocos`, `web`,
//!   `godot`, `unreal`, `generic`), stamped steps ([`stamp`]).
//! - [`tables`]: `index/tables.db` and the `mosim ref` queries; [`systems`]: routes and digests.
//! - [`media`] and [`teardown`]: contact sheets, keyframes, store shots, the scans of references.
//! - [`datalock`]: "copy exactly" done by tools (mapping → generated data); [`feelref`]: the
//!   measured Feel reference.
//! - [`fetch`]: getting the app from a link (doc 21): resolve to every store, ways as plugins,
//!   their health.
//! - [`tools`]: the tools the free steps run, which ones sources are waiting for, and installing
//!   them when the user asks.

// Game builds name their files as they like; extensions are matched as written (the few that
// matter for case are lowered first, see `app::ext`).
#![allow(clippy::case_sensitive_file_extension_comparisons)]

pub mod app;
pub mod bank;
pub mod datalock;
pub mod feelref;
pub mod fetch;
pub mod jobs;
pub mod media;
pub mod sources;
pub mod stamp;
pub mod state;
pub mod study;
pub mod systems;
pub mod tables;
pub mod teardown;
pub mod text;
pub mod tools;

pub use state::{IntakeState, state};
