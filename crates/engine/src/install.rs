//! Wiring a game for agents (doc 02, "How it's delivered"). Everything Mosim writes for its own
//! sessions stays in `.mosim/`: the skills ([`crate::skills`] builds them: Mosim's guides, the
//! tabs', and one per direction) in `.mosim/local/agents/skills/`, which each
//! harness loads for its session (the brief also names the path). Every agent in the game, Mosim's
//! or one the user opens on their own, gets a short Mosim block in `CLAUDE.md`/`AGENTS.md` pointing
//! at the `mosim` guide. The rest of the game's agent files (`.claude/`, `.agents/`) are written
//! only when asked ([`InstallOptions::game_files`]).

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use crate::error::Result;
use crate::sections::Registry;

const BLOCK_START: &str = "<!-- mosim:start -->";
const BLOCK_END: &str = "<!-- mosim:end -->";

/// Mosim's agent folder, project-relative (derived, git-ignored with the rest of `local/`).
pub const AGENT_DIR: &str = ".mosim/local/agents";
/// Its skills: `<name>/SKILL.md` and the guides beside it.
pub const SKILLS_DIR: &str = ".mosim/local/agents/skills";

/// Where each agent CLI finds a repo's skills (the same `SKILL.md` format): written only with
/// [`InstallOptions::game_files`].
const GAME_SKILL_DIRS: [&str; 2] = [".claude/skills", ".agents/skills"];

/// What [`install`] may touch.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct InstallOptions {
    /// Also write the game's own agent files: the skills in `.claude/skills/` and
    /// `.agents/skills/`, and the permission rules in `.claude/settings.json`. Only when the user
    /// asks; Mosim's sessions never need them.
    pub game_files: bool,
}

/// Reads agents never need: dependencies, build output, Mosim's derived state, and keys.
/// `.mosim/local/build/` stays readable: a build fix edits the wrapper project there, and so do
/// `.mosim/local/shots/` and `.mosim/local/show/`: agents look at the pictures `mosim show` writes.
/// In a session's folder only the records are denied: Claude Code won't write a file a Read rule
/// covers, and agents write their `handoff.md` there.
pub const DENY_READ: [&str; 21] = [
    "Read(./node_modules/**)",
    "Read(./dist/**)",
    "Read(./build/**)",
    "Read(./.mosim/local/sessions/*/*.jsonl)",
    "Read(./.mosim/local/sessions/*/*.log)",
    "Read(./.mosim/local/sessions/*/snapshots/**)",
    "Read(./.mosim/local/cache/**)",
    "Read(./.mosim/local/runtime/**)",
    "Read(./.mosim/local/ops/**)",
    "Read(./.mosim/local/attachments/**)",
    "Read(./.mosim/local/index.db*)",
    "Read(./.mosim/local/device-link.token)",
    "Read(./.mosim/local/keys*)",
    "Read(./.mosim/local/build/**/node_modules/**)",
    "Read(./**/*.min.js)",
    "Read(./**/*.jks)",
    "Read(./**/*.keystore)",
    "Read(./**/*.p12)",
    "Read(./**/*.pfx)",
    "Read(./**/*.p8)",
    "Read(./**/*.mobileprovision)",
];

/// Never release: blocked here and by the session runner's command guard.
pub const DENY_RELEASE: [&str; 9] = [
    "Bash(git push:*)",
    "Bash(npm publish:*)",
    "Bash(pnpm publish:*)",
    "Bash(yarn publish:*)",
    "Bash(bun publish:*)",
    "Bash(firebase deploy:*)",
    "Bash(vercel deploy:*)",
    "Bash(netlify deploy:*)",
    "Bash(fastlane:*)",
];

/// What [`install`] changed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct InstallReport {
    /// Skill files written or updated (project-relative).
    pub skills: Vec<String>,
    /// Instruction files whose Mosim block was written or updated.
    pub instructions: Vec<String>,
    /// Whether `.claude/settings.json` changed.
    pub permissions: bool,
    /// Skill folders older installs wrote outside `.mosim/` that were removed.
    pub removed: Vec<String>,
}

impl InstallReport {
    #[must_use]
    pub fn changed(&self) -> bool {
        !self.skills.is_empty()
            || !self.instructions.is_empty()
            || self.permissions
            || !self.removed.is_empty()
    }
}

fn mosim_block() -> String {
    format!(
        "{BLOCK_START}\n## Mosim\n\nThis game is made in Mosim, an editor where the user jumps anywhere in the game and \
         tunes it by hand. Before building, read Mosim's guide, `{SKILLS_DIR}/mosim/SKILL.md`: what the user \
         expects after you build something (a Scenario for it, a few Settings, Moments) and where everything is in \
         the app, so you can guide the user. `mosim --help` lists the commands. Pushing, deploying and publishing \
         are the user's.\n{BLOCK_END}\n"
    )
}

