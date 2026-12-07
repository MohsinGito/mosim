//! Engine builders (doc 16, Engines and platforms): how an engine turns the game into a build
//! for a platform. A new engine is one file in `builder/` plus one line in [`all`].
//!
//! Web engines (Phaser, Three.js) make a web build that the platform wraps (Capacitor, Electron);
//! from there the platform plugin is shared: signing, devices, logs, checks and Publish are the
//! same whoever made the game.

mod web;

use std::path::PathBuf;
use std::sync::Arc;

use mosim_project::Project;

use crate::Result;
use crate::doctor::ReadyRow;
use crate::target::{PlatformId, Profile, Target};

/// Work a step does in Mosim itself instead of a command (writing a wrapper's files); it gets a
/// line writer for the log.
pub type StepFn = Arc<dyn Fn(&mut dyn FnMut(&str)) -> Result<()> + Send + Sync>;

/// One command a build runs, through the platform shell (or a [`StepFn`]).
#[derive(Clone)]
pub struct Step {
    /// Shown while it runs: "Install dependencies", "Build".
    pub label: String,
    /// The command, or what `func` does in words (the log shows it).
    pub cmd: String,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub func: Option<StepFn>,
}

impl Step {
    #[must_use]
    pub fn shell(label: &str, cmd: impl Into<String>, cwd: impl Into<PathBuf>) -> Self {
        Self {
            label: label.to_owned(),
            cmd: cmd.into(),
            cwd: cwd.into(),
            env: Vec::new(),
            func: None,
        }
    }

    /// A step done in Mosim; `what` is the line the log shows for it.
    #[must_use]
    pub fn func(
        label: &str,
        what: impl Into<String>,
        f: impl Fn(&mut dyn FnMut(&str)) -> Result<()> + Send + Sync + 'static,
    ) -> Self {
        Self {
            label: label.to_owned(),
            cmd: what.into(),
            cwd: PathBuf::new(),
            env: Vec::new(),
            func: Some(Arc::new(f)),
        }
    }

    #[must_use]
    pub fn env(mut self, key: &str, value: impl Into<String>) -> Self {
        self.env.push((key.to_owned(), value.into()));
        self
    }
}

impl std::fmt::Debug for Step {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Step")
            .field("label", &self.label)
            .field("cmd", &self.cmd)
            .field("cwd", &self.cwd)
            .finish_non_exhaustive()
    }
}

pub trait Builder: Send + Sync {
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    /// Platforms this engine can build for.
    fn platforms(&self) -> &'static [PlatformId];
    /// Whether this project is made with this engine.
    fn detect(&self, project: &Project) -> bool;
    /// The builder's Ready rows: its toolchain and build command.
    fn doctor(&self, project: &Project, target: &Target) -> Vec<ReadyRow>;
    /// The commands that make the build, in order.
    fn steps(&self, project: &Project, target: &Target, profile: Profile) -> Result<Vec<Step>>;
    /// Where the build lands once the steps succeed: the web build's folder.
    fn output(&self, project: &Project, target: &Target, profile: Profile) -> PathBuf;
}

/// Every builder, in detection order.
#[must_use]
pub fn all() -> Vec<&'static dyn Builder> {
    vec![&web::WebBuilder]
}

#[must_use]
pub fn get(id: &str) -> Option<&'static dyn Builder> {
    all().into_iter().find(|b| b.id() == id)
}

/// The builder a project's targets default to.
#[must_use]
pub fn for_project(project: &Project) -> Option<&'static dyn Builder> {
    all().into_iter().find(|b| b.detect(project))
}
