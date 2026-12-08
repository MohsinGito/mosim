//! Direction (plan doc 02, part 2): taste cards, goldens and learned-line proposals.
//!
//! Each card has two parts. The short card, `.mosim/direction/<card>.md`, goes whole into every
//! brief that lists it, so it stays under [`CARD_WORDS`]. The full direction,
//! `.mosim/direction/full/<card>.md`, holds the detail; the brief points at it and the agent reads
//! it when its task is about that area. Agents propose lines with
//! `mosim direction learn <card> "<line>"`; a proposal lands in `proposals.json` until the user
//! accepts it, which appends it under the full direction's `## Learned`.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::board;
use crate::error::{Error, Result};
use crate::util::{now_ms, parse_frontmatter, split_frontmatter, today};

/// The built-in cards, in display order.
pub const CARD_IDS: [&str; 11] = [
    "pitch",
    "look",
    "ui",
    "feel",
    "vfx",
    "animation",
    "audio",
    "writing",
    "code",
    "responsive",
    "done",
];

/// Built-in cards that say how the game is made, not how it looks or feels: short cards briefs
/// read, with no skill and no recipes. A card a game adds is a rule when its frontmatter says
/// `rule: true`; every other card is a direction.
pub const RULE_IDS: [&str; 4] = ["pitch", "code", "responsive", "done"];

/// Whether a card is a built-in rule (see [`RULE_IDS`]).
#[must_use]
pub fn is_rule(id: &str) -> bool {
    RULE_IDS.contains(&id)
}

/// A short card should stay under this many words (about 150 tokens): it goes into every brief.
pub const CARD_WORDS: u32 = 100;

const LEARNED_HEADING: &str = "## Learned";

/// One taste card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DirectionCard {
    pub id: String,
    pub title: String,
    /// The line that makes an agent load this direction's skill (`skill:` in the frontmatter),
    /// written by the direction's agent. `None` until one is.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill: Option<String>,
    /// A rule card (Pitch, Code, Responsive, Done, or one the game added with `rule: true`), not a
    /// direction: no skill, no recipes.
    pub rule: bool,
    /// Golden refs listed on the card itself.
    pub goldens: Vec<String>,
    pub updated: Option<String>,
    /// The whole file, frontmatter included, for editing.
    pub text: String,
    /// The markdown after the frontmatter; what agents get in their brief.
    pub body: String,
    /// Learned lines, from the full direction (and older ones still on the card).
    pub learned: Vec<String>,
    /// Words in the short card, against `limit`.
    pub words: u32,
    pub limit: u32,
    pub builtin: bool,
    pub path: String,
    /// The full direction's markdown, when written.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full: Option<String>,
    /// Where the full direction lives (or will).
    pub full_path: String,
}

#[derive(Debug, Default, Deserialize)]
struct CardFrontmatter {
    #[serde(default)]
    skill: Option<String>,
    #[serde(default)]
    goldens: Vec<String>,
    #[serde(default)]
    updated: Option<serde_norway::Value>,
    /// A rule the game added (`rule: true`): every agent reads it.
    #[serde(default)]
    rule: bool,
}

/// A learned line waiting for the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Proposal {
    pub id: String,
    pub card: String,
    pub text: String,
    /// Where it came from: a session, the dock, a card.
    pub source: String,
    pub created: String,
}

/// A starred item: the game's example of "this is right".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Golden {
    pub r#ref: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub card: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub added: Option<String>,
}

/// A question an agent put on a recipe's board, not answered yet. The answer is tapped on the
/// board, or on its direction's page (the same board item).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OpenQuestion {
    /// `<card>/<id>` of the recipe.
    pub recipe: String,
    pub direction: String,
    /// The board key (`recipe:<card>/<id>`).
    pub board: String,
    pub item: board::Item,
}

/// One thing the user brought (`brought.json`): a clip, a picture, a link, a note. Mosim adds it;
/// the sorter session fills in where it went and what it did with it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct Brought {
    pub id: String,
    /// `clip`, `picture`, `link`, `note` or `file`.
    pub kind: String,
    pub title: String,
    /// Its file, from the game folder (`.mosim/direction/brought/<id>.mp4`), or where it stays
    /// on this machine.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// A link, or the note's words.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// The direction it went to, once sorted.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    /// The recipe it went to (`feel/run-attack`), once sorted.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipe: Option<String>,
    /// What Mosim did with it, in a line.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub when: String,
}

