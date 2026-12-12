//! The brief compiler (plan doc 02, part 4): the small, cache-friendly context for one agent
//! session. Blocks 1–4 are stable (system prompt, cached across sessions); 5–6 are per job.

use std::fmt::Write as _;

use mosim_index::Index;
use mosim_project::{ContentRef, Project};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::checks::{Severity, lint};
use crate::direction;
use crate::error::Result;
use crate::recipes;
use crate::sections::{
    AUTHORING_PLUGIN_FIRST_BRIEF, BriefPart, CORE_BRIEF, DRAW_BRIEF, MAKE_BRIEF, Registry,
};
use crate::sessions::harness::Role;
use crate::settings::AuthoringStyle;
use crate::settings::Settings;
use crate::util::estimate_tokens;

/// Added to the core brief when the art agent can paint.
const ART_READY: &str = "\n\n## Art agent\nOne is set up: when you want a picture of the game (a mockup, a concept, a painted screen, art for a board), ask it for one through `mosim-art` instead of drawing it yourself with code or shapes.";

/// How a drawing job makes its images, from Settings' Image pick.
const DRAW_WITH_AGENT: &str = "\n\n## Making images\nUse your built-in image generation, one call per file unless the request asks for one sheet.";
const DRAW_DIRECT: &str = "\n\n## Making images\nMake each file with `mosim gen image \"<prompt>\" --out <file> [--image <picture to change or match>]`: it calls the picture service picked in Settings with the user's key and adds the cost to your session. One call per file; the prompt carries what the request and its references say, since the service sees only the prompt and the one `--image`.";

fn draw_way(settings: &crate::settings::Settings) -> &'static str {
    if settings.media.image.way == crate::settings::MediaWay::Direct {
        DRAW_DIRECT
    } else {
        DRAW_WITH_AGENT
    }
}

const MAX_GOLDENS: usize = 2;
/// How many Scenarios a brief names; `mosim scenario list` has the rest.
const MAX_SCENARIOS: usize = 3;

/// What to compile a brief for.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct BriefRequest {
    pub section: String,
    pub job: String,
    /// `kind:id[@state]` refs the job is about.
    pub targets: Vec<String>,
    /// The user's words.
    pub task: String,
    /// Attachment chips (refs or paths).
    pub attachments: Vec<String>,
    /// Items the user `@`-mentioned (`kind:id`): each is described under the task.
    pub mentions: Vec<String>,
    /// A card's checklist lines.
    pub checklist: Vec<String>,
    /// Directions the work touches (a task's `directions:`): their cards join the job's own and
    /// the brief names their skills.
    #[ts(as = "Option<Vec<String>>", optional)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub directions: Vec<String>,
    /// Recipes the work builds (a task's `recipes:`, `feel/run-attack`): one line each.
    #[ts(as = "Option<Vec<String>>", optional)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub recipes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum BlockKey {
    Core,
    Game,
    Direction,
    Section,
    Target,
    Task,
}

/// One block of the brief.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefBlock {
    pub key: BlockKey,
    pub title: String,
    pub text: String,
    pub tokens: u32,
    /// Part of the stable, cached prefix (system prompt).
    pub cached: bool,
}

/// A compiled brief.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Brief {
    pub section: String,
    pub job: String,
    /// The role that runs it (Settings says which agent CLI fills it).
    pub agent: Role,
    /// The skill the agent loads on demand (`mosim-ui`).
    pub skill: String,
    /// Blocks 1–4, for `--append-system-prompt`.
    pub system: String,
    /// Blocks 5–6, the first user message.
    pub message: String,
    pub blocks: Vec<BriefBlock>,
    pub total_tokens: u32,
}

/// Everything the compiler reads.
pub struct BriefContext<'a> {
    pub project: &'a Project,
    pub index: &'a Index,
    pub registry: &'a Registry,
    pub settings: &'a Settings,
}

