//! A release's work, as the agent gets it: a task to build, a release to plan, the game's roadmap.

use std::fmt::Write as _;

use crate::releases::{Release, Task};

fn doc_path(doc: &str) -> String {
    let doc = doc
        .trim()
        .trim_start_matches("doc:")
        .trim_end_matches(".md");
    format!("`docs/{doc}.md`")
}

/// The task of a build session: the task, its feature's why and docs, the release goal, and how
/// Mosim follows the work (the checklist, blockers).
#[must_use]
pub fn task_message(task: &Task, release: Option<&Release>) -> String {
    let mut out = format!("Task {}: {}", task.id, task.title);
    if let Some(r) = release {
        let _ = write!(out, "\nRelease v{} \"{}\"", r.version, r.name);
        if !r.goal.trim().is_empty() {
            let _ = write!(out, ": {}", r.goal.trim());
        }
    }
    if !task.why.trim().is_empty() {
        let _ = write!(out, "\n\nWhy: {}", task.why.trim());
    }
    let feature = release.and_then(|r| {
        task.feature
            .as_deref()
            .and_then(|f| r.features.iter().find(|x| x.id == f))
    });
    if let Some(f) = feature {
        let _ = write!(out, "\n\nFeature: {}", f.title);
        if !f.why.trim().is_empty() {
            let _ = write!(out, ". {}", f.why.trim());
        }
        if !f.docs.is_empty() {
            let docs: Vec<String> = f.docs.iter().map(|d| doc_path(d)).collect();
            let _ = write!(out, "\nIts docs: {}", docs.join(", "));
        }
        if !f.comments.is_empty() {
            out.push_str("\nThe user's thoughts on this feature:");
            for c in &f.comments {
                let _ = write!(out, "\n- {}", c.text);
            }
        }
    }
    if let Some(r) = release.filter(|_| !task.from.is_empty()) {
        // Its sub-plan: a group it names brings everything inside it.
        let items = crate::board::read::sub_plan(&r.plan, &task.from);
        let mut lines: Vec<String> = items
            .iter()
            .map(|i| crate::board::describe(&r.plan, i))
            .collect();
        let mockups: Vec<String> = items
            .iter()
            .filter(|i| i.kind == crate::board::ItemType::Mockup)
            .map(|i| format!("`mosim show board:{}/{}`", r.id, i.id))
            .collect();
        if !mockups.is_empty() {
            lines.push(format!(
                "See each mockup as the user does (a PNG): {}.",
                mockups.join(", ")
            ));
        }
        if !lines.is_empty() {
            let _ = write!(
                out,
                "\n\nThis task's board, its corner of the release's plan board (what the user drew, wrote or said; open the files to see them). The user comments on the task by adding notes there, and `mosim board status {}` shows the board as it is now:\n{}",
                r.id,
                lines.join("\n")
            );
        }
    }
    if !task.done_off.is_empty() {
        let _ = write!(
            out,
            "\n\nSwitched off for this task (Direction · Done): {}",
            task.done_off.join("; ")
        );
    }
    if let Some(skin) = release.and_then(|r| r.skin.as_deref()) {
        let _ = write!(
            out,
            "\n\nPart of the reskin `{skin}` (`.mosim/skins/{skin}/`); `mosim skin check {skin}` lists what's left in it."
        );
    }
    let mut guides = vec!["`build.md`"];
    if task.kind == "preproduction" {
        guides.push("`preproduction.md`");
    }
    if release.is_some_and(|r| r.skin.is_some()) {
        guides.push("`reskin.md`");
    }
    let _ = write!(
        out,
        "\n\nHow to build it: {} beside the `mosim-release` skill.",
        guides.join(" and ")
    );
    let _ = write!(
        out,
        "\n\nThe Board shows the checklist: `mosim task tick {id} <n> --evidence \"…\"` ticks an item. What only the user can do (a key, an account, a file, a decision) goes on the Board with `mosim task block {id} \"<what>\" --fix \"<what they do>\"` (`--suggest \"<your pick and why>\"` for a decision) while the rest carries on.",
        id = task.id
    );
    out
}

