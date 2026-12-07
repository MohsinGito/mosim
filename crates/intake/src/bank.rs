//! The question bank (`sections/design/questions.md`) and the areas it covers.

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The bank as shipped. Ids are stable: cards and answers refer to them.
pub const BANK: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../sections/design/questions.md"
));

/// One bank question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BankQuestion {
    pub id: String,
    pub area: String,
    pub ask: String,
    /// The docs and Direction cards it fills (`docs/economy/currencies.md`).
    pub feeds: Vec<String>,
    /// Asked of the user when no source answers it.
    pub must: bool,
}

/// What Intake knows about an area: where its words come from and what Lock writes.
#[derive(Debug, Clone, Copy)]
pub struct AreaInfo {
    pub id: &'static str,
    pub name: &'static str,
    /// The Lock session that writes it (one session per group).
    pub group: &'static str,
    /// Words that mark a section of a source as evidence for this area.
    pub keywords: &'static [&'static str],
    /// Docs Lock writes, inside `docs/`.
    pub docs: &'static [&'static str],
    /// Direction cards Lock writes.
    pub direction: &'static [&'static str],
}

pub const AREAS: &[AreaInfo] = &[
    AreaInfo {
        id: "loop",
        name: "Core loop & modes",
        group: "game",
        keywords: &[
            "loop",
            "gameplay",
            "core",
            "mode",
            "modes",
            "combat",
            "battle",
            "session",
            "pitch",
            "overview",
            "concept",
            "genre",
            "summary",
            "mechanic",
            "mechanics",
            "player",
            "levels",
        ],
        docs: &["brief.md", "gdd/core-loop.md", "gdd/modes.md"],
        direction: &["pitch"],
    },
    AreaInfo {
        id: "economy",
        name: "Economy",
        group: "economy",
        keywords: &[
            "economy",
            "currency",
            "currencies",
            "gold",
            "gems",
            "coins",
            "energy",
            "stamina",
            "gacha",
            "summon",
            "loot",
            "resources",
            "crafting",
            "items",
            "inventory",
            "rewards",
        ],
        docs: &[
            "economy/currencies.md",
            "economy/sources-sinks.md",
            "economy/items.md",
        ],
        direction: &[],
    },
    AreaInfo {
        id: "progression",
        name: "Progression",
        group: "economy",
        keywords: &[
            "progression",
            "level",
            "xp",
            "experience",
            "unlock",
            "unlocks",
            "upgrade",
            "upgrades",
            "rank",
            "tier",
            "difficulty",
            "curve",
            "prestige",
            "meta",
        ],
        docs: &["gdd/progression.md"],
        direction: &[],
    },
    AreaInfo {
        id: "look",
        name: "Look & art direction",
        group: "presentation",
        keywords: &[
            "art",
            "look",
            "style",
            "visual",
            "visuals",
            "color",
            "colour",
            "colors",
            "colours",
            "palette",
            "aesthetic",
            "mood",
            "illustration",
            "sprites",
        ],
        docs: &["gdd/presentation.md"],
        direction: &["look"],
    },
    AreaInfo {
        id: "ui",
        name: "UI",
        group: "presentation",
        keywords: &[
            "ui",
            "ux",
            "screen",
            "screens",
            "menu",
            "menus",
            "hud",
            "interface",
            "layout",
            "button",
            "buttons",
            "popup",
            "popups",
            "navigation",
            "portrait",
            "landscape",
        ],
        docs: &["gdd/presentation.md", "content/screens.md"],
        direction: &["ui", "responsive"],
    },
    AreaInfo {
        id: "feel",
        name: "Feel & VFX",
        group: "presentation",
        keywords: &[
            "feel",
            "juice",
            "juicy",
            "vfx",
            "effects",
            "animation",
            "animations",
            "feedback",
            "impact",
            "hit",
            "particles",
            "polish",
            "shake",
        ],
        docs: &["gdd/presentation.md"],
        direction: &["feel"],
    },
    AreaInfo {
        id: "audio",
        name: "Audio",
        group: "presentation",
        keywords: &[
            "audio",
            "sound",
            "sounds",
            "music",
            "sfx",
            "voice",
            "soundtrack",
        ],
        docs: &["gdd/presentation.md"],
        direction: &["audio"],
    },
    AreaInfo {
        id: "story",
        name: "Story & world",
        group: "game",
        keywords: &[
            "story",
            "world",
            "lore",
            "narrative",
            "characters",
            "setting",
            "plot",
            "faction",
            "factions",
            "dialogue",
            "writing",
            "tone",
            "hero",
            "heroes",
        ],
        docs: &["world.md"],
        direction: &["writing"],
    },
    AreaInfo {
        id: "monetization",
        name: "Monetization",
        group: "economy",
        keywords: &[
            "monetization",
            "monetisation",
            "iap",
            "purchase",
            "purchases",
            "store",
            "shop",
            "price",
            "prices",
            "ads",
            "advertising",
            "pass",
            "vip",
            "subscription",
            "offers",
            "revenue",
        ],
        docs: &["economy/store.md", "economy/ads.md"],
        direction: &[],
    },
];

