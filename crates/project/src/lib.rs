//! The Mosim project model (plan doc 03).
//!
//! A game folder holds its design docs in `docs/` and one Mosim folder, `.mosim/`: what Mosim knows (direction, roadmap and releases;
//! `local/` is git-ignored) and, in `.mosim/content/`, the content the game ships and loads through
//! `@mosim/runtime` (older projects name another content folder in `project.json`). This crate reads and writes `project.json`, resolves those folders, classifies
//! content files into kinds and ids, validates them against the JSON Schemas, and knows the
//! device presets used by Game view and lint.

pub mod config;
pub mod content;
pub mod devices;
pub mod error;
pub mod fsutil;
pub mod init;
pub mod project;
pub mod schema;
pub mod states;

pub use config::{Design, Engine, ProjectConfig, RunCommand};
pub use content::{
    ContentKind, ContentPaths, ContentRef, classify_content, classify_file, classify_owned,
};
pub use devices::{Device, builtin_devices};
pub use error::{Error, Result};
pub use project::Project;
