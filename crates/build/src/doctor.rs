//! The Ready card (doc 16, Setup): one row per thing a target needs, each with its fix. Rows
//! come from the builder, the platform and the common checks, so `mosim build doctor` and the
//! Build tab show the same list.

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::capabilities::CodeFacts;
use crate::target::Target;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ReadyStatus {
    Ok,
    /// Not needed to build, but worth doing (a size budget).
    Todo,
    Warn,
    /// Blocks a build.
    Error,
}

/// What a row's fix button does in the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum FixAction {
    /// Opens Settings at `arg` (a dotted field path).
    Settings,
    /// Opens a web page (`arg`).
    Open,
    /// Runs a command in a terminal (`arg`).
    Run,
    /// Installs a tool (`arg` is its id; the Toolchains list shows its licence first).
    Install,
    /// Starts a Build agent job on the target (`arg`: `setup`, `listing`, `optimize`).
    Agent,
    /// Applies a 0-token fix to the target file (`arg`: `capabilities`, `engine`), via
    /// `build.apply`.
    Apply,
    /// Adds a computer to build on (`arg`: the platform this one can't build, `ios`).
    Host,
    /// Connects a store or host account on the Publish page (`arg`: its kind, `google-play`).
    Account,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReadyFix {
    pub label: String,
    pub action: FixAction,
    pub arg: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReadyRow {
    /// Stable id: `toolchain`, `build-command`, `identity`…
    pub id: String,
    pub label: String,
    pub status: ReadyStatus,
    /// One line: what was found, or what's wrong.
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fix: Option<ReadyFix>,
}

impl ReadyRow {
    pub fn new(id: &str, label: &str, status: ReadyStatus, detail: impl Into<String>) -> Self {
        Self {
            id: id.to_owned(),
            label: label.to_owned(),
            status,
            detail: detail.into(),
            fix: None,
        }
    }

    #[must_use]
    pub fn fix(mut self, label: &str, action: FixAction, arg: impl Into<String>) -> Self {
        self.fix = Some(ReadyFix {
            label: label.to_owned(),
            action,
            arg: arg.into(),
        });
        self
    }
}

/// Every row for a target, in the order the Ready card shows them. `facts` is what the index
/// knows about the code (the device features it uses).
#[must_use]
pub fn doctor(project: &Project, target: &Target, facts: &CodeFacts) -> Vec<ReadyRow> {
    let mut rows = Vec::new();
    match crate::builder::get(&target.builder) {
        Some(builder) => rows.extend(builder.doctor(project, target)),
        None => rows.push(ReadyRow::new(
            "builder",
            "Engine",
            ReadyStatus::Error,
            format!("Mosim has no {:?} builder", target.builder),
        )),
    }
    rows.push(identity_row(target));
    match crate::platform::get(target.platform) {
        Some(platform) => rows.extend(platform.doctor(project, target)),
        None => rows.push(ReadyRow::new(
            "platform",
            "Platform",
            ReadyStatus::Error,
            format!(
                "{} builds aren't available yet",
                crate::platform::info(target.platform).label
            ),
        )),
    }
    rows.extend(crate::remote::row(target));
    rows.extend(crate::capabilities::row(target, facts));
    rows.extend(crate::rules::store_row(project, target, facts));
    rows.extend(crate::rules::catalog_row(project, target));
    rows.extend(crate::listing::row(project, target));
    rows.push(budget_row(target));
    rows.push(crate::publish::row(project, target));
    let secrets = crate::checks::secrets(project);
    rows.push(match secrets.first() {
        None => ReadyRow::new(
            "secrets",
            "Secrets",
            ReadyStatus::Ok,
            "No keys or passwords in committed files",
        ),
        Some(first) => ReadyRow::new(
            "secrets",
            "Secrets",
            ReadyStatus::Error,
            format!("{} ({} found)", first.message, secrets.len()),
        ),
    });
    rows
}

/// Whether nothing blocks a build.
#[must_use]
pub fn ready(rows: &[ReadyRow]) -> bool {
    rows.iter().all(|r| r.status != ReadyStatus::Error)
}

fn identity_row(target: &Target) -> ReadyRow {
    let problems = crate::checks::identity(target);
    let id = &target.identity;
    match problems.first() {
        None => ReadyRow::new(
            "identity",
            "Identity",
            ReadyStatus::Ok,
            format!("{} · {} ({})", id.name, id.version, id.build),
        ),
        Some(first) => ReadyRow::new(
            "identity",
            "Identity",
            ReadyStatus::Error,
            first.message.clone(),
        )
        .fix(
            "Edit",
            FixAction::Settings,
            first.path.clone().unwrap_or_default(),
        ),
    }
}

fn budget_row(target: &Target) -> ReadyRow {
    let b = target.budget;
    let mut parts = Vec::new();
    if let Some(mb) = b.download_mb {
        parts.push(format!("download ≤ {mb} MB"));
    }
    if let Some(mb) = b.install_mb {
        parts.push(format!("install ≤ {mb} MB"));
    }
    if parts.is_empty() {
        ReadyRow::new(
            "budget",
            "Size budget",
            ReadyStatus::Todo,
            "No budget: set one so a build fails when the game gets too big",
        )
        .fix("Set budget", FixAction::Settings, "budget.downloadMB")
    } else {
        ReadyRow::new("budget", "Size budget", ReadyStatus::Ok, parts.join(", "))
    }
}
