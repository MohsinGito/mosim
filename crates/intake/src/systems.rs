//! Routes and digests (doc 15): tables → systems → areas, and what agents read about them.
//!
//! Routing is by tools first (table name stems and the bank's keywords). The `route` job can
//! refine it once per source by writing `routes.json`, which also carries a few words per
//! system ("how it works"). `overrides.json` `system` wins over both.
//!
//! Digests are capped at [`CAP`] tokens: tables, columns, counts and three sample rows, written
//! by tools; anything bigger is queried with `mosim ref`, never read whole.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;

use mosim_engine::util::estimate_tokens;
use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::app::Report;
use crate::bank;
use crate::tables::{self, TableInfo};

/// Most tokens in one digest.
pub const CAP: u32 = 6_000;

/// One system in `routes.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Route {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub areas: Vec<String>,
    #[serde(default)]
    pub tables: Vec<String>,
    /// "How it works", a few sentences (from the route job).
    #[serde(default)]
    pub how: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Routes {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub systems: Vec<Route>,
    /// Doc and page sections → the bank questions each speaks to.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<SectionRoute>,
}

/// One text section in `routes.json`: its digest slug and the bank question ids it answers
/// (none: it speaks to no question, like credits).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SectionRoute {
    pub slug: String,
    #[serde(default)]
    pub questions: Vec<String>,
}

/// Text digests follow `routes.json`'s sections: their questions, and the areas of those
/// questions in place of the keyword guess. Sections it doesn't list keep the guess.
pub fn apply_sections(source: &Path, digests: &mut [crate::sources::Digest]) {
    let Ok(routes) = fsutil::read_json::<Routes>(&routes_path(source)) else {
        return;
    };
    for d in digests.iter_mut().filter(|d| d.is_text()) {
        let Some(r) = routes.sections.iter().find(|r| r.slug == d.slug) else {
            continue;
        };
        let questions: Vec<String> = r
            .questions
            .iter()
            .filter(|q| bank::question(q).is_some())
            .cloned()
            .collect();
        d.areas = bank::AREAS
            .iter()
            .filter(|a| {
                questions
                    .iter()
                    .any(|q| bank::question(q).is_some_and(|b| b.area == a.id))
            })
            .map(|a| a.id.to_owned())
            .collect();
        d.questions = questions;
    }
}

#[must_use]
pub fn routes_path(source: &Path) -> std::path::PathBuf {
    source.join("routes.json")
}

/// `TbGachaPool` → `tb gacha pool`: the words of a table or column name.
fn words(name: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = name.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        let boundary = c == '_'
            || c == '-'
            || c == '.'
            || (c.is_ascii_uppercase()
                && i > 0
                && (chars[i - 1].is_ascii_lowercase()
                    || chars.get(i + 1).is_some_and(char::is_ascii_lowercase)
                        && chars[i - 1].is_ascii_uppercase()));
        if boundary && !cur.is_empty() {
            words.push(std::mem::take(&mut cur).to_ascii_lowercase());
        }
        if c.is_ascii_alphanumeric() {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        words.push(cur.to_ascii_lowercase());
    }
    words
}

/// `TbGachaPool` → `gacha`, `cfg_item_level` → `item`.
fn stem(name: &str) -> String {
    const PREFIX: &[&str] = &[
        "tb", "t", "cfg", "config", "conf", "data", "table", "tbl", "c", "ec",
    ];
    words(name)
        .into_iter()
        .filter(|w| !w.chars().all(|c| c.is_ascii_digit()))
        .find(|w| !PREFIX.contains(&w.as_str()) && w.len() > 1)
        .unwrap_or_else(|| "misc".to_owned())
}

/// Tables grouped into systems by tools: name stems, small groups folded into `misc`.
#[must_use]
pub fn route_by_tools(infos: &[TableInfo]) -> Routes {
    let mut groups: BTreeMap<String, Vec<&TableInfo>> = BTreeMap::new();
    for t in infos.iter().filter(|t| t.kind != "narrative") {
        groups.entry(stem(&t.name)).or_default().push(t);
    }
    let mut systems = Vec::new();
    let mut misc = Vec::new();
    for (id, tables) in groups {
        if tables.len() == 1 && tables[0].rows < 5 {
            misc.extend(tables);
            continue;
        }
        systems.push(route_for(&id, &tables));
    }
    if !misc.is_empty() {
        systems.push(route_for("misc", &misc));
    }
    let narrative: Vec<&TableInfo> = infos.iter().filter(|t| t.kind == "narrative").collect();
    if !narrative.is_empty() {
        let mut r = route_for("story", &narrative);
        r.areas = vec!["story".to_owned()];
        systems.push(r);
    }
    Routes {
        systems,
        sections: Vec::new(),
    }
}

