//! The v0.1 mark (doc 24): one or two numbers the first release should hit, set in the brief doc,
//! each with its source. After v0.1 ships, Retention (doc 22) shows what was measured next to it.
//! Mosim only shows a miss; what to do about it is the user's call.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::retention::PlayerTrace;

/// What a mark line can measure: only what Retention's traces hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarkMetric {
    /// Average play time per session, in minutes.
    Playtime,
    /// Sessions per player.
    Sessions,
    /// Players back on day 1, in percent (of players who started a day or more ago).
    D1,
    /// Players back on day 7, in percent (of players who started a week or more ago).
    D7,
    /// Level attempts that ended in a win, in percent.
    LevelPass,
}

impl MarkMetric {
    pub const ALL: [Self; 5] = [
        Self::Playtime,
        Self::Sessions,
        Self::D1,
        Self::D7,
        Self::LevelPass,
    ];

    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::Playtime => "playtime",
            Self::Sessions => "sessions",
            Self::D1 => "d1",
            Self::D7 => "d7",
            Self::LevelPass => "levelPass",
        }
    }

    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Playtime => "Play time per session (min)",
            Self::Sessions => "Sessions per player",
            Self::D1 => "Back on day 1 (%)",
            Self::D7 => "Back on day 7 (%)",
            Self::LevelPass => "Levels won (%)",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|m| m.id().eq_ignore_ascii_case(s))
    }
}

/// One line of the mark: at least `target` of `metric`, and where that number comes from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MarkLine {
    /// A [`MarkMetric`] id (`playtime`, `sessions`, `d1`, `d7`, `levelPass`).
    pub metric: String,
    /// The least it should be.
    pub target: f64,
    /// A reference's measured number or a platform's published one (`Poki developer guide`).
    #[serde(default)]
    pub source: String,
}

impl MarkLine {
    /// What is wrong with the line, if anything.
    #[must_use]
    pub fn problem(&self) -> Option<String> {
        let Some(metric) = MarkMetric::parse(&self.metric) else {
            let ids: Vec<&str> = MarkMetric::ALL.iter().map(|m| m.id()).collect();
            return Some(format!(
                "{:?} is not a metric Retention measures ({})",
                self.metric,
                ids.join(", ")
            ));
        };
        if self.source.trim().is_empty() {
            return Some(format!(
                "{} needs its source (a reference's measured number or a platform's published one); without one, leave it out",
                metric.id()
            ));
        }
        let percent = matches!(
            metric,
            MarkMetric::D1 | MarkMetric::D7 | MarkMetric::LevelPass
        );
        if self.target <= 0.0 || (percent && self.target > 100.0) {
            return Some(format!(
                "{} target {} is out of range",
                metric.id(),
                self.target
            ));
        }
        None
    }
}

/// How a mark line stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum MarkStatus {
    Hit,
    Missed,
    NotMeasured,
}

/// One line next to what was measured.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct MarkResult {
    pub metric: String,
    pub label: String,
    pub target: f64,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub measured: Option<f64>,
    /// Players the number comes from.
    pub players: u32,
    /// `real` (players from the game's adapter) or `dev` (your plays), when measured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    pub status: MarkStatus,
}

/// The mark next to what Retention measured, for the Retention tab.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct MarkReport {
    pub lines: Vec<MarkResult>,
    /// The first release on the roadmap, and whether it shipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
    pub shipped: bool,
}

const DAY_MS: f64 = 86_400_000.0;

/// What `metric` is over these players, and from how many. `None`: nothing to measure yet.
#[must_use]
pub fn measure(metric: MarkMetric, traces: &[&PlayerTrace], now: f64) -> Option<(f64, u32)> {
    let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
    #[allow(clippy::cast_precision_loss)]
    let share = |hit: usize, of: usize| (of > 0).then(|| hit as f64 * 100.0 / of as f64);
    match metric {
        MarkMetric::Playtime => {
            let sessions: u32 = traces.iter().map(|t| t.sessions).sum();
            let ms: f64 = traces.iter().map(|t| t.play_ms).sum();
            (sessions > 0).then(|| (ms / f64::from(sessions) / 60_000.0, count(traces.len())))
        }
        MarkMetric::Sessions => {
            let sessions: u32 = traces.iter().map(|t| t.sessions).sum();
            #[allow(clippy::cast_precision_loss)]
            let avg = (!traces.is_empty()).then(|| f64::from(sessions) / traces.len() as f64);
            avg.map(|a| (a, count(traces.len())))
        }
        MarkMetric::D1 | MarkMetric::D7 => {
            let day = if metric == MarkMetric::D1 { 1 } else { 7 };
            let eligible: Vec<&&PlayerTrace> = traces
                .iter()
                .filter(|t| now - t.first >= f64::from(day) * DAY_MS)
                .collect();
            let back = eligible.iter().filter(|t| t.days.contains(&day)).count();
            share(back, eligible.len()).map(|v| (v, count(eligible.len())))
        }
        MarkMetric::LevelPass => {
            let starts: u32 = traces
                .iter()
                .flat_map(|t| t.levels.values())
                .map(|l| l.starts)
                .sum();
            let dones: u32 = traces
                .iter()
                .flat_map(|t| t.levels.values())
                .map(|l| l.dones)
                .sum();
            (starts > 0).then(|| {
                let players = traces.iter().filter(|t| !t.levels.is_empty()).count();
                (f64::from(dones) * 100.0 / f64::from(starts), count(players))
            })
        }
    }
}

