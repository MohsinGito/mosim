//! Spend and how well sessions do (doc 10 cost control, doc 14 "how to measure"): per day,
//! per section, per agent, per week, per job. A model's cost
//! is only what its CLI reports; sessions on a CLI that reports none count as not measured.

use std::collections::BTreeMap;

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{SessionRecord, list};
use crate::settings::Settings;
use crate::util::{civil_from_days, now_ms};

/// One group's figures.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CostRow {
    pub key: String,
    pub cost: f64,
    pub sessions: u32,
    /// Sessions whose CLI reported no cost (Codex): their model spend is not measured.
    pub unmeasured: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CostReport {
    pub today: f64,
    pub week: f64,
    pub total: f64,
    pub per_day_budget: Option<f64>,
    pub per_task_budget: Option<f64>,
    /// Last 14 days, oldest first (`YYYY-MM-DD`).
    pub by_day: Vec<CostRow>,
    /// ISO-ish weeks (`YYYY-MM-DD` of the Monday), oldest first.
    pub by_week: Vec<CostRow>,
    pub by_section: Vec<CostRow>,
    /// Keyed by harness id (`claude-code`, `codex`, `omp`, `pi`, `opencode`).
    pub by_agent: Vec<CostRow>,
    /// `section.job`.
    pub by_job: Vec<CostRow>,
    /// Tasks by spend.
    pub by_task: Vec<CostRow>,
    pub sessions: u32,
    pub running: u32,
}

const DAY_MS: i64 = 86_400_000;