/// Everything the Directions tab shows: the cards (directions and rules), each direction's
/// recipes with what the game made from them, the questions waiting on recipe boards, the
/// learned lines waiting, the goldens, and what the user brought. The direction skills and
/// `mosim recipe list` read the same files.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DirectionState {
    pub cards: Vec<DirectionCard>,
    pub proposals: Vec<Proposal>,
    pub goldens: Vec<Golden>,
    pub recipes: Vec<crate::recipes::RecipeState>,
    pub unreadable: Vec<crate::recipes::Unreadable>,
    pub questions: Vec<OpenQuestion>,
    pub brought: Vec<Brought>,
    /// Each direction's skill as agents get it, so the user reads exactly that.
    pub skills: Vec<DirectionSkill>,
}

/// One direction's skill (`direction-<card>`, or its part of its tab's skill), written the way
/// Mosim writes it each session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DirectionSkill {
    pub card: String,
    pub name: String,
    pub text: String,
}

/// What `learn` did with a line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "status", rename_all = "lowercase")]
#[ts(export)]
pub enum LearnOutcome {
    Proposed { proposal: Proposal },
    Accepted { card: String, line: String },
}

fn card_path(project: &Project, id: &str) -> PathBuf {
    project.direction_dir().join(format!("{id}.md"))
}

fn full_path(project: &Project, id: &str) -> PathBuf {
    project
        .direction_dir()
        .join("full")
        .join(format!("{id}.md"))
}

fn proposals_path(project: &Project) -> PathBuf {
    project.direction_dir().join("proposals.json")
}

fn goldens_path(project: &Project) -> PathBuf {
    project.direction_dir().join("goldens.json")
}

/// `brought.json`: what the user brought, newest last.
fn brought_path(project: &Project) -> PathBuf {
    project.direction_dir().join("brought.json")
}

/// Where what the user brought is kept (`.mosim/direction/brought/`).
#[must_use]
pub fn brought_dir(project: &Project) -> PathBuf {
    project.direction_dir().join("brought")
}

/// What the user brought, as `brought.json` lists it (empty when there's none or it can't be
/// read).
#[must_use]
pub fn load_brought(project: &Project) -> Vec<Brought> {
    fsutil::read_json(&brought_path(project)).unwrap_or_default()
}

/// Kinds of file that are clips: they stay on this machine (`.mosim/local/brought/`), and the
/// recipes keep the few frames they were measured from.
const CLIPS: [&str; 4] = ["mp4", "mov", "webm", "m4v"];
const PICTURES: [&str; 5] = ["png", "jpg", "jpeg", "webp", "gif"];