/// Lock groups in the order Lock runs them.
pub const GROUPS: &[(&str, &str)] = &[
    ("game", "Game & world"),
    ("economy", "Economy & progression"),
    ("presentation", "Look, UI, feel & audio"),
];

#[must_use]
pub fn area(id: &str) -> Option<&'static AreaInfo> {
    AREAS.iter().find(|a| a.id == id)
}

/// Every bank question, in bank order.
pub fn questions() -> &'static [BankQuestion] {
    static PARSED: OnceLock<Vec<BankQuestion>> = OnceLock::new();
    PARSED.get_or_init(|| parse(BANK))
}

#[must_use]
pub fn question(id: &str) -> Option<&'static BankQuestion> {
    questions().iter().find(|q| q.id == id)
}

/// The questions of one area.
pub fn of_area(area: &str) -> impl Iterator<Item = &'static BankQuestion> {
    questions().iter().filter(move |q| q.area == area)
}

/// Parses the bank's markdown table (`| id | area | ask | feeds | must |`).
#[must_use]
pub fn parse(text: &str) -> Vec<BankQuestion> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim().strip_prefix('|')?.strip_suffix('|')?;
            let cells: Vec<&str> = line.split('|').map(str::trim).collect();
            let [id, area_id, ask, feeds, must] = cells.as_slice() else {
                return None;
            };
            area(area_id)?;
            Some(BankQuestion {
                id: (*id).to_owned(),
                area: (*area_id).to_owned(),
                ask: (*ask).to_owned(),
                feeds: feeds
                    .split(',')
                    .map(str::trim)
                    .filter(|f| !f.is_empty())
                    .map(str::to_owned)
                    .collect(),
                must: *must == "must",
            })
        })
        .collect()
}

/// The areas a piece of text is evidence for: a keyword in its heading, or keywords that are
/// more than a passing mention in its body (two or more, and at least 4 per 1,000 words, so one
/// long general page doesn't claim every area).
#[must_use]
pub fn areas_for(heading: &str, body: &str) -> Vec<String> {
    let words = |text: &str| -> Vec<String> {
        text.split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(str::to_lowercase)
            .collect()
    };
    let head = words(heading);
    let body = words(body);
    AREAS
        .iter()
        .filter(|a| {
            let in_head = head.iter().any(|w| a.keywords.contains(&w.as_str()));
            let hits = body
                .iter()
                .filter(|w| a.keywords.contains(&w.as_str()))
                .count();
            in_head || (hits >= 2 && hits * 1_000 >= body.len() * 4)
        })
        .map(|a| a.id.to_owned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bank_parses_and_ids_are_unique() {
        let qs = questions();
        assert!(qs.len() > 40, "{}", qs.len());
        let mut ids: Vec<_> = qs.iter().map(|q| q.id.as_str()).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), qs.len());
        for a in AREAS {
            assert!(
                of_area(a.id).count() >= 3,
                "area {} has few questions",
                a.id
            );
            assert!(GROUPS.iter().any(|(g, _)| *g == a.group));
        }
        let q = question("econ.cur.1").unwrap();
        assert!(q.must);
        assert_eq!(q.feeds, ["docs/economy/currencies.md"]);
        assert!(qs.iter().filter(|q| q.must).count() <= 14);
    }
}
