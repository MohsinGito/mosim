//! Definitions and references in content files (`.mosim/content/**/*.json`).

use mosim_project::content::{ContentFile, ContentKind};
use serde_json::Value;

use crate::facts::{FileFacts, ItemFact, RefFact, line_of_json_string};
use crate::model::RefSource;

/// Node keys whose string value names a colour token (unless it is a literal like `#fff`).
const COLOR_KEYS: [&str; 5] = ["color", "fill", "stroke", "strokeColor", "tint"];

/// Analyzes one content file. Invalid JSON yields no facts (the schema check reports it).
#[must_use]
pub fn analyze(file: &ContentFile, text: &str) -> FileFacts {
    let mut facts = FileFacts::default();
    if file.kind == ContentKind::Curve {
        // A CSV: the file is the definition.
        if let Some(id) = &file.id {
            let title = text.lines().next().map(str::trim).filter(|h| !h.is_empty());
            facts.items.push(ItemFact {
                kind: "curve",
                id: id.clone(),
                line: Some(1),
                category: None,
                title: title.map(str::to_owned),
            });
        }
        return facts;
    }
    let Ok(json) = serde_json::from_str::<Value>(text) else {
        return facts;
    };
    let mut cx = Cx {
        text,
        facts: &mut facts,
    };
    let id = file.id.clone().unwrap_or_default();
    match file.kind {
        ContentKind::Layout => cx.node_file("ui", &id, &json),
        ContentKind::Component => cx.node_file("component", &id, &json),
        ContentKind::Actor => cx.node_file("actor", &id, &json),
        ContentKind::Scene => cx.node_file("scene", &id, &json),
        ContentKind::States => {
            let names = json
                .as_object()
                .map(|o| o.keys().filter(|k| !k.starts_with('$')).cloned().collect())
                .unwrap_or_default();
            cx.facts.states = Some((id.clone(), names));
        }
        ContentKind::Feel => cx.feel(&id, &json),
        ContentKind::Tokens => cx.tokens(&json),
        ContentKind::Slices => cx.keyed("slice", &json, |cx, from, value| {
            cx.asset_ref(from, value.get("image"));
        }),
        ContentKind::AudioEvents => cx.keyed("sound", &json, |cx, from, value| {
            if let Some(bus) = value.get("bus").and_then(Value::as_str) {
                cx.reference("bus", bus, Some(from));
            }
            for clip in value
                .get("clips")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                cx.asset_ref(from, Some(clip));
            }
        }),
        ContentKind::AudioBuses => cx.keyed("bus", &json, |_, _, _| {}),
        ContentKind::KitColors => cx.tokens(&serde_json::json!({ "color": json })),
        ContentKind::KitTexts => cx.tokens(&serde_json::json!({ "text": json })),
        ContentKind::KitFonts => cx.tokens(&serde_json::json!({ "font": json })),
        ContentKind::Slice => {
            cx.define("slice", &id, None, None);
            cx.asset_ref(&format!("slice:{id}"), json.get("image"));
        }
        ContentKind::Catalog => cx.catalog(&json),
        ContentKind::Flows => cx.flows(&json),
        ContentKind::Character => cx.character(&id, &json),
        ContentKind::Economy => cx.economy(&id, &json),
        ContentKind::Config => cx.config(&id, &json),
        ContentKind::Retention => cx.retention(&id, &json),
        ContentKind::RetentionPlayer => {
            let title = json.get("name").and_then(Value::as_str);
            cx.define("player", &id, None, title);
        }
        ContentKind::Ops => {
            let title = json.get("name").and_then(Value::as_str);
            cx.define("ops", &id, None, title);
        }
        ContentKind::OpsSchema
        | ContentKind::AssetAliases
        | ContentKind::SpriteSheets
        | ContentKind::FeelProfile
        | ContentKind::Curve
        | ContentKind::FeelReference
        | ContentKind::KitSizes
        | ContentKind::Rig => {}
    }
    // A screen, actor, scene or moment may name the recipe it was made from
    // (`"recipe": "feel/run-attack"`).
    let from = match file.kind {
        ContentKind::Layout => format!("ui:{id}"),
        ContentKind::Actor => format!("actor:{id}"),
        ContentKind::Scene => format!("scene:{id}"),
        ContentKind::Feel => format!("moment:{id}"),
        _ => String::new(),
    };
    if let Some(recipe) = json
        .get("recipe")
        .and_then(Value::as_str)
        .filter(|_| !from.is_empty())
    {
        cx.reference("recipe", recipe.trim_start_matches("recipe:"), Some(&from));
    }
    facts
}