fn ext_of(name: &str) -> String {
    std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn new_brought_id() -> String {
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    format!(
        "b{:x}{:02x}",
        now_ms(),
        COUNTER.fetch_add(1, Ordering::Relaxed) % 256
    )
}

/// Where a file the user drops on Bring anything is saved: a clip under `.mosim/local/brought/`
/// (big, it stays on this machine), anything else under `.mosim/direction/brought/`. Named by a
/// fresh id and the file's own name.
pub fn brought_file(project: &Project, name: &str) -> Result<PathBuf> {
    let base = std::path::Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let safe: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let safe = safe.trim_matches(|c| c == '-' || c == '.');
    if safe.is_empty() {
        return Err(Error::Invalid(format!("can't save a file named {name:?}")));
    }
    let dir = if CLIPS.contains(&ext_of(safe).as_str()) {
        project.local_dir().join("brought")
    } else {
        brought_dir(project)
    };
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    Ok(dir.join(format!("{}-{safe}", new_brought_id())))
}

/// Adds what the user brought (files already saved, from the game folder, and their words) to
/// `brought.json`; returns the new entries. Words that are a link are a link; other words are a
/// note.
pub fn bring(project: &Project, words: Option<&str>, files: &[String]) -> Result<Vec<Brought>> {
    let when = today();
    let mut items: Vec<Brought> = files
        .iter()
        .map(|file| {
            let ext = ext_of(file);
            let kind = if CLIPS.contains(&ext.as_str()) {
                "clip"
            } else if PICTURES.contains(&ext.as_str()) {
                "picture"
            } else {
                "file"
            };
            let name = file.rsplit('/').next().unwrap_or(file);
            Brought {
                id: new_brought_id(),
                kind: kind.to_owned(),
                // `b…-run-attack.mp4` → `run-attack.mp4`.
                title: name.split_once('-').map_or(name, |(_, n)| n).to_owned(),
                file: Some(file.clone()),
                when: when.clone(),
                ..Brought::default()
            }
        })
        .collect();
    if let Some(words) = words.map(str::trim).filter(|w| !w.is_empty()) {
        let link = words.starts_with("http://") || words.starts_with("https://");
        let title: String = words.chars().take(60).collect();
        items.push(Brought {
            id: new_brought_id(),
            kind: if link { "link" } else { "note" }.to_owned(),
            title,
            text: Some(words.to_owned()),
            when,
            ..Brought::default()
        });
    }
    if items.is_empty() {
        return Err(Error::Invalid("nothing was brought".into()));
    }
    let mut all = load_brought(project);
    all.extend(items.iter().cloned());
    fsutil::write_json(&brought_path(project), &all)?;
    Ok(items)
}

/// What the sorter session (`game.direction`) is told about what the user just brought: each
/// thing with where it is and how to look inside it. `recipe` is the recipe it was brought for,
/// when it was dropped on one.
#[must_use]
pub fn bring_task(items: &[Brought]) -> String {
    let mut out = String::from(
        "The user brought these in the ask box on Directions or Design. Look at each one, decide \
         which direction it belongs to (or Design's docs, when it's about what the game is), and work \
         it into that direction's recipes (`recipes.md` in the `mosim-game` skill). Put it on the \
         board of the recipe it belongs to, with a line on what you did with it. When you can't \
         tell where it goes, or it goes against an earlier decision, ask with a question on that \
         board. Then fill in its `direction`, `recipe` and `note` in `.mosim/direction/brought.json`.\n",
    );
    for b in items {
        let _ = write!(out, "\n- `{}` {}: {}", b.id, b.kind, b.title);
        if let Some(f) = &b.file {
            let _ = write!(out, " · `{f}`");
            if b.kind == "clip" {
                let _ = write!(out, " (look inside with `mosim show clip:{f}`)");
            }
        }
        if let Some(t) = b.text.as_deref().filter(|t| *t != b.title) {
            let _ = write!(out, " · \"{t}\"");
        }
    }
    out
}

fn validate_card_id(id: &str) -> Result<()> {
    if mosim_project::content::is_valid_id(id) && !id.contains('.') {
        Ok(())
    } else {
        Err(Error::Invalid(format!("invalid card id {id:?}")))
    }
}

/// Words in a card body (what the word limit counts), headings included; bare marks like `-` and
/// `#` are not words. `cardWords` in the web app counts the same way.
#[must_use]
pub fn count_words(body: &str) -> u32 {
    let words = body
        .split_whitespace()
        .filter(|w| w.chars().any(char::is_alphanumeric))
        .count();
    u32::try_from(words).unwrap_or(u32::MAX)
}

/// Parses a card file. `full_path` and `full` are filled in by [`load_card`].
#[must_use]
pub fn parse_card(id: &str, text: &str, path: String) -> DirectionCard {
    let (fm, body) = parse_frontmatter::<CardFrontmatter>(text)
        .unwrap_or_else(|_| (CardFrontmatter::default(), split_frontmatter(text).1));
    let title = body
        .lines()
        .find_map(|l| l.strip_prefix("# "))
        .map_or_else(|| title_case(id), |t| t.trim().to_owned());
    let updated = fm.updated.and_then(|v| match v {
        serde_norway::Value::String(s) => Some(s),
        other => serde_norway::to_string(&other)
            .ok()
            .map(|s| s.trim().to_owned()),
    });
    DirectionCard {
        id: id.to_owned(),
        title,
        skill: fm
            .skill
            .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|s| !s.is_empty()),
        rule: is_rule(id) || fm.rule,
        goldens: fm.goldens,
        updated,
        learned: learned_lines(body),
        words: count_words(body),
        limit: CARD_WORDS,
        builtin: CARD_IDS.contains(&id),
        body: body.to_owned(),
        text: text.to_owned(),
        path,
        full: None,
        full_path: String::new(),
    }
}