/// Words game tables are named with, per area (singular, as code names them).
const TABLE_WORDS: &[(&str, &[&str])] = &[
    (
        "economy",
        &[
            "item",
            "items",
            "shop",
            "store",
            "currency",
            "coin",
            "gold",
            "gem",
            "diamond",
            "price",
            "cost",
            "reward",
            "award",
            "drop",
            "gacha",
            "summon",
            "lottery",
            "pool",
            "energy",
            "stamina",
            "chest",
            "exchange",
            "market",
            "trade",
            "resource",
            "bag",
            "inventory",
            "craft",
        ],
    ),
    (
        "monetization",
        &[
            "pay",
            "recharge",
            "iap",
            "vip",
            "pass",
            "battlepass",
            "gift",
            "pack",
            "offer",
            "sku",
            "product",
            "privilege",
            "card",
            "goods",
            "first",
            "ad",
            "ads",
            "subscription",
        ],
    ),
    (
        "progression",
        &[
            "level",
            "exp",
            "xp",
            "upgrade",
            "star",
            "rank",
            "chapter",
            "stage",
            "unlock",
            "talent",
            "growth",
            "evolve",
            "breakthrough",
            "tier",
            "achievement",
            "task",
            "quest",
            "mission",
            "daily",
            "season",
        ],
    ),
    (
        "loop",
        &[
            "battle",
            "combat",
            "fight",
            "monster",
            "enemy",
            "boss",
            "skill",
            "hero",
            "mode",
            "dungeon",
            "pvp",
            "arena",
            "guild",
            "match",
            "wave",
            "buff",
            "attr",
            "attribute",
            "damage",
            "weapon",
            "equip",
        ],
    ),
    (
        "story",
        &[
            "dialog", "dialogue", "story", "plot", "npc", "talk", "guide", "tutorial", "chat",
            "avg",
        ],
    ),
    (
        "ui",
        &[
            "ui", "panel", "window", "menu", "popup", "hud", "tip", "tips", "red", "dot",
        ],
    ),
    ("audio", &["sound", "audio", "music", "bgm", "sfx", "voice"]),
    (
        "feel",
        &["effect", "vfx", "fx", "anim", "shake", "camera", "particle"],
    ),
    (
        "look",
        &[
            "skin",
            "avatar",
            "model",
            "color",
            "colour",
            "appearance",
            "dye",
            "costume",
            "fashion",
        ],
    ),
];

/// Areas a system is evidence for, by the words in its tables' names (the system's own stem
/// first; then any word used by at least a quarter of its names).
fn table_areas(id: &str, text: &str) -> Vec<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut out = Vec::new();
    for (area, list) in TABLE_WORDS {
        let hit_id = id.split(['-', '_']).any(|w| list.contains(&w));
        let hits = words.iter().filter(|w| list.contains(w)).count();
        if hit_id || (hits >= 2 && hits * 4 >= words.len().min(40)) {
            out.push((*area).to_owned());
        }
    }
    out
}

fn route_for(id: &str, tables: &[&TableInfo]) -> Route {
    let text: String = tables
        .iter()
        .flat_map(|t| std::iter::once(&t.name).chain(t.columns.iter()))
        .flat_map(|n| words(n))
        .collect::<Vec<_>>()
        .join(" ");
    let mut areas = table_areas(id, &text);
    for a in bank::areas_for(id, &text) {
        if !areas.contains(&a) {
            areas.push(a);
        }
    }
    if areas.is_empty() {
        areas.push("loop".to_owned());
    }
    let mut name = id.replace(['-', '_'], " ");
    if let Some(f) = name.get(..1) {
        name = f.to_uppercase() + &name[1..];
    }
    Route {
        id: id.to_owned(),
        name,
        areas,
        tables: tables.iter().map(|t| t.name.clone()).collect(),
        how: String::new(),
    }
}