/// Analyzes one of the game's own content files (doc 30). It defines what the same file in the
/// content folder would, and also: a screen carries its sample states (`states`), the theme its
/// `slices`, and a file may name the Scenario that shows it in the game (`see`).
#[must_use]
pub fn analyze_owned(file: &ContentFile, text: &str) -> FileFacts {
    let mut facts = analyze(file, text);
    let Ok(json) = serde_json::from_str::<Value>(text) else {
        return facts;
    };
    let mut cx = Cx {
        text,
        facts: &mut facts,
    };
    let id = file.id.clone().unwrap_or_default();
    let from = match file.kind {
        ContentKind::Layout => format!("ui:{id}"),
        ContentKind::Actor => format!("actor:{id}"),
        ContentKind::Feel => format!("moment:{id}"),
        _ => String::new(),
    };
    if let Some(see) = json
        .get("see")
        .and_then(Value::as_str)
        .filter(|_| !from.is_empty())
    {
        cx.reference("scenario", see, Some(&from));
    }
    if file.kind == ContentKind::Tokens
        && let Some(slices) = json.get("slices")
    {
        cx.keyed("slice", slices, |cx, from, value| {
            cx.asset_ref(from, value.get("image"));
        });
    }
    if file.kind == ContentKind::Layout
        && let Some(states) = json.get("states").and_then(Value::as_object)
    {
        cx.facts.states = Some((id, states.keys().cloned().collect()));
    }
    facts
}

struct Cx<'a> {
    text: &'a str,
    facts: &'a mut FileFacts,
}