fn title_case(id: &str) -> String {
    let mut chars = id.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

fn learned_lines(body: &str) -> Vec<String> {
    let Some(start) = body.find(LEARNED_HEADING) else {
        return Vec::new();
    };
    body[start + LEARNED_HEADING.len()..]
        .lines()
        .take_while(|l| !l.starts_with("## "))
        .filter_map(|l| l.trim().strip_prefix("- "))
        .map(str::to_owned)
        .collect()
}

/// All cards: built-ins in order (when present), then the game's own, alphabetically.
pub fn load_cards(project: &Project) -> Result<Vec<DirectionCard>> {
    let dir = project.direction_dir();
    let mut extra = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".md")) else {
                continue;
            };
            if !CARD_IDS.contains(&id) {
                extra.push(id.to_owned());
            }
        }
    }
    extra.sort();
    let mut cards = Vec::new();
    for id in CARD_IDS.iter().map(|s| (*s).to_owned()).chain(extra) {
        if let Some(card) = load_card(project, &id)? {
            cards.push(card);
        }
    }
    Ok(cards)
}

pub fn load_card(project: &Project, id: &str) -> Result<Option<DirectionCard>> {
    let path = card_path(project, id);
    if !path.is_file() {
        return Ok(None);
    }
    let text = fsutil::read_to_string(&path)?;
    let rel = project.relative(&path).unwrap_or_default();
    Ok(Some(with_full(project, parse_card(id, &text, rel))?))
}

/// Adds the full direction (and its learned lines) to a parsed card.
fn with_full(project: &Project, mut card: DirectionCard) -> Result<DirectionCard> {
    let path = full_path(project, &card.id);
    card.full_path = project.relative(&path).unwrap_or_default();
    if path.is_file() {
        let full = fsutil::read_to_string(&path)?;
        card.learned.extend(learned_lines(&full));
        card.full = Some(full);
    }
    Ok(card)
}

/// Saves a card's full direction (plain markdown, no limit).
pub fn save_full(project: &Project, id: &str, text: &str) -> Result<DirectionCard> {
    validate_card_id(id)?;
    if !card_path(project, id).is_file() {
        return Err(Error::NotFound(format!("card {id}")));
    }
    let text = if text.ends_with('\n') {
        text.to_owned()
    } else {
        format!("{text}\n")
    };
    fsutil::write_atomic(&full_path(project, id), text.as_bytes())?;
    load_card(project, id)?.ok_or_else(|| Error::NotFound(format!("card {id}")))
}

/// Saves a card's full text (frontmatter included), stamping `updated` with today's date.
pub fn save_card(project: &Project, id: &str, text: &str) -> Result<DirectionCard> {
    save_card_with_full(project, id, text, None)
}

/// Saves a card and, when given, its full direction (`full/<card>.md`) with it.
pub fn save_card_with_full(
    project: &Project,
    id: &str,
    text: &str,
    full: Option<&str>,
) -> Result<DirectionCard> {
    validate_card_id(id)?;
    if let Some(full) = full {
        fsutil::write_atomic(&full_path(project, id), full.as_bytes())?;
    }
    if let (Some(yaml), _) = split_frontmatter(text) {
        serde_norway::from_str::<serde_norway::Value>(yaml)
            .map_err(|e| Error::Invalid(format!("card frontmatter: {e}")))?;
    }
    let text = stamp_updated(text, id);
    let path = card_path(project, id);
    fsutil::write_atomic(&path, text.as_bytes())?;
    with_full(
        project,
        parse_card(id, &text, project.relative(&path).unwrap_or_default()),
    )
}