/// The routes in force: `routes.json` from the route job when there is one (tables it missed go
/// by tools), with `overrides.json` moves on top.
#[must_use]
pub fn routes(source: &Path, infos: &[TableInfo]) -> Routes {
    let tools = route_by_tools(infos);
    let mut routes: Routes = fsutil::read_json(&routes_path(source)).unwrap_or_default();
    if routes.systems.is_empty() {
        routes = tools;
    } else {
        let known: std::collections::HashSet<String> = routes
            .systems
            .iter()
            .flat_map(|s| s.tables.iter().cloned())
            .collect();
        for t in tools.systems {
            let rest: Vec<String> = t
                .tables
                .iter()
                .filter(|x| !known.contains(*x))
                .cloned()
                .collect();
            if rest.is_empty() {
                continue;
            }
            match routes.systems.iter_mut().find(|s| s.id == t.id) {
                Some(s) => s.tables.extend(rest),
                None => routes.systems.push(Route { tables: rest, ..t }),
            }
        }
        for s in &mut routes.systems {
            s.areas.retain(|a| bank::area(a).is_some());
            if s.name.is_empty() {
                s.name.clone_from(&s.id);
            }
        }
    }
    let ov = tables::overrides(source);
    for (table, system) in &ov.system {
        for s in &mut routes.systems {
            s.tables.retain(|t| t != table);
        }
        match routes.systems.iter_mut().find(|s| &s.id == system) {
            Some(s) => s.tables.push(table.clone()),
            None => routes.systems.push(Route {
                id: system.clone(),
                name: system.clone(),
                areas: bank::areas_for(system, table),
                tables: vec![table.clone()],
                how: String::new(),
            }),
        }
    }
    routes.systems.retain(|s| !s.tables.is_empty());
    routes
}

fn cell(v: &Value) -> String {
    let s = match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    crate::sources::clip(&s.replace('|', "/"), 40)
}

/// The digest for one system, capped.
#[must_use]
pub fn system_digest(
    conn: &rusqlite::Connection,
    source_id: &str,
    route: &Route,
    infos: &[TableInfo],
) -> String {
    let mut out = format!("# {}\n\n", route.name);
    if !route.how.trim().is_empty() {
        let _ = writeln!(out, "{}\n", route.how.trim());
    }
    let tables: Vec<&TableInfo> = route
        .tables
        .iter()
        .filter_map(|t| infos.iter().find(|i| &i.name == t))
        .collect();
    let rows: u64 = tables.iter().map(|t| t.rows).sum();
    let _ = writeln!(
        out,
        "{} tables, {rows} rows. Cite a table as `table:{source_id}/<Table>` with a cell value as the quote. Query more: `mosim ref table <Table>`, `mosim ref sql \"select …\"`.\n",
        tables.len()
    );
    let mut listed_only = Vec::new();
    for t in &tables {
        if estimate_tokens(&out) > CAP - 400 {
            listed_only.push(format!("{} ({} rows)", t.name, t.rows));
            continue;
        }
        let _ = writeln!(out, "## {} · {} rows · {}\n", t.name, t.rows, t.kind);
        let cols: Vec<&String> = t.columns.iter().take(14).collect();
        if t.columns.len() > cols.len() {
            let _ = writeln!(
                out,
                "Columns ({}): {}\n",
                t.columns.len(),
                t.columns.join(", ")
            );
        }
        if let Ok((names, sample)) = tables::sample(conn, &t.name, 3) {
            let idx: Vec<usize> = cols
                .iter()
                .filter_map(|c| names.iter().position(|n| n == *c))
                .collect();
            let _ = writeln!(
                out,
                "| {} |",
                idx.iter()
                    .map(|i| names[*i].as_str())
                    .collect::<Vec<_>>()
                    .join(" | ")
            );
            let _ = writeln!(out, "|{}|", vec!["---"; idx.len()].join("|"));
            for r in &sample {
                let _ = writeln!(
                    out,
                    "| {} |",
                    idx.iter()
                        .map(|i| cell(&r[*i]))
                        .collect::<Vec<_>>()
                        .join(" | ")
                );
            }
            out.push('\n');
        }
    }
    if !listed_only.is_empty() {
        let _ = writeln!(out, "Also (query them): {}", listed_only.join(", "));
    }
    out
}