fn block(key: BlockKey, title: &str, text: String, cached: bool) -> BriefBlock {
    BriefBlock {
        key,
        title: title.to_owned(),
        tokens: estimate_tokens(&text),
        text,
        cached,
    }
}

/// Compiles the brief for one session.
pub fn compile(cx: &BriefContext<'_>, request: &BriefRequest) -> Result<Brief> {
    let (section, job) = cx.registry.job(&request.section, &request.job)?;
    let filled;
    let request = if request.task.trim().is_empty() && !job.task.is_empty() {
        filled = BriefRequest {
            task: job.task.clone(),
            ..request.clone()
        };
        &filled
    } else {
        request
    };
    let has = |part| job.brief.contains(&part);
    // A job gets what it declares (its own cards when it lists them, else the section's), plus
    // the rules the game added (every agent reads those) and the directions its task touches.
    let mut cards: Vec<String> = job
        .direction
        .clone()
        .unwrap_or_else(|| section.manifest.direction.clone());
    let added = direction::load_cards(cx.project)?
        .into_iter()
        .filter(|c| c.rule && !direction::is_rule(&c.id))
        .map(|c| c.id);
    for d in added.chain(request.directions.iter().cloned()) {
        if !cards.contains(&d) {
            cards.push(d);
        }
    }
    let cards = cards.as_slice();

    if job.lean {
        return Ok(lean(cx, request, job.agent, section.skill_name()));
    }
    let mut core = CORE_BRIEF.trim().to_owned();
    if job.agent == Role::Art {
        core.push_str(draw_way(cx.settings));
    } else if crate::sessions::harness::art_ready(cx.settings) {
        core.push_str(ART_READY);
    }
    let mut blocks = vec![
        block(BlockKey::Core, "How Mosim works", core, true),
        block(BlockKey::Game, "Game", game_card(cx, job.content), true),
    ];
    if !cards.is_empty() {
        blocks.push(block(
            BlockKey::Direction,
            "Direction",
            direction_block(cx, cards)?,
            true,
        ));
    }
    let section_text = format!(
        "# Where this started\nThe user started this from {name} ({about}). Mosim's guess at the job: {job}, {what} Their words below decide what to do. The `{skill}` skill (`{dir}/{skill}/SKILL.md`) has this tab's formats and tools.\n",
        name = section.manifest.name,
        about = section.manifest.description.trim().trim_end_matches('.'),
        job = job.name.to_lowercase(),
        what = lower_first(job.description.trim()),
        skill = section.skill_name(),
        dir = crate::install::SKILLS_DIR,
    );
    blocks.push(block(BlockKey::Section, "Section", section_text, true));

    let target = target_block(cx, request, cards, &has)?;
    if !target.is_empty() {
        blocks.push(block(BlockKey::Target, "Target", target, false));
    }
    let task = task_block(
        request,
        has(BriefPart::Checklist),
        &crate::mention::describe(cx.project, cx.index, &request.mentions)?,
    );
    if !task.is_empty() {
        blocks.push(block(BlockKey::Task, "Task", task, false));
    }

    let join = |cached: bool| {
        blocks
            .iter()
            .filter(|b| b.cached == cached)
            .map(|b| b.text.trim())
            .collect::<Vec<_>>()
            .join("\n\n")
    };
    let system = join(true);
    let message = join(false);
    Ok(Brief {
        section: request.section.clone(),
        job: request.job.clone(),
        agent: job.agent,
        skill: section.skill_name(),
        total_tokens: blocks.iter().map(|b| b.tokens).sum(),
        system,
        message,
        blocks,
    })
}