fn stamp_updated(text: &str, id: &str) -> String {
    let date = today();
    match split_frontmatter(text) {
        (Some(yaml), body) => {
            let mut lines: Vec<String> = yaml
                .lines()
                .filter(|l| !l.starts_with("updated:"))
                .map(str::to_owned)
                .collect();
            lines.push(format!("updated: {date}"));
            format!("---\n{}\n---\n{body}", lines.join("\n"))
        }
        (None, body) => format!("---\ncard: {id}\nupdated: {date}\n---\n{body}"),
    }
}

/// Appends `line` under the full direction's `## Learned` heading (both created if missing), so
/// the short card keeps to its word limit.
fn append_learned(project: &Project, card: &str, line: &str) -> Result<()> {
    if !card_path(project, card).is_file() {
        save_card(
            project,
            card,
            &format!("---\ncard: {card}\n---\n# {}\n", title_case(card)),
        )?;
    }
    let path = full_path(project, card);
    let text = if path.is_file() {
        fsutil::read_to_string(&path)?
    } else {
        format!("# {}\n", title_case(card))
    };
    let entry = format!("- {line}");
    let updated = match text.find(LEARNED_HEADING) {
        Some(start) => {
            let after = start + LEARNED_HEADING.len();
            let rest = &text[after..];
            let end = rest.find("\n## ").map_or(text.len(), |i| after + i);
            let (head, tail) = text.split_at(end);
            format!(
                "{}\n{entry}\n{}",
                head.trim_end(),
                tail.trim_start_matches('\n')
            )
        }
        None => format!("{}\n\n{LEARNED_HEADING}\n{entry}\n", text.trim_end()),
    };
    save_full(project, card, &updated).map(|_| ())
}

pub fn load_proposals(project: &Project) -> Result<Vec<Proposal>> {
    let path = proposals_path(project);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    Ok(fsutil::read_json(&path)?)
}

fn save_proposals(project: &Project, proposals: &[Proposal]) -> Result<()> {
    Ok(fsutil::write_json(&proposals_path(project), proposals)?)
}

fn new_proposal_id() -> String {
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    format!(
        "p{:x}{:02x}",
        now_ms(),
        COUNTER.fetch_add(1, Ordering::Relaxed) % 256
    )
}

/// `mosim direction learn <card> "<line>"`: proposes a learned line, or writes it straight in
/// when `auto_accept` (the user's own words asked for a general change).
pub fn learn(
    project: &Project,
    card: &str,
    text: &str,
    source: &str,
    auto_accept: bool,
) -> Result<LearnOutcome> {
    validate_card_id(card)?;
    let line = text.trim().trim_start_matches("- ").trim();
    if line.is_empty() {
        return Err(Error::Invalid("learned line is empty".into()));
    }
    if line.contains('\n') {
        return Err(Error::Invalid("a learned line is one line".into()));
    }
    let stamped = format!("{line} (from {source}, {})", today());
    if auto_accept {
        append_learned(project, card, &stamped)?;
        return Ok(LearnOutcome::Accepted {
            card: card.to_owned(),
            line: stamped,
        });
    }
    let proposal = Proposal {
        id: new_proposal_id(),
        card: card.to_owned(),
        text: line.to_owned(),
        source: source.to_owned(),
        created: today(),
    };
    let mut proposals = load_proposals(project)?;
    proposals.push(proposal.clone());
    save_proposals(project, &proposals)?;
    Ok(LearnOutcome::Proposed { proposal })
}

fn take_proposal(project: &Project, id: &str) -> Result<Proposal> {
    let mut proposals = load_proposals(project)?;
    let index = proposals
        .iter()
        .position(|p| p.id == id)
        .ok_or_else(|| Error::NotFound(format!("proposal {id}")))?;
    let proposal = proposals.remove(index);
    save_proposals(project, &proposals)?;
    Ok(proposal)
}

/// Accepts a proposal: its line goes under the full direction's `## Learned`.
pub fn accept(project: &Project, id: &str) -> Result<Proposal> {
    let proposal = take_proposal(project, id)?;
    let line = format!(
        "{} (from {}, {})",
        proposal.text, proposal.source, proposal.created
    );
    append_learned(project, &proposal.card, &line)?;
    Ok(proposal)
}