/// `YYYY-MM-DD` (UTC) of a unix-ms time.
#[must_use]
pub fn day_of(ms: f64) -> String {
    #[allow(clippy::cast_possible_truncation)]
    let days = (ms as i64).div_euclid(DAY_MS);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

fn week_of(ms: f64) -> String {
    #[allow(clippy::cast_possible_truncation)]
    let days = (ms as i64).div_euclid(86_400_000);
    // 1970-01-01 was a Thursday; Monday-based weeks.
    let monday = days - (days + 3).rem_euclid(7);
    let (y, m, d) = civil_from_days(monday);
    format!("{y:04}-{m:02}-{d:02}")
}

type Acc = BTreeMap<String, CostRow>;

fn add(rows: &mut Acc, key: &str, r: &SessionRecord) {
    let row = rows.entry(key.to_owned()).or_insert_with(|| CostRow {
        key: key.to_owned(),
        ..CostRow::default()
    });
    row.cost += r.cost;
    row.sessions += 1;
    if !r.cost_known {
        row.unmeasured += 1;
    }
}

fn finish(rows: Acc) -> Vec<CostRow> {
    rows.into_values().collect()
}

/// Spend on day `day` (`YYYY-MM-DD`).
#[must_use]
pub fn spent_on(records: &[SessionRecord], day: &str) -> f64 {
    records
        .iter()
        .filter(|r| day_of(r.started) == day)
        .map(|r| r.cost)
        .sum()
}

/// Spend today.
#[must_use]
pub fn today(project: &Project) -> f64 {
    #[allow(clippy::cast_precision_loss)]
    let now = now_ms() as f64;
    spent_on(&list(project), &day_of(now))
}

/// Every session that spent on one task: its own (`task`), the ones other tabs ran for it
/// (`for_task`), and the sessions those started (`spawned_by`: the art agent drawing for an art item).
#[must_use]
pub fn task_records(records: &[SessionRecord], task: &str) -> Vec<SessionRecord> {
    let mine =
        |r: &SessionRecord| r.task.as_deref() == Some(task) || r.for_task.as_deref() == Some(task);
    let ids: Vec<&str> = records
        .iter()
        .filter(|r| mine(r))
        .map(|r| r.id.as_str())
        .collect();
    records
        .iter()
        .filter(|r| mine(r) || r.spawned_by.as_deref().is_some_and(|s| ids.contains(&s)))
        .cloned()
        .collect()
}

/// Spend on one task, all its sessions (see [`task_records`]).
#[must_use]
pub fn task_spend(project: &Project, task: &str) -> f64 {
    task_records(&list(project), task)
        .iter()
        .map(|r| r.cost)
        .sum()
}

/// The full report.
#[must_use]
pub fn report(project: &Project, settings: &Settings) -> CostReport {
    let records = list(project);
    #[allow(clippy::cast_precision_loss)]
    let now = now_ms() as f64;
    let today = day_of(now);
    let week_start = now - 7.0 * 86_400_000.0;

    let mut by_day = Acc::new();
    for i in (0..14).rev() {
        let key = day_of(now - f64::from(i) * 86_400_000.0);
        by_day.insert(
            key.clone(),
            CostRow {
                key,
                ..CostRow::default()
            },
        );
    }
    let (mut by_week, mut by_section, mut by_agent, mut by_job, mut by_task) =
        (Acc::new(), Acc::new(), Acc::new(), Acc::new(), Acc::new());
    let mut report = CostReport {
        per_day_budget: settings.budgets.per_day,
        per_task_budget: settings.budgets.per_task,
        ..CostReport::default()
    };
    for r in &records {
        let day = day_of(r.started);
        if day == today {
            report.today += r.cost;
        }
        if r.started >= week_start {
            report.week += r.cost;
        }
        report.total += r.cost;
        report.sessions += 1;
        if r.status.is_active() {
            report.running += 1;
        }
        if by_day.contains_key(&day) {
            add(&mut by_day, &day, r);
        }
        add(&mut by_week, &week_of(r.started), r);
        add(&mut by_section, &r.section, r);
        add(&mut by_agent, &r.harness, r);
        add(&mut by_job, &format!("{}.{}", r.section, r.job), r);
        if let Some(task) = &r.task {
            add(&mut by_task, task, r);
        }
    }
    report.by_day = finish(by_day);
    report.by_week = finish(by_week);
    let by_cost = |rows: Acc| {
        let mut v = finish(rows);
        v.sort_by(|a, b| b.cost.total_cmp(&a.cost));
        v
    };
    report.by_section = by_cost(by_section);
    report.by_agent = by_cost(by_agent);
    report.by_job = by_cost(by_job);
    report.by_task = by_cost(by_task);
    report
}

/// Whether a new session may start: `Err(why)` when today's budget is spent.
pub fn check_day_budget(project: &Project, settings: &Settings) -> Result<(), String> {
    if let Some(limit) = settings.budgets.per_day {
        let spent = today(project);
        if spent >= limit {
            return Err(format!(
                "today's agent budget is spent (${spent:.2} of ${limit:.2}); raise it in Settings · Budgets"
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::{SessionStatus, now, save};

    #[test]
    fn groups_spend() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        for (i, (section, cost)) in [("ui", 0.5), ("ui", 0.25), ("release", 1.0)]
            .into_iter()
            .enumerate()
        {
            save(
                &project,
                &SessionRecord {
                    id: format!("s-{i}"),
                    section: section.into(),
                    job: "tweak".into(),
                    started: now(),
                    cost,
                    status: SessionStatus::Done,
                    task: (section == "release").then(|| "c1".to_owned()),
                    ..SessionRecord::default()
                },
            )
            .unwrap();
        }
        let r = report(&project, &Settings::default());
        assert!((r.today - 1.75).abs() < 1e-9);
        assert_eq!(r.by_day.len(), 14);
        let ui = r.by_section.iter().find(|x| x.key == "ui").unwrap();
        assert_eq!(ui.sessions, 2);
        assert!((task_spend(&project, "c1") - 1.0).abs() < 1e-9);
        let settings = Settings {
            budgets: crate::settings::Budgets {
                per_day: Some(1.0),
                per_task: None,
            },
            ..Settings::default()
        };
        assert!(check_day_budget(&project, &settings).is_err());
    }

    #[test]
    fn task_spend_counts_other_tabs_and_their_children() {
        let rec =
            |id: &str, cost: f64, task: Option<&str>, for_task: Option<&str>, by: Option<&str>| {
                SessionRecord {
                    id: id.into(),
                    cost,
                    task: task.map(str::to_owned),
                    for_task: for_task.map(str::to_owned),
                    spawned_by: by.map(str::to_owned),
                    ..SessionRecord::default()
                }
            };
        let records = [
            rec("build", 1.0, Some("hero"), None, None),
            rec("art", 0.5, None, Some("hero"), None),
            rec("draw", 0.25, None, None, Some("art")),
            rec("other", 9.0, None, Some("shop"), None),
            rec("draw-2", 9.0, None, None, Some("other")),
        ];
        let mine: Vec<String> = task_records(&records, "hero")
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(mine, ["build", "art", "draw"]);
    }
}