/// A lean job's brief: the drawing note and the game's name, then the task. The request it
/// follows carries the style and references, so no Direction, section or attachment list.
fn lean(cx: &BriefContext<'_>, request: &BriefRequest, agent: Role, skill: String) -> Brief {
    let system = format!(
        "{}{}\n\n# Game: {}",
        DRAW_BRIEF.trim(),
        if agent == Role::Art {
            draw_way(cx.settings)
        } else {
            ""
        },
        cx.project.config.name
    );
    let task = request.task.trim();
    let message = format!(
        "# Task\n{}",
        if task.is_empty() {
            "(no task text)"
        } else {
            task
        }
    );
    let blocks = vec![
        block(BlockKey::Core, "How Mosim works", system.clone(), true),
        block(BlockKey::Task, "Task", message.clone(), false),
    ];
    Brief {
        section: request.section.clone(),
        job: request.job.clone(),
        agent,
        skill,
        total_tokens: blocks.iter().map(|b| b.tokens).sum(),
        system,
        message,
        blocks,
    }
}

/// The game's name, and for jobs that make game content, what Mosim shows and needs (the
/// one guide: scenes, actors, screens, feel, theme, Scenarios).
fn game_card(cx: &BriefContext<'_>, content: bool) -> String {
    let c = &cx.project.config;
    let mut out = format!(
        "# This game: {} ({})\n`docs/` says what it is, `.mosim/releases/` what's planned.\n",
        c.name,
        c.engine.label()
    );
    if content {
        out.push('\n');
        out.push_str(MAKE_BRIEF.trim());
        out.push('\n');
        if cx.settings.authoring == AuthoringStyle::PluginFirst {
            out.push('\n');
            out.push_str(AUTHORING_PLUGIN_FIRST_BRIEF.trim());
            out.push('\n');
        }
    }
    out
}

/// `Makes a moment…` → `makes a moment…`.
fn lower_first(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |f| {
        f.to_lowercase().collect::<String>() + chars.as_str()
    })
}

/// The user's Direction cards as pointers: each card's title, its first line and where to
/// read it.
fn direction_block(cx: &BriefContext<'_>, cards: &[String]) -> Result<String> {
    let mut out = String::from(
        "# The user's taste\nWhat the user has decided about the look and feel, a card each; a direction's skill has its recipes and latest decisions. A lasting ask (\"always\", \"every\") becomes a line they accept in Direction: `mosim direction learn <card> \"<one short line>\"`.\n",
    );
    let mut any = false;
    for id in cards {
        if let Some(card) = direction::load_card(cx.project, id)? {
            let headline = card
                .body
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with('#'))
                .unwrap_or("")
                .trim_start_matches("- ");
            let _ = write!(out, "- {}: {headline} `{}`", card.title, card.path);
            if card.full.is_some() {
                let _ = write!(out, " (full: `{}`)", card.full_path);
            }
            if !card.rule {
                let _ = write!(
                    out,
                    "; skill `{}`",
                    crate::skills::skill_name(cx.registry, &card.id)
                );
            }
            out.push('\n');
            any = true;
        }
    }
    if !any {
        out.push_str("No cards yet.\n");
    }
    Ok(out)
}

/// Where a rigged character's body and moves are read and checked (doc 19): the agent reads
/// them when it needs them, so the brief stays short.
fn anim_target(target: &ContentRef, out: &mut String) {
    use mosim_project::content::RefKind;
    let (id, name) = match target.kind {
        RefKind::Move => match target.id.split_once('/') {
            Some((c, m)) => (c, Some(m)),
            None => return,
        },
        RefKind::Character => (target.id.as_str(), None),
        _ => return,
    };
    let one = name.map(|m| format!(" {m}")).unwrap_or_default();
    let _ = writeln!(
        out,
        "Read it with `mosim anim body {id}` and `mosim anim moves {id}{one}`; check it with `mosim anim lint {id}{one}`."
    );
}

fn plural(n: usize, one: &str) -> String {
    if n == 1 {
        format!("1 {one}")
    } else {
        format!("{n} {one}s")
    }
}