/// A task's checklist lines, `[x] ` when done, with what another tab made for it.
#[must_use]
pub fn checklist_lines(task: &Task) -> Vec<String> {
    task.checklist
        .iter()
        .map(|i| {
            let mut line = format!("[{}] ", if i.done { "x" } else { " " });
            if let Some(s) = &i.section {
                let _ = write!(line, "[{s}] ");
            }
            line.push_str(&i.text);
            if let Some(w) = &i.done_when {
                let _ = write!(line, " · done when: {w}");
            }
            // What another tab already made for it: the build uses it.
            if let Some(e) = i
                .evidence
                .as_ref()
                .filter(|_| i.done && i.section.is_some())
            {
                let _ = write!(line, " · made: {e}");
            }
            line
        })
        .collect()
}

/// The first message of a release's plan session. A reskin's goal is the user's first words, already
/// in `skin.md`; it sends their last words (`notes`) instead.
#[must_use]
pub fn release_plan_message(release: &Release, before: Option<&Release>, notes: &str) -> String {
    let mut out = format!(
        "Plan release v{} \"{}\" (`{}`).",
        release.version, release.name, release.path
    );
    if let Some(skin) = &release.skin {
        let _ = write!(
            out,
            "\n\nThis release is the reskin `{skin}`. Review before planning:\n- `.mosim/skins/{skin}/skin.md`: the user's idea and every decision, step by step\n- `look/`, `world/`, `characters/`, `props/`, `screens/`, `feel/` in that folder: the picked pictures\n- `before/`: what the game was before\n- `mosim skin show {skin}`: what's in the game\n- `reskin.md` beside the `mosim-release` skill: how it's planned"
        );
    } else if !release.goal.trim().is_empty() {
        let _ = write!(out, "\nGoal: {}", release.goal.trim());
    }
    let board = !release.plan.items.is_empty();
    if release.features.is_empty() {
        out.push_str(match (release.skin.is_some(), board) {
            (true, true) => "\n\nIt has no features yet: first write them under `## Features` from the board, the skin and the decided docs.",
            (true, false) => "\n\nIt has no features yet: first write them under `## Features` from the skin and the decided docs.",
            (false, true) => "\n\nIt has no features yet: first write them under `## Features` from the board (the user's plan for this release), then the goal and the decided docs.",
            (false, false) => "\n\nIt has no features yet: first write them under `## Features` from the goal and the decided docs.",
        });
    } else {
        out.push_str("\n\nFeatures:");
        for f in &release.features {
            let _ = write!(out, "\n- {} · {}", f.id, f.title);
            if !f.why.trim().is_empty() {
                let _ = write!(out, ": {}", f.why.trim());
            }
            if !f.docs.is_empty() {
                let docs: Vec<String> = f.docs.iter().map(|d| doc_path(d)).collect();
                let _ = write!(out, " (docs: {})", docs.join(", "));
            }
        }
    }
    if !release.plan.items.is_empty() {
        let _ = write!(
            out,
            "\n\nThe release has a plan board (`{}/`, {} items): what the user and you drew, wrote and said about it. Read all of it first (`mosim board status {}`, then the files it names; mockups and sketches are pictures to look at) and plan from it. Give each task its sub-plan on the board (a `group`, `plan.md` beside the `mosim-release` skill, Task sub-plans) and `from:` naming it. Items that read like later ideas stay on the board without a task.",
            release.plan.dir,
            release.plan.items.len(),
            release.id
        );
    }
    if !release.tasks.is_empty() {
        let ids: Vec<&str> = release.tasks.iter().map(|t| t.id.as_str()).collect();
        let _ = write!(
            out,
            "\n\nIt already has tasks ({}); keep the ones that still fit.",
            ids.join(", ")
        );
    }
    if let Some(b) = before.filter(|b| !b.log.is_empty()) {
        let _ = write!(
            out,
            "\n\nLog of v{} \"{}\":\n- {}",
            b.version,
            b.name,
            b.log.join("\n- ")
        );
    }
    let nothing = release.skin.is_none()
        && release.goal.trim().is_empty()
        && release.features.is_empty()
        && !board;
    out.push_str(if nothing {
        "\n\nFirst: there's nothing to plan from yet (no goal, features or board). Ask the user, in short easy words, starting with \"So what are we planning for this release?\", then end your turn (no `mosim done`) and plan from what they tell you."
    } else {
        "\n\nFirst, before planning: tell the user in 2-3 short lines, in easy everyday words, what you found and what you'll plan from, and ask if they want to talk anything through first. End your turn without `mosim done`; plan once they say go (or after you've talked it through)."
    });
    let _ = write!(
        out,
        "\n\nThen load the skill of every area the plan touches (characters and animation, screens, feel, sound, the directions; `plan.md`, Read the skills the plan touches), write its exit lines in `release.md` (## Exit lines) and one task file per session of work in `.mosim/releases/{}/tasks/` (`plan.md` beside the `mosim-release` skill has the format), starting with a Pre-production task when the release has new things to look at (screens, characters, effects; `preproduction.md`) and ending with a Tidy task. Put what the user should see or decide on the plan board too (the ideas, mockups of new screens, questions for their choices; the `mosim-board` skill). Every task with something to see gets its sub-plan there (`plan.md`, Task sub-plans). Run `mosim board check {}`. Then run `mosim done`; the user reviews the tasks and may ask for changes here.",
        release.id, release.id
    );
    if release.skin.is_some() && !notes.trim().is_empty() {
        let _ = write!(
            out,
            "\n\nThe user's last words before planning (follow these):\n\n{}",
            notes.trim()
        );
    }
    out
}