impl Cx<'_> {
    fn define(
        &mut self,
        kind: &'static str,
        id: &str,
        category: Option<&str>,
        title: Option<&str>,
    ) {
        let line = line_of_json_string(self.text, id).or(Some(1));
        self.facts.items.push(ItemFact {
            kind,
            id: id.to_owned(),
            line,
            category: category.map(str::to_owned),
            title: title.map(str::to_owned),
        });
    }

    fn reference(&mut self, kind: &'static str, id: &str, from: Option<&str>) {
        if id.is_empty() || id.starts_with('@') {
            return;
        }
        self.facts.refs.push(RefFact {
            kind,
            id: id.to_owned(),
            from_ref: from.map(str::to_owned),
            line: line_of_json_string(self.text, id),
            col: None,
            source: RefSource::Content,
            snippet: None,
        });
    }

    fn asset_ref(&mut self, from: &str, value: Option<&Value>) {
        if let Some(path) = value.and_then(Value::as_str) {
            self.reference("asset", path, Some(from));
        }
    }

    /// Layouts, actors, components and scenes: one item plus the refs in its node tree.
    fn node_file(&mut self, kind: &'static str, id: &str, json: &Value) {
        let category = json.get("category").and_then(Value::as_str);
        let title = json
            .get("root")
            .and_then(|r| r.get("name"))
            .and_then(Value::as_str);
        self.define(kind, id, category, title);
        let from = format!("{kind}:{id}");
        if let Some(root) = json.get("root") {
            self.node(&from, root);
        }
    }

    fn node(&mut self, from: &str, node: &Value) {
        let str_of = |key| node.get(key).and_then(Value::as_str);
        if let Some(style) = str_of("style") {
            self.reference("style", style, Some(from));
        }
        if let Some(slice) = str_of("slice") {
            self.reference("slice", slice, Some(from));
        }
        if let Some(actor) = str_of("actor") {
            self.actor_ref(from, actor);
        }
        if let Some(actor) = node
            .get("repeat")
            .and_then(|r| r.get("actor"))
            .and_then(Value::as_str)
        {
            self.actor_ref(from, actor);
        }
        if let Some(image) = str_of("image") {
            self.reference("asset", image, Some(from));
        }
        if let Some(character) = str_of("character") {
            self.reference("character", character, Some(from));
        }
        for key in COLOR_KEYS {
            if let Some(color) = str_of(key).filter(|c| !c.starts_with('#')) {
                self.reference("color", color, Some(from));
            }
        }
        for child in node
            .get("children")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            self.node(from, child);
        }
    }

    fn actor_ref(&mut self, from: &str, actor: &str) {
        match actor.strip_prefix("kit/") {
            Some(component) => self.reference("component", component, Some(from)),
            None => self.reference("actor", actor, Some(from)),
        }
    }

    fn feel(&mut self, id: &str, json: &Value) {
        self.define(
            "moment",
            id,
            Some("feel"),
            json.get("label").and_then(Value::as_str),
        );
        let from = format!("moment:{id}");
        for layer in json
            .get("layers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if layer.get("type").and_then(Value::as_str) != Some("sound") {
                continue;
            }
            let sound = ["sound", "event", "id"]
                .iter()
                .find_map(|k| layer.get(*k).and_then(Value::as_str));
            if let Some(sound) = sound {
                self.reference("sound", sound, Some(&from));
            }
        }
    }

    /// `ui/flows.json`: one `flow` item per entry, referencing each screen it steps through.
    fn flows(&mut self, json: &Value) {
        for (id, flow) in json.as_object().into_iter().flatten() {
            if id.starts_with('$') {
                continue;
            }
            self.define(
                "flow",
                id,
                Some("flow"),
                flow.get("name").and_then(Value::as_str),
            );
            let from = format!("flow:{id}");
            for step in flow
                .get("steps")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let screen = match step {
                    Value::String(s) => s.split('@').next(),
                    other => other.get("ui").and_then(Value::as_str),
                };
                if let Some(screen) = screen {
                    self.reference("ui", screen, Some(&from));
                }
            }
        }
    }

    /// A registered character: the item, its source file and the moments its clip events fire.
    fn character(&mut self, id: &str, json: &Value) {
        let dim = json.get("dim").and_then(Value::as_str);
        self.define(
            "character",
            id,
            dim,
            json.get("name").and_then(Value::as_str),
        );
        let from = format!("character:{id}");
        if dim == Some("rig") {
            // The body lives beside character.json in `.mosim/characters/<id>/`, not in assets.
            self.moves(id, json);
        } else {
            self.asset_ref(&from, json.get("source"));
        }
        for event in json
            .get("clips")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|c| c.get("events").and_then(Value::as_array))
            .flatten()
        {
            if let Some(moment) = event.get("moment").and_then(Value::as_str) {
                self.reference("moment", moment, Some(&from));
            }
        }
    }

    /// Rig characters (doc 19): `move:<id>/<name>` per move, beats' moments and sounds as refs.
    fn moves(&mut self, id: &str, json: &Value) {
        for mv in json
            .get("moves")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(name) = mv.get("name").and_then(Value::as_str) else {
                continue;
            };
            let move_id = format!("{id}/{name}");
            self.facts.items.push(ItemFact {
                kind: "move",
                id: move_id.clone(),
                line: line_of_json_string(self.text, name).or(Some(1)),
                category: mv.get("kind").and_then(Value::as_str).map(str::to_owned),
                title: None,
            });
            let from = format!("move:{move_id}");
            for beat in mv
                .get("beats")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if let Some(moment) = beat.get("moment").and_then(Value::as_str) {
                    self.reference("moment", moment, Some(&from));
                }
                if let Some(sound) = beat.get("sound").and_then(Value::as_str) {
                    self.reference("sound", sound, Some(&from));
                }
            }
        }
    }

    fn tokens(&mut self, json: &Value) {
        for (name, _) in json
            .get("color")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            self.define("color", name, Some("color"), None);
        }
        for (name, _) in json
            .get("font")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            self.define("font", name, Some("font"), None);
        }
        for (name, style) in json
            .get("text")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            self.define("style", name, Some("text"), None);
            let from = format!("style:{name}");
            if let Some(font) = style.get("font").and_then(Value::as_str) {
                self.reference("font", font, Some(&from));
            }
            for key in ["color", "strokeColor"] {
                if let Some(color) = style
                    .get(key)
                    .and_then(Value::as_str)
                    .filter(|c| !c.starts_with('#'))
                {
                    self.reference("color", color, Some(&from));
                }
            }
        }
    }

    /// Files that are a map of `id → definition` (slices, audio events, buses).
    fn keyed(
        &mut self,
        kind: &'static str,
        json: &Value,
        mut each: impl FnMut(&mut Self, &str, &Value),
    ) {
        for (id, value) in json.as_object().into_iter().flatten() {
            if id.starts_with('$') {
                continue;
            }
            let category = value.get("bus").and_then(Value::as_str);
            self.define(kind, id, category, None);
            each(self, &format!("{kind}:{id}"), value);
        }
    }

    /// `economy/<list>.json` (doc 17): currencies, sources, sinks, unlocks and tuning define ids;
    /// sources and sinks name currencies (`gives`/`costs` keys, `currency`) and curves.
    fn economy(&mut self, file: &str, json: &Value) {
        let kind = match file {
            "currencies" => "currency",
            "sources" => "source",
            "sinks" => "sink",
            "unlocks" => "unlock",
            "tuning" => "tune",
            _ => return,
        };
        let rows = json
            .get(file)
            .and_then(Value::as_array)
            .into_iter()
            .flatten();
        let mut seen = std::collections::HashSet::new();
        for row in rows {
            let Some(id) = row.get("id").and_then(Value::as_str) else {
                continue;
            };
            // Rows with the same id add up to one source or sink.
            if seen.insert(id.to_owned()) {
                let category = ["kind", "group", "track"]
                    .iter()
                    .find_map(|k| row.get(*k).and_then(Value::as_str));
                self.define(kind, id, category, row.get("name").and_then(Value::as_str));
            }
            if !matches!(kind, "source" | "sink") {
                continue;
            }
            let from = format!("{kind}:{id}");
            if let Some(currency) = row.get("currency").and_then(Value::as_str) {
                self.reference("currency", currency, Some(&from));
            }
            for map in ["gives", "costs"] {
                for currency in row
                    .get(map)
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                {
                    self.reference("currency", currency.0, Some(&from));
                }
            }
            if let Some(curve) = row.get("curve").and_then(Value::as_str) {
                self.reference("curve", curve, Some(&from));
            }
        }
    }

    /// `config/<id>.json` (doc 18): the file is `config:<id>`, and every path in its values is
    /// `config:<id>.<path>` (list rows by index), so `config.get('player.jump.height')` with a
    /// wrong path shows in the missing-refs check. Knob and file `see`s reference scenarios.
    fn config(&mut self, id: &str, json: &Value) {
        self.define(
            "config",
            id,
            Some("file"),
            json.get("name").and_then(Value::as_str),
        );
        let mut paths = Vec::new();
        if let Some(values) = json.get("values") {
            config_paths(values, id, &mut paths);
        }
        for path in paths {
            self.facts.items.push(ItemFact {
                kind: "config",
                id: path,
                line: None,
                category: Some("path".to_owned()),
                title: None,
            });
        }
        let from = format!("config:{id}");
        if let Some(see) = json.get("see").and_then(Value::as_str) {
            self.reference("scenario", see, Some(&from));
        }
        for (path, knob) in json
            .get("knobs")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            if let Some(see) = knob.get("see").and_then(Value::as_str) {
                let from = format!("config:{id}.{}", path.replace("[*]", ""));
                self.reference("scenario", see, Some(&from));
            }
        }
    }

    /// `retention/<list>.json` (doc 22): steps and levels define ids (a step names its level);
    /// sets name player types.
    fn retention(&mut self, file: &str, json: &Value) {
        let rows = json
            .get(file)
            .and_then(Value::as_array)
            .into_iter()
            .flatten();
        for row in rows {
            let Some(id) = row.get("id").and_then(Value::as_str) else {
                continue;
            };
            match file {
                "steps" => {
                    self.define("step", id, None, row.get("says").and_then(Value::as_str));
                    if let Some(level) = row.get("level").and_then(Value::as_str) {
                        self.reference("level", level, Some(&format!("step:{id}")));
                    }
                }
                "levels" => self.define("level", id, None, row.get("name").and_then(Value::as_str)),
                "sets" => {
                    for player in row
                        .get("mix")
                        .and_then(Value::as_object)
                        .into_iter()
                        .flatten()
                    {
                        self.reference("player", player.0, None);
                    }
                }
                _ => return,
            }
        }
    }

    fn catalog(&mut self, json: &Value) {
        for (key, kind) in [("products", "product"), ("placements", "placement")] {
            match json.get(key) {
                Some(Value::Array(list)) => {
                    for entry in list {
                        if let Some(id) = entry.get("id").and_then(Value::as_str) {
                            let title = entry.get("name").and_then(Value::as_str);
                            let category = entry.get("type").and_then(Value::as_str);
                            self.define(kind, id, category, title);
                        }
                    }
                }
                Some(Value::Object(map)) => {
                    for id in map.keys() {
                        self.define(kind, id, None, None);
                    }
                }
                _ => {}
            }
        }
    }
}