/// `a`, `a and b`, `a, b and c`.
fn and_list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// What the job is about, said once and in plain sentences: each target that exists with its
/// file and how often it's used, the ones still to make in one line, the Scenarios to keep
/// working as a count with a few names, and the commands that have the rest.
fn target_block(
    cx: &BriefContext<'_>,
    request: &BriefRequest,
    cards: &[String],
    has: &dyn Fn(BriefPart) -> bool,
) -> Result<String> {
    use mosim_project::content::RefKind;
    let mut out = String::new();
    let targets: Vec<ContentRef> = request
        .targets
        .iter()
        .filter_map(|t| t.parse().ok())
        .collect();
    let listed: &[ContentRef] = if has(BriefPart::Target) {
        &targets
    } else {
        &[]
    };
    let mut missing: Vec<String> = Vec::new();
    for target in listed {
        let key = target.key();
        let Some(item) = cx.index.item(&key)? else {
            missing.push(format!("`{target}`"));
            if request.section == "animation" {
                anim_target(target, &mut out);
            }
            continue;
        };
        let mut notes = Vec::new();
        if target.kind == RefKind::Direction
            && let Some(card) = direction::load_card(cx.project, &target.id)?
        {
            notes.push(format!(
                "a short card, under {} words; the full direction is `{}`",
                card.limit, card.full_path
            ));
        }
        if target.kind == RefKind::Ui {
            let states = cx.index.states(&target.id)?;
            if !states.is_empty() {
                notes.push(format!("states {}", states.join(", ")));
            }
        }
        if has(BriefPart::Usages) {
            let n = cx.index.uses(&key)?.len();
            if n > 0 {
                notes.push(format!("used in {}", plural(n, "place")));
            }
        }
        let _ = write!(out, "`{target}` is `{}`", item.path);
        if !notes.is_empty() {
            let _ = write!(out, " ({})", notes.join("; "));
        }
        out.push_str(".\n");
        if target.kind == RefKind::Config {
            let file_id = target.id.split('.').next().unwrap_or(&target.id);
            let _ = writeln!(
                out,
                "Its knobs: `mosim config list {file_id}`; change one with `mosim config set <path> <value>`."
            );
        }
        if request.section == "animation" {
            anim_target(target, &mut out);
        }
        if has(BriefPart::Lint) && target.kind == RefKind::Ui {
            let report = lint::lint_layout(cx.project, &target.id);
            let n = report
                .issues
                .iter()
                .filter(|i| i.severity != Severity::Info)
                .filter(|i| target.state.is_none() || i.state.is_none() || i.state == target.state)
                .count();
            if n > 0 {
                let _ = writeln!(
                    out,
                    "It has {} right now: `mosim lint {}`.",
                    plural(n, "lint issue"),
                    target.id
                );
            }
        }
    }
    if !missing.is_empty() {
        let _ = writeln!(out, "Not made yet: {}.", and_list(&missing));
    }
    if has(BriefPart::Target) {
        recipes_block(cx, request, &targets, &mut out)?;
    }
    scenarios_block(cx, request, &targets, &mut out)?;
    goldens_and_docs(cx, &targets, cards, has, &mut out)?;
    if out.is_empty() {
        return Ok(out);
    }
    Ok(format!("# What it's about\n{out}"))
}