/// The mark against the measured plays: real players when there are any, else your own plays.
#[must_use]
pub fn report(lines: &[MarkLine], traces: &[PlayerTrace], now: f64) -> Vec<MarkResult> {
    let real: Vec<&PlayerTrace> = traces.iter().filter(|t| t.origin == "real").collect();
    let dev: Vec<&PlayerTrace> = traces.iter().filter(|t| t.origin != "real").collect();
    lines
        .iter()
        .filter_map(|line| {
            let metric = MarkMetric::parse(&line.metric)?;
            let (measured, origin) = match measure(metric, &real, now) {
                Some(m) => (Some(m), Some("real")),
                None => (measure(metric, &dev, now), Some("dev")),
            };
            let status = match measured {
                Some((v, _)) if v >= line.target => MarkStatus::Hit,
                Some(_) => MarkStatus::Missed,
                None => MarkStatus::NotMeasured,
            };
            Some(MarkResult {
                metric: metric.id().to_owned(),
                label: metric.label().to_owned(),
                target: line.target,
                source: line.source.clone(),
                measured: measured.map(|(v, _)| (v * 10.0).round() / 10.0),
                players: measured.map_or(0, |(_, n)| n),
                origin: measured
                    .is_some()
                    .then(|| origin.unwrap_or("dev").to_owned()),
                status,
            })
        })
        .collect()
}

/// The v0.1 mark from the brief doc's `## v0.1 mark` section (the docs job writes it there from
/// the design board): one `- <metric>: <target> · <source>` line per number.
#[must_use]
pub fn parse_mark(text: &str) -> Vec<MarkLine> {
    let mut out = Vec::new();
    let mut inside = false;
    for line in text.lines() {
        let t = line.trim();
        if let Some(head) = t.strip_prefix("## ") {
            inside = head.to_ascii_lowercase().contains("mark");
            continue;
        }
        if t.starts_with('#') {
            inside = false;
        }
        let Some(rest) = inside
            .then(|| t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")))
            .flatten()
        else {
            continue;
        };
        let Some((metric, after)) = rest.split_once(':') else {
            continue;
        };
        let metric = metric.trim().trim_matches('`').trim_matches('*').trim();
        let Some(metric) = MarkMetric::parse(metric) else {
            continue;
        };
        let after = after.trim();
        let num: String = after
            .trim_start_matches(|c: char| !c.is_ascii_digit())
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        let Ok(target) = num.parse::<f64>() else {
            continue;
        };
        let source = ["·", "—", " - ", "source:", "("]
            .iter()
            .find_map(|sep| after.split_once(sep).map(|(_, s)| s))
            .unwrap_or("")
            .trim()
            .trim_start_matches("source:")
            .trim()
            .trim_end_matches(')')
            .trim()
            .to_owned();
        out.push(MarkLine {
            metric: metric.id().to_owned(),
            target,
            source,
        });
    }
    out
}

/// The v0.1 mark in the brief doc against this project's measured plays, with the first release
/// and whether it shipped. `None` when the brief sets no mark.
#[must_use]
pub fn project_report(
    project: &mosim_project::Project,
    traces: &[PlayerTrace],
) -> Option<MarkReport> {
    let text = std::fs::read_to_string(project.docs_dir().join("brief.md")).ok()?;
    let lines: Vec<MarkLine> = parse_mark(&text)
        .into_iter()
        .filter(|l| l.problem().is_none())
        .collect();
    if lines.is_empty() {
        return None;
    }
    let roadmap = crate::releases::load_roadmap(project).unwrap_or_default();
    let first = roadmap.releases.first().cloned();
    let shipped = first.as_deref().is_some_and(|id| {
        crate::releases::load_release(project, id)
            .is_ok_and(|r| r.status == crate::releases::ReleaseStatus::Shipped)
    });
    Some(MarkReport {
        lines: report(&lines, traces, crate::sessions::now()),
        release: first,
        shipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mark_is_read_from_the_brief() {
        let text = "# Brief\n\n## Pillars\n\n- d1: 99 · not a mark\n\n## v0.1 mark\n\n- playtime: 5 · Poki developer guide\n- `d1`: at least 30% (source: Sword measured)\n- nonsense: 4 · x\n\n## Next\n- d7: 10 · no\n";
        let lines = parse_mark(text);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].metric, "playtime");
        assert!((lines[0].target - 5.0).abs() < f64::EPSILON);
        assert_eq!(lines[0].source, "Poki developer guide");
        assert_eq!(lines[1].metric, "d1");
        assert!((lines[1].target - 30.0).abs() < f64::EPSILON);
        assert_eq!(lines[1].source, "Sword measured");
    }
}