/// Most paths one config file defines; a huge table stops at its first rows.
const MAX_CONFIG_PATHS: usize = 2_000;

/// Every path under a config's values, dotted (`player.jump.height`, `waves.0.count`).
fn config_paths(value: &Value, prefix: &str, out: &mut Vec<String>) {
    let child = |key: String, v: &Value, out: &mut Vec<String>| {
        if out.len() >= MAX_CONFIG_PATHS {
            return;
        }
        let path = format!("{prefix}.{key}");
        out.push(path.clone());
        config_paths(v, &path, out);
    };
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                child(k.clone(), v, out);
            }
        }
        // `[x, y]` vectors and number lists are one value; lists of records go row by row.
        Value::Array(list) if list.iter().any(|v| v.is_object() || v.is_array()) => {
            for (i, v) in list.iter().enumerate() {
                child(i.to_string(), v, out);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_games_own_files_define_the_same_items() {
        let owned = |rel: &str, text: &str| {
            analyze_owned(&mosim_project::classify_owned(rel).unwrap(), text)
        };
        let shop = owned(
            "src/ui/shop.screen.json",
            r#"{ "see": "shop-open", "states": { "default": {}, "broke": {} },
                 "root": { "name": "Shop", "type": "group", "children": [
                   { "name": "Buy", "actor": "button", "style": "title" } ] } }"#,
        );
        assert_eq!(
            (shop.items[0].kind, shop.items[0].id.as_str()),
            ("ui", "shop")
        );
        assert_eq!(
            shop.states,
            Some((
                "shop".to_owned(),
                vec!["default".to_owned(), "broke".to_owned()]
            ))
        );
        let refs: Vec<_> = shop.refs.iter().map(|r| (r.kind, r.id.as_str())).collect();
        assert!(refs.contains(&("actor", "button")), "{refs:?}");
        assert!(refs.contains(&("scenario", "shop-open")), "{refs:?}");

        let feel = owned("src/crit.feel.json", r#"{ "layers": [] }"#);
        assert_eq!(
            (feel.items[0].kind, feel.items[0].id.as_str()),
            ("moment", "crit")
        );

        let theme = owned(
            "src/theme.json",
            r##"{ "color": { "ink": "#111" }, "slices": { "panel": { "image": "ui/panel.png" } } }"##,
        );
        let kinds: Vec<_> = theme.items.iter().map(|i| i.kind).collect();
        assert_eq!(kinds, ["color", "slice"]);
    }

    use mosim_project::classify_content;

    use super::*;

    fn run(path: &str, text: &str) -> FileFacts {
        analyze(&classify_content(path).unwrap(), text)
    }

    #[test]
    fn economy_lists_and_curves() {
        let sources = run(
            "economy/sources.json",
            r#"{ "sources": [
                { "id": "level.complete", "name": "Finish a level", "gives": { "gold": 50, "xp": 120 } },
                { "id": "daily.login", "currency": "gems", "amount": 5 },
                { "id": "daily.login", "currency": "gold", "amount": 10 },
                { "id": "chapter.chest", "curve": "chapter-reward", "currency": "gold" } ] }"#,
        );
        let items: Vec<_> = sources
            .items
            .iter()
            .map(|i| format!("{}:{}", i.kind, i.id))
            .collect();
        assert_eq!(
            items,
            [
                "source:level.complete",
                "source:daily.login",
                "source:chapter.chest"
            ]
        );
        assert_eq!(sources.items[0].title.as_deref(), Some("Finish a level"));
        let refs: Vec<_> = sources
            .refs
            .iter()
            .map(|r| {
                format!(
                    "{} {}:{}",
                    r.from_ref.as_deref().unwrap_or(""),
                    r.kind,
                    r.id
                )
            })
            .collect();
        assert_eq!(
            refs,
            [
                "source:level.complete currency:gold",
                "source:level.complete currency:xp",
                "source:daily.login currency:gems",
                "source:daily.login currency:gold",
                "source:chapter.chest currency:gold",
                "source:chapter.chest curve:chapter-reward"
            ]
        );

        let currencies = run(
            "economy/currencies.json",
            r#"{ "$schema": "x", "currencies": [ { "id": "gold", "name": "Gold", "kind": "soft" } ] }"#,
        );
        assert_eq!(currencies.items[0].kind, "currency");
        assert_eq!(currencies.items[0].category.as_deref(), Some("soft"));
        let tuning = run(
            "economy/tuning.json",
            r#"{ "tuning": [ { "id": "enemy.hp", "value": 100, "group": "Combat" } ] }"#,
        );
        assert_eq!(tuning.items[0].kind, "tune");
        let skus = run("economy/skus.json", r#"{ "skus": [ { "id": "a" } ] }"#);
        assert!(matches!(skus.items.as_slice(), []));

        let curve = run("economy/curves/player-xp.csv", "level,xp\n1,100\n2,180\n");
        assert_eq!(
            (curve.items[0].kind, curve.items[0].id.as_str()),
            ("curve", "player-xp")
        );
        assert_eq!(curve.items[0].title.as_deref(), Some("level,xp"));
    }
}