/// The recipes the job builds: the task's own, and those its targets' files name. One line each
/// pointing at the recipe and its board; the brief never pastes a recipe.
fn recipes_block(
    cx: &BriefContext<'_>,
    request: &BriefRequest,
    targets: &[ContentRef],
    out: &mut String,
) -> Result<()> {
    let mut keys: Vec<String> = Vec::new();
    let mut add = |key: &str| {
        if let Ok((card, id)) = recipes::split_key(key) {
            let key = format!("{card}/{id}");
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
    };
    request.recipes.iter().for_each(|k| add(k));
    for target in targets {
        let key = target.key();
        if let Some(item) = cx.index.item(&key)? {
            for usage in cx.index.refs_in(&item.path, Some("recipe"))? {
                if usage.from_ref.as_deref() == Some(key.as_str()) {
                    add(&usage.to_ref);
                }
            }
        }
    }
    for key in keys {
        let Ok(info) = recipes::load(cx.project, &key) else {
            let _ = writeln!(out, "`recipe:{key}` isn't written yet.");
            continue;
        };
        let r = &info.recipe;
        let mut facts = Vec::new();
        if !r.effort.trim().is_empty() {
            facts.push(r.effort.trim().to_owned());
        }
        if !r.steps.is_empty() {
            facts.push(plural(r.steps.len(), "step"));
        }
        let facts = if facts.is_empty() {
            String::new()
        } else {
            format!(", {}", facts.join(", "))
        };
        let _ = writeln!(
            out,
            "`recipe:{key}` is {}{facts}: `{}` (`mosim recipe show {key}`). Start from its board, `mosim board status recipe:{key}`: what the user brought and said for it. `mosim show clip:<file>` has a reference clip's frames.",
            r.name.trim(),
            info.path,
        );
    }
    Ok(())
}

/// The user's examples of right closest to the targets, and how many docs the game has.
fn goldens_and_docs(
    cx: &BriefContext<'_>,
    targets: &[ContentRef],
    cards: &[String],
    has: &dyn Fn(BriefPart) -> bool,
    out: &mut String,
) -> Result<()> {
    if has(BriefPart::Goldens) {
        let goldens = pick_goldens(cx, targets, cards)?;
        if !goldens.is_empty() {
            let named: Vec<String> = goldens
                .into_iter()
                .map(|(golden, path)| {
                    let at = path.map(|p| format!(" (`{p}`)")).unwrap_or_default();
                    let note = golden
                        .note
                        .as_deref()
                        .map(|n| format!(": {n}"))
                        .unwrap_or_default();
                    format!("{}{at}{note}", golden.r#ref)
                })
                .collect();
            let _ = writeln!(
                out,
                "The user's examples of right, worth matching: {}.",
                and_list(&named)
            );
        }
    }
    if has(BriefPart::Docs) {
        let n = crate::docs::list(cx.project)?.len();
        if n > 0 {
            let _ = writeln!(out, "The game has {} in `docs/`.", plural(n, "doc"));
        }
    }
    Ok(())
}

/// The Scenarios (doc 29) whose code reaches the files the job is about: the targets' files
/// and the code using them, and attached paths. A count, a few by name (those that share a word
/// with the targets or the task first), and the commands for the rest.
fn scenarios_block(
    cx: &BriefContext<'_>,
    request: &BriefRequest,
    targets: &[ContentRef],
    out: &mut String,
) -> Result<()> {
    let mut files: Vec<String> = request
        .attachments
        .iter()
        .filter(|a| !a.contains(':'))
        .cloned()
        .collect();
    for t in targets {
        let key = t.key();
        if let Some(item) = cx.index.item(&key)? {
            files.push(item.path);
        }
        files.extend(cx.index.uses(&key)?.into_iter().map(|u| u.path));
    }
    if files.is_empty() {
        return Ok(());
    }
    let reaching = crate::scenarios::reaching(cx.index, &files)?;
    if reaching.is_empty() {
        return Ok(());
    }
    let few = pick_scenarios(&reaching, targets, &request.task);
    let n = reaching.len();
    if n <= MAX_SCENARIOS {
        let _ = writeln!(
            out,
            "{} {} through this code: {} (`?mosim=game&scenario=<id>` starts the game at one).",
            plural(n, "Scenario"),
            if n == 1 { "plays" } else { "play" },
            and_list(&few),
        );
    } else {
        let _ = writeln!(
            out,
            "{n} Scenarios play through this code, like {} (`mosim scenario list` has them all, `?mosim=game&scenario=<id>` starts the game at one).",
            and_list(&few)
        );
    }
    Ok(())
}

/// Up to [`MAX_SCENARIOS`] ids: those whose id or path shares a word with a target or the task
/// first, then the first ones.
fn pick_scenarios(
    reaching: &[(String, String)],
    targets: &[ContentRef],
    task: &str,
) -> Vec<String> {
    let words = |s: &str| -> Vec<String> {
        s.split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.len() > 2)
            .map(str::to_lowercase)
            .collect()
    };
    let mut wanted: Vec<String> = words(task);
    for t in targets {
        wanted.extend(words(&t.id));
    }
    let shares = |(id, path): &(String, String)| {
        words(id)
            .iter()
            .chain(words(path).iter())
            .any(|w| wanted.contains(w))
    };
    let mut picked: Vec<String> = reaching
        .iter()
        .filter(|s| shares(s))
        .map(|(id, _)| format!("`{id}`"))
        .take(MAX_SCENARIOS)
        .collect();
    for (id, _) in reaching {
        if picked.len() >= MAX_SCENARIOS {
            break;
        }
        let named = format!("`{id}`");
        if !picked.contains(&named) {
            picked.push(named);
        }
    }
    picked
}

/// The goldens closest to the targets: same kind first, then same category, then the cards'.
fn pick_goldens(
    cx: &BriefContext<'_>,
    targets: &[ContentRef],
    cards: &[String],
) -> Result<Vec<(direction::Golden, Option<String>)>> {
    let mut pool = direction::load_goldens(cx.project)?;
    for id in cards {
        if let Some(card) = direction::load_card(cx.project, id)? {
            for r in card.goldens {
                if !pool.iter().any(|g| g.r#ref == r) {
                    pool.push(direction::Golden {
                        r#ref: r,
                        note: None,
                        card: Some(id.clone()),
                        added: None,
                    });
                }
            }
        }
    }
    let target_keys: Vec<String> = targets.iter().map(ContentRef::key).collect();
    let mut target_categories = Vec::new();
    for key in &target_keys {
        if let Some(item) = cx.index.item(key)? {
            target_categories.extend(item.category);
        }
    }
    let mut scored = Vec::new();
    for golden in pool {
        let Ok(r) = golden.r#ref.parse::<ContentRef>() else {
            continue;
        };
        if target_keys.contains(&r.key()) {
            continue;
        }
        let item = cx.index.item(&r.key())?;
        let mut score = 0;
        if targets.iter().any(|t| t.kind == r.kind) {
            score += 4;
        }
        if item
            .as_ref()
            .and_then(|i| i.category.as_ref())
            .is_some_and(|c| target_categories.contains(c))
        {
            score += 2;
        }
        if golden.card.as_ref().is_some_and(|c| cards.contains(c)) {
            score += 1;
        }
        if score > 0 {
            scored.push((score, golden, item.map(|i| i.path)));
        }
    }
    scored.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    Ok(scored
        .into_iter()
        .take(MAX_GOLDENS)
        .map(|(_, g, p)| (g, p))
        .collect())
}