/// What the media and counts say about one presentation area, written by tools.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn area_digest(
    area: &str,
    label: &str,
    report: &Report,
    summary: &tables::Summary,
    sheets: &[String],
) -> Option<String> {
    let n = |k: &str| report.counts.get(k).copied().unwrap_or(0);
    let mut out = String::new();
    match area {
        "look" => {
            let _ = writeln!(
                out,
                "# Look\n\n{label}. {} sprites, {} textures, {} images in the package.",
                n("sprites"),
                n("textures"),
                n("images")
            );
            if !sheets.is_empty() {
                let _ = writeln!(
                    out,
                    "\nContact sheets (open them to see the art): {}",
                    sheets.join(", ")
                );
            }
        }
        "ui" => {
            if n("ui_prefabs") + n("ui_screens") + n("popups") + n("prefabs") + n("ui_atlases") == 0
            {
                return None;
            }
            let _ = writeln!(
                out,
                "# UI\n\n{} UI prefabs ({} screens and {} popups by name), {} prefabs.",
                n("ui_prefabs"),
                n("ui_screens"),
                n("popups"),
                n("prefabs")
            );
            if n("ui_atlases") > 0 {
                let _ = writeln!(
                    out,
                    "{} UI atlases (sprite frames for buttons and panels).",
                    n("ui_atlases")
                );
            }
        }
        "feel" => {
            if report.clips.is_empty() && n("effects") + n("particle_systems") == 0 {
                return None;
            }
            let _ = writeln!(
                out,
                "# Feel & VFX\n\n{} animation clips ({} UI), {} effects, {} particle systems.\n",
                n("clips"),
                n("ui_clips"),
                n("effects"),
                n("particle_systems")
            );
            let mut clips: Vec<_> = report.clips.iter().collect();
            clips.sort_by(|a, b| a.name.cmp(&b.name));
            // The UI-ish ones first: they are the measurable moments (popups, reveals).
            clips.sort_by_key(|c| {
                let l = c.name.to_ascii_lowercase();
                ![
                    "show", "open", "pop", "close", "hide", "reveal", "reward", "click", "hit",
                ]
                .iter()
                .any(|w| l.contains(w))
            });
            let _ = writeln!(out, "| clip | ms | scale | cite |\n|---|---|---|---|");
            for c in clips.iter().take(120) {
                let _ = writeln!(
                    out,
                    "| {} | {} | {} | {} |",
                    c.name,
                    c.duration,
                    c.curve.as_deref().unwrap_or(""),
                    c.cite
                );
            }
        }
        "audio" => {
            if n("audio") + n("audio_packages") == 0 {
                return None;
            }
            let _ = writeln!(out, "# Audio\n\n{} sounds in the package.", n("audio"));
            for nd in report
                .not_decoded
                .iter()
                .filter(|x| matches!(x.format.as_str(), "bnk" | "wem" | "bank" | "wwise"))
            {
                let _ = writeln!(out, "- {} × {}: {}", nd.files, nd.format, nd.why);
            }
        }
        "story" => {
            let narrative = summary.by_kind.get("narrative").copied().unwrap_or(0);
            if narrative == 0 && summary.text_keys == 0 {
                return None;
            }
            let _ = writeln!(
                out,
                "# Story & text\n\n{narrative} narrative tables, {} English text keys.",
                summary.text_keys
            );
            if let Some(share) = summary.english_share {
                let _ = writeln!(out, "English: {:.0}% of the narrative text.", share * 100.0);
            }
            out.push_str("Narrative is big: query it (`mosim ref find <word>`, `mosim ref sql`), don't read it whole.\n");
        }
        _ => return None,
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(name: &str, cols: &[&str], rows: u64) -> TableInfo {
        TableInfo {
            name: name.to_owned(),
            producer: "generic".to_owned(),
            rows,
            columns: cols.iter().map(|c| (*c).to_owned()).collect(),
            kind: "content".to_owned(),
        }
    }

    #[test]
    fn tables_group_into_systems_with_areas() {
        assert_eq!(stem("TbGachaPool"), "gacha");
        assert_eq!(stem("cfg_item_level"), "item");
        assert_eq!(stem("UIConfig"), "ui");
        let routes = route_by_tools(&[
            info("TbGachaPool", &["id", "cost", "pity"], 10),
            info("TbGachaRate", &["id", "rate"], 30),
            info("TbPlayerLevel", &["level", "exp"], 250),
            info("TbX", &["a"], 1),
        ]);
        let gacha = routes.systems.iter().find(|s| s.id == "gacha").unwrap();
        assert_eq!(gacha.tables.len(), 2);
        assert!(gacha.areas.iter().any(|a| a == "economy"), "{gacha:?}");
        let player = routes.systems.iter().find(|s| s.id == "player").unwrap();
        assert!(
            player.areas.iter().any(|a| a == "progression"),
            "{player:?}"
        );
        assert!(routes.systems.iter().any(|s| s.id == "misc"));
    }
}