/// Rejects a proposal.
pub fn reject(project: &Project, id: &str) -> Result<Proposal> {
    take_proposal(project, id)
}

pub fn load_goldens(project: &Project) -> Result<Vec<Golden>> {
    let path = goldens_path(project);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    Ok(fsutil::read_json(&path)?)
}

pub fn remove_golden(project: &Project, reference: &str) -> Result<Vec<Golden>> {
    let mut goldens = load_goldens(project)?;
    goldens.retain(|g| g.r#ref != reference);
    fsutil::write_json(&goldens_path(project), &goldens)?;
    Ok(goldens)
}

/// The Directions tab's data. `index` says where each recipe is used.
pub fn state(project: &Project, index: &mosim_index::Index) -> Result<DirectionState> {
    let (recipes, unreadable) = crate::recipes::states(project, index, None)?;
    let questions = recipes
        .iter()
        .flat_map(|r| open_questions(project, &r.info.key))
        .collect();
    let cards = load_cards(project)?;
    let registry = crate::sections::Registry::load(project);
    let skills = cards
        .iter()
        .filter(|c| !c.rule)
        .map(|card| {
            let own: Vec<_> = recipes
                .iter()
                .map(|r| &r.info)
                .filter(|i| i.recipe.direction == card.id)
                .collect();
            // A direction its tab carries shows only its own part of that skill.
            let text = if crate::skills::home(&registry, &card.id).is_some() {
                crate::skills::tab_part(card, &own)
            } else {
                crate::skills::direction_skill(card, &own)
            };
            DirectionSkill {
                card: card.id.clone(),
                name: crate::skills::skill_name(&registry, &card.id),
                text,
            }
        })
        .collect();
    Ok(DirectionState {
        cards,
        proposals: load_proposals(project)?,
        goldens: load_goldens(project)?,
        recipes,
        unreadable,
        questions,
        brought: load_brought(project),
        skills,
    })
}

/// The questions on a recipe's board no one has answered yet.
fn open_questions(project: &Project, key: &str) -> Vec<OpenQuestion> {
    let Ok(dir) = crate::recipes::board_dir(project, key) else {
        return Vec::new();
    };
    let (direction, _) = crate::recipes::split_key(key).unwrap_or_default();
    board::load(project.root(), &dir)
        .items
        .into_iter()
        .filter(|i| i.kind == board::ItemType::Question && i.answer.is_none())
        .map(|item| OpenQuestion {
            recipe: key.to_owned(),
            direction: direction.to_owned(),
            board: format!("{}{key}", crate::recipes::PREFIX),
            item,
        })
        .collect()
}

/// Writes the default card for every built-in card the project doesn't have yet.
pub fn ensure_default_cards(project: &Project) -> Result<Vec<String>> {
    let mut written = Vec::new();
    for (id, body) in DEFAULT_CARDS {
        let path = card_path(project, id);
        if path.exists() {
            continue;
        }
        let text = format!(
            "---\ncard: {id}\ngoldens: []\nupdated: {}\n---\n{body}",
            today()
        );
        fsutil::write_atomic(&path, text.as_bytes())?;
        written.push((*id).to_owned());
    }
    Ok(written)
}

/// Starter cards: prompts for the user (or the interview) to replace, kept well under the limit.
const DEFAULT_CARDS: &[(&str, &str)] = &[
    (
        "pitch",
        "# Pitch\n\nOne paragraph: what the player does and why it feels good.\n\n- Audience:\n- Platforms:\n- Pillars: three words that decide every trade-off.\n",
    ),
    (
        "look",
        "# Look\n\nThe look in one line.\n\n- Palette roles (outline, light, accent):\n- Shapes and outlines:\n- Avoid:\n",
    ),
    (
        "ui",
        "# UI\n\n- Panel style:\n- One idea per popup; the reward is the biggest thing on it.\n- Icons over words when the meaning is obvious; numbers always big.\n\n## Learned\n",
    ),
    (
        "feel",
        "# Feel\n\n- Juice level (calm, lively, loud):\n- Motion style:\n- Moments that always get feedback:\n",
    ),
    (
        "vfx",
        "# VFX\n\n- Effect style (drawn, painted, glowing):\n- How big the biggest moment gets:\n- Avoid:\n",
    ),
    (
        "animation",
        "# Animation\n\n- Motion style (snappy, floaty, weighty):\n- Anticipation and follow-through:\n- Avoid:\n",
    ),
    (
        "audio",
        "# Audio\n\n- Mood and instrument palette:\n- Loudness: UI quiet, rewards bright.\n- Moments that always have a sound:\n",
    ),
    (
        "writing",
        "# Writing\n\n- Tone:\n- Button words: verbs, two words at most.\n- Length limits: titles one line, body two.\n",
    ),
    (
        "code",
        "# Code\n\n- Where things go:\n- How state flows:\n- Tests: what every feature ships with.\n",
    ),
    (
        "responsive",
        "# Responsive\n\n- Target devices and orientation:\n- Text never below its token minimum.\n- Full screens respect the safe area.\n",
    ),
    (
        "done",
        "# Done\n\nEvery feature ships with:\n\n- `default` and `long` states for each new screen\n- A sound and a feel for each new moment\n- A first-time hint when the feature isn't obvious\n",
    ),
];

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (dir, project)
    }

    #[test]
    fn a_card_marked_rule_is_a_rule() {
        let added = parse_card("naming", "---\nrule: true\n---\n# Naming\n", String::new());
        assert!(added.rule);
        assert_eq!(added.title, "Naming");
        assert!(!parse_card("levels", "# Levels\n", String::new()).rule);
        assert!(parse_card("code", "# Code\n", String::new()).rule);
    }

    #[test]
    fn learn_propose_accept_and_reject() {
        let (_dir, project) = project();
        ensure_default_cards(&project).unwrap();
        let LearnOutcome::Proposed { proposal } =
            learn(&project, "ui", "Reward icons at least 96 px", "dock", false).unwrap()
        else {
            panic!("expected a proposal");
        };
        let other = learn(&project, "ui", "No grey", "dock", false).unwrap();
        assert_eq!(load_proposals(&project).unwrap().len(), 2);

        accept(&project, &proposal.id).unwrap();
        let card = load_card(&project, "ui").unwrap().unwrap();
        assert_eq!(card.learned.len(), 1);
        assert!(card.learned[0].starts_with("Reward icons at least 96 px (from dock,"));

        let LearnOutcome::Proposed { proposal: other } = other else {
            panic!()
        };
        reject(&project, &other.id).unwrap();
        assert_eq!(load_proposals(&project).unwrap().len(), 0);
        assert!(accept(&project, "nope").is_err());

        let outcome = learn(&project, "feel", "Shake under 6 px", "user", true).unwrap();
        assert!(matches!(outcome, LearnOutcome::Accepted { .. }));
        assert_eq!(
            load_card(&project, "feel").unwrap().unwrap().learned.len(),
            1
        );
        assert!(learn(&project, "ui", "  ", "x", false).is_err());
        assert!(learn(&project, "../x", "a", "x", false).is_err());
    }

    #[test]
    fn what_the_user_brings_is_listed_and_handed_to_the_sorter() {
        let (_dir, project) = project();
        let clip = brought_file(&project, "Run Attack.mp4").unwrap();
        assert!(clip.starts_with(project.local_dir().join("brought")));
        let pic = brought_file(&project, "shop.png").unwrap();
        assert!(pic.starts_with(brought_dir(&project)));
        let rel = project.relative(&clip).unwrap();
        let items = bring(
            &project,
            Some("No shake in fights"),
            std::slice::from_ref(&rel),
        )
        .unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].kind, "clip");
        assert_eq!(items[0].title, "run-attack.mp4");
        assert_eq!(items[1].kind, "note");
        assert_eq!(load_brought(&project).len(), 2);
        let task = bring_task(&items);
        assert!(task.contains(&format!("mosim show clip:{rel}")));
        assert!(bring(&project, Some("  "), &[]).is_err());
    }
}