/// The first message of the board job. With a doc, the agent sets the board up from it, so the
/// user sees what the release is; without one, it helps the user work out what the release is.
#[must_use]
pub fn board_message(release: &Release) -> String {
    let mut out = format!(
        "Release v{} \"{}\" (`{}`), plan board `{}/`.",
        release.version, release.name, release.path, release.plan.dir
    );
    if !release.goal.trim().is_empty() {
        let _ = write!(out, "\nGoal: {}", release.goal.trim());
    }
    for f in &release.features {
        let _ = write!(out, "\n- {} · {}", f.id, f.title);
        if !f.why.trim().is_empty() {
            let _ = write!(out, ": {}", f.why.trim());
        }
        if !f.docs.is_empty() {
            let docs: Vec<String> = f.docs.iter().map(|d| doc_path(d)).collect();
            let _ = write!(out, " (docs: {})", docs.join(", "));
        }
    }
    if !release.plan.items.is_empty() {
        let _ = write!(
            out,
            "\n\nThe board has {} items; keep the user's and build on them (`mosim board status {}`).",
            release.plan.items.len(),
            release.id
        );
    }
    let ask = if release.has_doc() {
        "Set the board up so the user sees what this release is and can change it."
    } else {
        "The release isn't written down yet: help the user work out what it is, on the board."
    };
    let _ = write!(
        out,
        "\n\n{ask} The `mosim-board` skill says how. Make no tasks. Run `mosim board check {}`, then run `mosim done`; the user edits the board and may ask for more here.",
        release.id
    );
    out
}

/// The first message of "Update tasks": what changed on the plan board since the tasks were made.
#[must_use]
pub fn plan_update_message(release: &Release) -> String {
    let mut out = format!(
        "The plan board of release v{} \"{}\" (`{}/`) changed since its tasks were made.",
        release.version, release.name, release.plan.dir
    );
    let changed: Vec<String> = release
        .plan
        .items
        .iter()
        .filter(|i| release.plan.changed.contains(&i.id))
        .map(|i| crate::board::describe(&release.plan, i))
        .collect();
    if !changed.is_empty() {
        let _ = write!(out, "\n\nNew or changed:\n{}", changed.join("\n"));
    }
    if !release.plan.removed.is_empty() {
        let _ = write!(out, "\n\nRemoved: {}", release.plan.removed.join(", "));
    }
    let tasks: Vec<String> = release
        .tasks
        .iter()
        .map(|t| format!("- {} · {} ({})", t.id, t.title, t.status.as_str()))
        .collect();
    let _ = write!(
        out,
        "\n\nIts tasks:\n{}\n\nUpdate the tasks for these changes now, and their pictures with them (`plan.md` beside the `mosim-release` skill, Update tasks and Task sub-plans, says how), then run `mosim done`.",
        tasks.join("\n")
    );
    out
}

