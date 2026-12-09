//! The Mosim engine (plan doc 02): the layer between the user, the agents and the game that
//! makes every session start informed, end checked, and leave the project in sync.
//!
//! - [`direction`]: taste cards, goldens and learned-line proposals; [`recipes`]: each
//!   direction's recipes and what was made from them.
//! - [`skills`]: every skill agents get, one per direction among them.
//! - [`sections`]: the standard shape of every area, with its agent skill and jobs.
//! - [`prompts`]: every word Mosim adds to an agent's context, one file per situation ([`brief`]
//!   compiles the base a session starts with).
//! - [`checks`]: free checks (gate, schema, refs, UI lint) and the nudge they produce.
//! - [`kit`]: direct token edits and what a change affects.
//! - [`sessions`]: agent session records, harnesses (Claude Code, Codex, OMP), transcript, cost.
//! - [`design`]: the design board (doc 24): storyboard, comments, approvals, the v0.1 mark.
//! - [`skins`]: reskins (doc 28): what's in the game's skin, new skins, the skin check.
//! - [`install`]: skills, the `CLAUDE.md` block and permission rules in the game.
//!
//! The index itself lives in `mosim-index`.

pub mod actions;
pub mod anim;
pub mod anim_bones;
pub mod anim_build;
pub mod anim_text;
pub mod anim_tool;
pub mod art;
pub mod blueprint;
pub mod board;
pub mod characters;
pub mod checks;
pub mod configs;
pub mod content_files;
pub mod demo_cards;
pub mod demos;
pub mod design;
pub mod direction;
pub mod docs;
pub mod error;
pub mod game_rig;
pub mod git_ignore;
pub mod install;
pub mod kit;
pub mod loader;
pub mod mention;
pub mod picture;
pub mod previews;
pub mod prompts;
pub mod recipes;
pub mod releases;
pub mod retention;
pub mod rig;
pub mod run;
pub mod runtime_pkg;
pub mod scenarios;
pub mod scene;
pub mod sections;
pub mod sessions;
pub mod settings;
pub mod sheets;
pub mod show;
pub mod skills;
pub mod skins;
pub mod stage;
pub mod studio;
pub mod thumbs;
pub mod util;
pub mod video;

pub use error::{Error, Result};
pub use prompts::brief;