/// Replaces the Mosim block in `text`, or appends it. Returns `None` when nothing changes.
fn upsert_block(text: &str, block: &str) -> Option<String> {
    let updated = match (text.find(BLOCK_START), text.find(BLOCK_END)) {
        (Some(start), Some(end)) if end > start => {
            let after = &text[end + BLOCK_END.len()..];
            format!("{}{}{}", &text[..start], block.trim_end(), after)
        }
        _ if text.trim().is_empty() => block.to_owned(),
        _ => format!("{}\n\n{block}", text.trim_end()),
    };
    (updated != text).then_some(updated)
}

fn merge_list(target: &mut Value, key: &str, entries: &[&str]) -> bool {
    let list = target
        .as_object_mut()
        .map(|o| o.entry(key).or_insert_with(|| json!([])))
        .and_then(Value::as_array_mut);
    let Some(list) = list else { return false };
    let mut changed = false;
    for entry in entries {
        if !list.iter().any(|v| v.as_str() == Some(entry)) {
            list.push(json!(entry));
            changed = true;
        }
    }
    changed
}

/// Writes `text` to `root/rel` unless it already holds it. Returns whether it wrote.
fn write_if_changed(root: &std::path::Path, rel: &str, text: &str) -> Result<bool> {
    let path = root.join(rel);
    if std::fs::read_to_string(&path).ok().as_deref() == Some(text) {
        return Ok(false);
    }
    fsutil::write_atomic(&path, text.as_bytes())?;
    Ok(true)
}

/// Installs or refreshes Mosim's agent files, and the game's own with
/// [`InstallOptions::game_files`]. Idempotent: running it twice changes nothing.
pub fn install(
    project: &Project,
    registry: &Registry,
    options: InstallOptions,
) -> Result<InstallReport> {
    let mut report = InstallReport::default();
    let root = project.root();

    let mut dirs = vec![SKILLS_DIR];
    if options.game_files {
        dirs.extend(GAME_SKILL_DIRS);
    }
    let skills = crate::skills::all(project, registry);
    for skill in &skills {
        for dir in &dirs {
            let rel = format!("{dir}/{}/SKILL.md", skill.name);
            if write_if_changed(root, &rel, &skill.text)? {
                report.skills.push(rel);
            }
            // Guides the skill points at (`craft.md`) sit beside it.
            for (file, text) in &skill.extras {
                write_if_changed(root, &format!("{dir}/{}/{file}", skill.name), text)?;
            }
        }
        if !options.game_files {
            report.removed.extend(remove_legacy_skill(
                root,
                &skill.name,
                &skill.text,
                &skill.extras,
            )?);
        }
    }
    report
        .removed
        .extend(remove_gone_directions(root, &skills)?);
    write_block(root, &mut report)?;
    if options.game_files {
        install_game_files(root, &mut report)?;
    }
    Ok(report)
}

/// A direction the game no longer has loses its skill in Mosim's folder (the game's own folders
/// are the user's).
fn remove_gone_directions(
    root: &std::path::Path,
    skills: &[crate::skills::Skill],
) -> Result<Vec<String>> {
    let mut removed = Vec::new();
    let Ok(entries) = std::fs::read_dir(root.join(SKILLS_DIR)) else {
        return Ok(removed);
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(crate::skills::DIRECTION_PREFIX)
            && entry.path().is_dir()
            && !skills.iter().any(|s| s.name == name)
        {
            std::fs::remove_dir_all(entry.path())
                .map_err(|e| mosim_project::Error::io(entry.path(), e))?;
            removed.push(format!("{SKILLS_DIR}/{name}"));
        }
    }
    Ok(removed)
}

/// Older installs copied each skill into the game's `.claude/skills/` and `.agents/skills/`.
/// Removes a copy only while it is exactly what Mosim wrote (the current text), so a skill the
/// user installed there on purpose, or edited, stays.
fn remove_legacy_skill(
    root: &std::path::Path,
    name: &str,
    skill: &str,
    extras: &[(String, String)],
) -> Result<Vec<String>> {
    let mut removed = Vec::new();
    for dir in GAME_SKILL_DIRS {
        let rel = format!("{dir}/{name}");
        let folder = root.join(&rel);
        let ours = |file: &str, text: &str| {
            std::fs::read_to_string(folder.join(file)).ok().as_deref() == Some(text)
        };
        if !ours("SKILL.md", skill) {
            continue;
        }
        let known: Vec<&str> = std::iter::once("SKILL.md")
            .chain(extras.iter().map(|(f, _)| f.as_str()))
            .collect();
        let io = |e| mosim_project::Error::io(&folder, e);
        let only_ours = std::fs::read_dir(&folder).map_err(io)?.flatten().all(|e| {
            let file = e.file_name().to_string_lossy().into_owned();
            let text = extras
                .iter()
                .find(|(f, _)| *f == file)
                .map_or(skill, |(_, t)| t.as_str());
            known.contains(&file.as_str()) && ours(&file, text)
        });
        if only_ours {
            std::fs::remove_dir_all(&folder).map_err(io)?;
            removed.push(rel);
            // Leave no empty `.claude/skills/` (or `.claude/`) behind.
            for parent in [
                root.join(dir),
                root.join(dir.split('/').next().unwrap_or(dir)),
            ] {
                let _ = std::fs::remove_dir(parent);
            }
        }
    }
    Ok(removed)
}