/// Empty when there is nothing to say (no words, checklist, attachments or mentions): an idle
/// session where the user types in the terminal.
fn task_block(request: &BriefRequest, with_checklist: bool, mentioned: &str) -> String {
    let task = request.task.trim();
    if task.is_empty()
        && request.attachments.is_empty()
        && request.mentions.is_empty()
        && mentioned.trim().is_empty()
        && (!with_checklist || request.checklist.is_empty())
    {
        return String::new();
    }
    let mut out = String::from("# The task\n");
    if !task.is_empty() {
        out.push_str(task);
        out.push('\n');
    }
    // Targets are listed above already; mentions below.
    let attached: Vec<&str> = request
        .attachments
        .iter()
        .map(String::as_str)
        .filter(|a| {
            !request.targets.iter().any(|t| t == a)
                && !request
                    .mentions
                    .iter()
                    .any(|m| crate::mention::split(m).1 == *a)
        })
        .collect();
    if !attached.is_empty() {
        let _ = writeln!(out, "They attached: {}", attached.join(", "));
    }
    out.push_str(mentioned);
    if with_checklist && !request.checklist.is_empty() {
        out.push_str("The checklist:\n");
        for item in &request.checklist {
            // A task's items come with their box (`[x] …` when done already).
            if item.starts_with("[ ] ") || item.starts_with("[x] ") {
                let _ = writeln!(out, "- {item}");
            } else {
                let _ = writeln!(out, "- [ ] {item}");
            }
        }
    }
    out
}
