//! Mosim Build (plan doc 16): what a game can be built into and how.
//!
//! A **target** (`.mosim/build/targets/<id>.target.json`) is one thing Mosim can build: a
//! platform, the engine builder that makes it, identity, settings and a size budget. Engines and
//! platforms are plugins like `Harness`: one file in `builder/` or `platform/` plus one line in
//! [`builder::all`] or [`platform::all`]. Nothing else knows a tool's flags.
//!
//! A build ([`run::run`]) runs the builder's steps, packages the output with the platform,
//! measures it ([`report`]) and runs the free checks ([`checks`]). Records, logs and artifacts
//! live in `.mosim/local/build/<target>/<build>/`.

pub mod active;
pub mod agents;
pub mod builder;
pub mod capabilities;
pub mod checks;
pub mod ci;
pub mod devices;
pub mod doctor;
pub mod error;
pub mod listing;
pub mod logs;
pub mod platform;
pub mod publish;
pub mod remote;
pub mod report;
pub mod rules;
pub mod run;
pub mod secrets;
pub mod state;
pub mod target;
pub mod toolchain;

pub use capabilities::CodeFacts;
pub use error::{Error, Result};
pub use run::{BuildRecord, BuildStatus};
pub use state::{BuildState, TargetState, state};
pub use target::{PlatformId, Profile, Target};

/// Milliseconds since the Unix epoch.
pub use mosim_engine::util::now_ms;

/// One mebibyte, the "MB" budgets and reports use.
pub const MB: f64 = 1024.0 * 1024.0;

/// `1536000` → `1.5 MB`, `2048` → `2 KB`.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn format_bytes(bytes: u64) -> String {
    let b = bytes as f64;
    if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= 1024.0 {
        format!("{:.0} KB", b / 1024.0)
    } else {
        format!("{bytes} B")
    }
}