/// The Mosim block in `CLAUDE.md`/`AGENTS.md` (`CLAUDE.md` when neither exists), so any agent
/// opened in the game finds the `mosim` guide.
fn write_block(root: &std::path::Path, report: &mut InstallReport) -> Result<()> {
    let block = mosim_block();
    let mut targets: Vec<&str> = ["CLAUDE.md", "AGENTS.md"]
        .into_iter()
        .filter(|f| root.join(f).is_file())
        .collect();
    if targets.is_empty() {
        targets.push("CLAUDE.md");
    }
    for file in targets {
        let path = root.join(file);
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        if let Some(updated) = upsert_block(&text, &block) {
            fsutil::write_atomic(&path, updated.as_bytes())?;
            report.instructions.push(file.to_owned());
        }
    }
    Ok(())
}

/// The permission rules in `.claude/settings.json`, for agents run outside Mosim.
fn install_game_files(root: &std::path::Path, report: &mut InstallReport) -> Result<()> {
    let settings_path = root.join(".claude/settings.json");
    let mut settings: Value = if settings_path.is_file() {
        fsutil::read_json(&settings_path)?
    } else {
        json!({})
    };
    if !settings.is_object() {
        settings = json!({});
    }
    let permissions = settings
        .as_object_mut()
        .expect("checked object")
        .entry("permissions")
        .or_insert_with(|| json!({}));
    let deny: Vec<&str> = DENY_READ.iter().chain(&DENY_RELEASE).copied().collect();
    let mut changed = merge_list(permissions, "deny", &deny);
    changed |= merge_list(permissions, "allow", &["Bash(mosim:*)"]);
    if changed {
        fsutil::write_json(&settings_path, &settings)?;
        report.permissions = true;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_writes_only_the_block_outside_mosim_by_default() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let registry = Registry::builtin();
        let first = install(&project, &registry, InstallOptions::default()).unwrap();
        // Every section's skill, and the guide, content, board, mockups and testing skills, once.
        assert_eq!(first.skills.len(), 22);
        // The Mosim block, so an agent the user opens finds the guide.
        assert_eq!(first.instructions, ["CLAUDE.md"]);
        assert!(!first.permissions);
        assert!(
            !install(&project, &registry, InstallOptions::default())
                .unwrap()
                .changed()
        );
        let skills = dir.path().join(SKILLS_DIR);
        assert!(skills.join("mosim-ui/SKILL.md").is_file());
        assert!(skills.join("mosim-animation/craft.md").is_file());
        assert!(skills.join("mosim-test/SKILL.md").is_file());
        assert!(skills.join("mosim/SKILL.md").is_file());
        let claude_md = std::fs::read_to_string(dir.path().join("CLAUDE.md")).unwrap();
        assert!(claude_md.contains("## Mosim") && claude_md.contains("mosim/SKILL.md"));
        for outside in ["AGENTS.md", ".claude", ".agents"] {
            assert!(!dir.path().join(outside).exists(), "{outside} was written");
        }
    }

    #[test]
    fn game_files_are_idempotent_and_keep_existing_rules() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        std::fs::create_dir_all(dir.path().join(".claude")).unwrap();
        std::fs::write(
            dir.path().join(".claude/settings.json"),
            r#"{ "permissions": { "deny": ["Read(./secret)"] }, "x": 1 }"#,
        )
        .unwrap();
        let registry = Registry::builtin();
        let game = InstallOptions { game_files: true };
        let first = install(&project, &registry, game).unwrap();
        // Every skill in `.mosim/`, then for Claude Code and for Codex.
        assert_eq!(first.skills.len(), 66);
        assert_eq!(first.instructions, ["CLAUDE.md"]);
        assert!(first.permissions);
        assert!(!install(&project, &registry, game).unwrap().changed());
        let settings: Value = fsutil::read_json(&dir.path().join(".claude/settings.json")).unwrap();
        assert_eq!(settings["x"], 1);
        assert_eq!(settings["permissions"]["deny"][0], "Read(./secret)");
        let deny = settings["permissions"]["deny"].as_array().unwrap();
        assert!(deny.iter().any(|r| r == "Read(./**/*.jks)"));
        assert!(
            dir.path()
                .join(".claude/skills/mosim-ui/SKILL.md")
                .is_file()
        );
        assert!(
            dir.path()
                .join(".agents/skills/mosim-animation/craft.md")
                .is_file()
        );
        let claude_md = std::fs::read_to_string(dir.path().join("CLAUDE.md")).unwrap();
        assert!(claude_md.contains("## Mosim") && claude_md.contains("mosim/SKILL.md"));
    }
}