/// The first message of Plan the game (or Update the plan, with the docs that changed).
#[must_use]
pub fn roadmap_message(changed: &[String]) -> String {
    let mut out = String::from(
        "Plan the game: read the decided docs (`docs/`, `decisions.md`) and Direction, then write `.mosim/roadmap.json` (phases with their gate lines, the release order) and one `.mosim/releases/<id>/release.md` per release with its goal and features (the `mosim-game` skill, Roadmap, has the format). No tasks yet.",
    );
    if !changed.is_empty() {
        let _ = write!(
            out,
            "\n\nThe plan exists; these docs changed since the user accepted it: {}. Update the roadmap and the releases not started yet where the changes touch them. Leave shipped, building and shipping releases alone.",
            changed.join(", ")
        );
    }
    out.push_str(
        "\n\nThe user reads it in the Roadmap and may ask for changes here; apply them and end the turn. Then run `mosim done`.",
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::releases;

    #[test]
    fn task_message_names_docs_log_and_tick() {
        let mut t = releases::parse_task("calendar", "v0-3", "", String::new());
        t.touches = vec!["ui:daily".into()];
        t.title = "Calendar screen".into();
        t.feature = Some("daily".into());
        let mut r = releases::parse_release(
            "v0-3",
            "---\nname: Come back tomorrow\n---\n## Goal\nDay 2?\n\n## Features\n### daily · Daily calendar\nwhy: Return.\ndocs: gdd/retention\n- 2026-11-20 · you: Keep it one tap.\n",
            ".mosim/releases/v0-3/release.md".into(),
        );
        r.log = (0..12).map(|i| format!("line {i}")).collect();
        let m = task_message(&t, Some(&r));
        assert!(
            m.contains("Release v0.3 \"Come back tomorrow\": Day 2?"),
            "{m}"
        );
        assert!(m.contains("Feature: Daily calendar. Return."), "{m}");
        assert!(m.contains("`docs/gdd/retention.md`"), "{m}");
        assert!(
            m.contains("The user's thoughts on this feature:\n- Keep it one tap."),
            "{m}"
        );
        assert!(!m.contains("line 11"), "the log stays in log.md: {m}");
        assert!(m.contains("mosim task tick calendar"), "{m}");
        let plan = release_plan_message(&r, None, "");
        assert!(plan.contains("daily · Daily calendar: Return."), "{plan}");
        assert!(plan.contains(".mosim/releases/v0-3/tasks/"), "{plan}");
        assert!(plan.contains("Goal: Day 2?"), "{plan}");
        assert!(
            plan.contains("what you found and what you'll plan from"),
            "{plan}"
        );
        let mut empty = r.clone();
        empty.goal = String::new();
        empty.features.clear();
        let ask = release_plan_message(&empty, None, "");
        assert!(
            ask.contains("\"So what are we planning for this release?\""),
            "{ask}"
        );
        r.skin = Some("frozen".into());
        let plan = release_plan_message(&r, None, " Keep the scarf red. ");
        assert!(!plan.contains("Day 2?"), "{plan}");
        assert!(
            plan.ends_with("(follow these):\n\nKeep the scarf red."),
            "{plan}"
        );
        assert!(roadmap_message(&[]).starts_with("Plan the game:"));
        assert!(roadmap_message(&["`docs/a.md`".into()]).contains("these docs changed"));
    }
}
