/**
 * The content bundle: a game's content files in one object. They are either the game's own
 * files anywhere in its source (doc 30: `<id>.screen.json`, `<id>.actor.json`, `<id>.feel.json`,
 * `theme.json`), named by their path from the game's root (`/src/ui/shop.screen.json`), or, in a
 * game on `@mosim/runtime`, everything under `.mosim/content/` (doc 03), named by its path in
 * that folder (`ui/shop.layout.json`). Live edits and hot reload replace parts of it in place.
 */
import type { Json, JsonObject } from "./json";
import { num, obj, str } from "./json";

/**
 * The content format this runtime reads (doc 25 C4): a file at another version is not used.
 */
export const CONTENT_VERSION = 1;

/** Why a content file can't be used at this version, if it can't (missing `version` is 1). */
export function versionProblem(rel: string, json: Json | undefined): string | undefined {
  const v = obj(json)?.version;
  if (v === undefined) return undefined;
  if (v === CONTENT_VERSION) return undefined;
  return typeof v === "number" && v > CONTENT_VERSION
    ? `${rel} is content v${v}, newer than this game reads (v${CONTENT_VERSION}): update its content loader or runtime`
    : `${rel} is content v${String(v)}; it needs v${CONTENT_VERSION}`;
}

export interface Design {
  width: number;
  height: number;
  /** 0 follows width, 1 follows height (doc 04, canvas scaling). */
  match: number;
}

/** URL bases for asset paths in content files (`ui/gem.png` → `/assets/ui/gem.png`). */
export interface AssetBases {
  images: string;
  audio: string;
  models: string;
  /** Where the game's `public/` folder is served (`/` in dev, `./` in a build with a relative base). Unset: `/`. */
  root?: string;
  /**
   * Where the game's project folder is served when Mosim draws content on its own stage (no game
   * server): project paths (aliases, sheets) load from here. Unset in the game, which serves its
   * `public/` folder at `/`.
   */
  files?: string;
}

export interface Content {
  design: Design;
  assets: AssetBases;
  /** The kit's colours, fonts, text styles and sizes, merged from its files (`kit`). */
  tokens: JsonObject;
  /** Every slice by id, merged from the kit's files. */
  slices: Record<string, JsonObject>;
  /** The kit's files as written; `tokens` and `slices` are made from them. */
  kit: KitFiles;
  /** Kit components by id (`button-primary`, used as `actor: "kit/button-primary"`). */
  components: Record<string, JsonObject>;
  layouts: Record<string, JsonObject>;
  /** Raw states files by layout id (`@repeat` not yet expanded). */
  states: Record<string, JsonObject>;
  actors: Record<string, JsonObject>;
  scenes: Record<string, JsonObject>;
  feel: Record<string, JsonObject>;
  /** `feel/profile.json`: global knobs every feel player scales by (juice, shake, hitstop, number). */
  feelProfile: JsonObject;
  /** `ui/flows.json`: flows by id. */
  flows: Record<string, JsonObject>;
  /** Registered characters by id (`characters/<id>.character.json`). */
  characters: Record<string, JsonObject>;
  /** Baked rigs by character id (`characters/<id>.rig.json`, doc 19): what rig characters play. */
  rigs: Record<string, JsonObject>;
  /** A build ships rigs as their own files: where each loads from (`loadRigs`), by character id. */
  rigUrls: Record<string, string>;
  audio: { events: Record<string, JsonObject>; buses: Record<string, JsonObject> };
  catalog: JsonObject;
  ops: Record<string, Json>;
  /**
   * `economy/<file>.json|csv` by file name (`currencies`, `sources`, `skus`): the JSON, or the CSV
   * text. Read through `Economy` (doc 17).
   */
  economy: Record<string, Json>;
  /** `economy/curves/<id>.csv` text by curve id. */
  curves: Record<string, string>;
  /** `config/<id>.json` by id (doc 18): `{ values, knobs?, presets? }`. Read through `Config`. */
  configs: Record<string, JsonObject>;
  /** `retention/steps|levels|sets.json` by file name (doc 22): read through `Retention`. */
  retention: Record<string, Json>;
  /** `assets.json`: logical names → files relative to the project root. */
  aliases: Record<string, string>;
  /** `sheets.json`: sprite sheets packed from the images folder (`mosim art pack`). */
  sheets: Sheets;
  /**
   * Where the game's own content files are, by what they hold: `layout:shop` →
   * `/src/ui/shop.screen.json`, `theme` → `/src/theme.json`. Empty in a game on the runtime.
   */
  paths: Record<string, string>;
  /**
   * The game's `mosim.boot.ts`, when it has one (doc 04): `editorBoot()` prepares fonts and
   * atlases for Mosim's stage modes without the game's own boot (login, menus).
   */
  boot?: MosimBoot;
  /**
   * Set in playtest builds (a build target with `playtest`, doc 22): retention records for real
   * players, and `collect` (when set) is where events and quit strips are posted.
   */
  playtest?: { collect?: string };
}

/** Sprite sheets (multi-atlases) and the images they hold. */
export interface Sheets {
  /** The sheets folder, relative to the project root (`public/assets/SpriteSheets`). */
  folder: string;
  /** By sheet name: page files, the hash of what it was packed from, and the images it holds. */
  sheets: Record<string, { pages: string[]; hash: string; frames: string[] }>;
  /** Image path (`ui/gem.png`) → the sheet holding it. */
  byImage: Record<string, string>;
}

/** What a game's `mosim.boot.ts` exports. */
export interface MosimBoot {
  /** Runs before a stage (`?mosim=layout|actor|scene`) builds; may return a promise. */
  editorBoot?: (ctx: { engine: string; game: unknown; mode: string }) => unknown;
}

/**
 * The kit as files: a `kit/` folder with one file per kind (`colors.json`, `texts.json`,
 * `fonts.json`, `sizes.json`) and one file per slice (`slices/<folder>/<id>.slice.json`). Older
 * games keep it in one file (`theme.json`, or `kit/tokens.json` with `kit/slices.json`); the split
 * files win over it.
 */
export interface KitFiles {
  /** `theme.json` or `kit/tokens.json`. */
  base?: JsonObject | undefined;
  /** `kit/slices.json`. */
  slices?: JsonObject | undefined;
  colors?: JsonObject | undefined;
  texts?: JsonObject | undefined;
  /** Font name → a family (`"Georgia"`) or `{ family, file }` (a font file in the project). */
  fonts?: JsonObject | undefined;
  /** Design size, spacing, radii, touch size. */
  sizes?: JsonObject | undefined;
  /** One slice per file, by id. */
  slice: Record<string, JsonObject>;
}

export const KIT_PARTS = ["colors", "texts", "fonts", "sizes"] as const;
export type KitPart = (typeof KIT_PARTS)[number];

export const DEFAULT_DESIGN: Design = { width: 720, height: 1280, match: 0.5 };

export function emptyContent(): Content {
  return {
    design: { ...DEFAULT_DESIGN },
    assets: { images: "/", audio: "/", models: "/" },
    tokens: {},
    slices: {},
    kit: { slice: {} },
    components: {},
    layouts: {},
    states: {},
    actors: {},
    scenes: {},
    feel: {},
    feelProfile: {},
    flows: {},
    characters: {},
    rigs: {},
    rigUrls: {},
    audio: { events: {}, buses: {} },
    catalog: {},
    ops: {},
    economy: {},
    curves: {},
    configs: {},
    retention: {},
    aliases: {},
    sheets: { folder: "", sheets: {}, byImage: {} },
    paths: {},
  };
}

/** Where a file under the content folder lands in the bundle. Mirrors `classify_content` in Rust. */
export type ContentSlot =
  | {
      kind:
        | "tokens"
        | "slices"
        | "audio-events"
        | "audio-buses"
        | "catalog"
        | "aliases"
        | "sheets"
        | "feel-profile"
        | "flows"
        | "theme"
        | "kit-colors"
        | "kit-texts"
        | "kit-fonts"
        | "kit-sizes";
    }
  | {
      kind: ItemKind;
      id: string;
    };

type ItemKind =
  | "slice"
  | "component"
  | "layout"
  | "states"
  | "actor"
  | "scene"
  | "feel"
  | "character"
  | "rig"
  | "ops"
  | "economy"
  | "curve"
  | "config"
  | "retention";

/** Whether a path names one of the game's own content files (from the game's root). */
export function isOwned(rel: string): boolean {
  return rel.startsWith("/");
}

/** The game's own content files, by name: the id is the file name, the folder is the game's. */
function classifyOwned(rel: string): ContentSlot | undefined {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  if (name === "theme.json") return { kind: "theme" };
  const kit = kitSlot(rel.slice(rel.lastIndexOf("/kit/") + 1));
  if (kit && rel.includes("/kit/")) return kit;
  const m = /^(.+)\.(screen|actor|feel|tuning|scene)\.json$/.exec(name);
  if (!m?.[1]) return undefined;
  const kind =
    m[2] === "screen"
      ? "layout"
      : m[2] === "tuning"
        ? "config"
        : (m[2] as "actor" | "feel" | "scene");
  return { kind, id: m[1] };
}

/** A file of a kit folder (`kit/colors.json`, `kit/slices/buttons/primary.slice.json`). */
function kitSlot(rel: string): ContentSlot | undefined {
  const part = /^kit\/(colors|texts|fonts|sizes)\.json$/.exec(rel)?.[1];
  if (part) return { kind: `kit-${part as KitPart}` };
  const slice = /^kit\/slices\/(?:.+\/)?([^/]+)\.slice\.json$/.exec(rel)?.[1];
  return slice ? { kind: "slice", id: slice } : undefined;
}

/**
 * The file an item is saved in: the game's own file when it has one, else its place under
 * `.mosim/content/`. Actors used in screens (`component`) are kit components there.
 */
export function fileOf(
  content: Content,
  kind: "layout" | "actor" | "component" | "feel" | "scene",
  id: string,
): string {
  const owned = content.paths[`${kind === "component" ? "actor" : kind}:${id}`];
  if (owned) return owned;
  if (kind === "layout") return `ui/${id}.layout.json`;
  if (kind === "scene") return `scenes/${id}.scene.json`;
  if (kind === "component") return `kit/components/${id}.actor.json`;
  return kind === "actor" ? `actors/${id}.actor.json` : `feel/${id}.feel.json`;
}

const UI_KINDS = new Set([
  "layout",
  "slice",
  "kit-colors",
  "kit-texts",
  "kit-fonts",
  "kit-sizes",
  "states",
  "flows",
  "tokens",
  "slices",
  "component",
  "actor",
  "theme",
]);
const WORLD_KINDS = new Set([
  "scene",
  "slice",
  "kit-colors",
  "kit-texts",
  "kit-fonts",
  "kit-sizes",
  "actor",
  "component",
  "tokens",
  "slices",
  "character",
  "rig",
  "theme",
]);

/** Whether a change to this file can change open screens (`ui`) or built actors and scenes. */
export function affects(rel: string, what: "ui" | "world"): boolean {
  const kind = classify(rel)?.kind;
  return kind !== undefined && (what === "ui" ? UI_KINDS : WORLD_KINDS).has(kind);
}

/** The file an actor reference (`hero`, `kit/button`) is saved in. */
export function actorFile(content: Content, ref: string): string {
  return ref.startsWith("kit/")
    ? fileOf(content, "component", ref.slice(4))
    : fileOf(content, "actor", ref);
}

export function classify(rel: string): ContentSlot | undefined {
  if (isOwned(rel)) return classifyOwned(rel);
  const whole = {
    "kit/tokens.json": "tokens",
    "kit/slices.json": "slices",
    "audio/events.json": "audio-events",
    "audio/buses.json": "audio-buses",
    "feel/profile.json": "feel-profile",
    "ui/flows.json": "flows",
    "catalog/monetization.json": "catalog",
    "assets.json": "aliases",
    "sheets.json": "sheets",
  } as const;
  const w = whole[rel as keyof typeof whole];
  if (w) return { kind: w };
  const kit = kitSlot(rel);
  if (kit) return kit;
  const item = (kind: ItemKind, re: RegExp) => {
    const m = re.exec(rel);
    return m?.[1] ? { kind, id: m[1] } : undefined;
  };
  return (
    item("component", /^kit\/components\/([^/]+)\.actor\.json$/) ??
    item("layout", /^ui\/([^/]+)\.layout\.json$/) ??
    item("states", /^ui\/([^/]+)\.states\.json$/) ??
    item("actor", /^actors\/([^/]+)\.actor\.json$/) ??
    item("scene", /^scenes\/([^/]+)\.scene\.json$/) ??
    item("feel", /^feel\/([^/]+)\.feel\.json$/) ??
    item("character", /^characters\/([^/]+)\.character\.json$/) ??
    item("rig", /^characters\/([^/]+)\.rig\.json$/) ??
    item("curve", /^economy\/curves\/([^/]+)\.csv$/) ??
    item("config", /^config\/([^/]+)\.json$/) ??
    item("economy", /^economy\/([^/]+)\.(?:json|csv)$/) ??
    item("retention", /^retention\/(steps|levels|sets)\.json$/) ??
    (rel.endsWith(".schema.json") ? undefined : item("ops", /^ops\/([^/]+)\.json$/))
  );
}

function records(v: Json | undefined): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  for (const [k, item] of Object.entries(obj(v) ?? {})) {
    const o = obj(item);
    if (o && !k.startsWith("$")) out[k] = o;
  }
  return out;
}

/**
 * Puts one file's JSON into the bundle (or removes it when `json` is undefined). Returns the
 * slot so callers can refresh what depends on it.
 */
export function applyFile(
  content: Content,
  rel: string,
  json: Json | undefined,
): ContentSlot | undefined {
  const slot = classify(rel);
  if (!slot) return undefined;
  const problem = versionProblem(rel, json);
  if (problem) {
    console.warn(`[content] ${problem}`);
    return undefined;
  }
  const o = obj(json);
  if (isOwned(rel)) {
    applyOwned(content, rel, slot, o);
    return slot;
  }
  if ("id" in slot) {
    const table = {
      component: content.components,
      layout: content.layouts,
      states: content.states,
      actor: content.actors,
      scene: content.scenes,
      feel: content.feel,
      character: content.characters,
      rig: content.rigs,
      config: content.configs,
    } as const;
    if (slot.kind === "ops" || slot.kind === "economy" || slot.kind === "retention") {
      const table =
        slot.kind === "ops"
          ? content.ops
          : slot.kind === "economy"
            ? content.economy
            : content.retention;
      if (json === undefined) delete table[slot.id];
      else table[slot.id] = json;
    } else if (slot.kind === "slice") {
      if (o) content.kit.slice[slot.id] = o;
      else delete content.kit.slice[slot.id];
      rebuildKit(content);
    } else if (slot.kind === "curve") {
      if (typeof json === "string") content.curves[slot.id] = json;
      else delete content.curves[slot.id];
    } else if (o) {
      table[slot.kind][slot.id] = o;
    } else {
      delete table[slot.kind][slot.id];
    }
    return slot;
  }
  switch (slot.kind) {
    case "tokens":
      content.kit.base = o;
      rebuildKit(content);
      break;
    case "slices":
      content.kit.slices = o;
      rebuildKit(content);
      break;
    case "kit-colors":
    case "kit-texts":
    case "kit-fonts":
    case "kit-sizes":
      content.kit[slot.kind.slice(4) as KitPart] = o;
      rebuildKit(content);
      break;
    case "audio-events":
      content.audio.events = records(o);
      break;
    case "audio-buses":
      content.audio.buses = records(o);
      break;
    case "feel-profile":
      content.feelProfile = o ?? {};
      break;
    case "flows":
      content.flows = records(o);
      break;
    case "catalog":
      content.catalog = o ?? {};
      break;
    case "aliases": {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(o ?? {})) {
        const s = str(v);
        if (s && !k.startsWith("$")) out[k] = s;
      }
      content.aliases = out;
      break;
    }
    case "sheets":
      content.sheets = sheetsFrom(o);
      break;
  }
  return slot;
}

/** Makes `tokens` and `slices` from the kit's files: the split files over the one-file kit. */
function rebuildKit(content: Content): void {
  const k = content.kit;
  const t: JsonObject = { ...(k.base ?? {}) };
  if (k.colors) t.color = { ...obj(t.color), ...k.colors };
  if (k.texts) t.text = { ...obj(t.text), ...k.texts };
  if (k.fonts) {
    // A font with its file is drawn by its family name once the file has loaded.
    const fonts: JsonObject = { ...obj(t.font) };
    for (const [name, v] of Object.entries(k.fonts)) {
      const family = typeof v === "string" ? v : str(obj(v)?.family);
      if (family) fonts[name] = family;
    }
    t.font = fonts;
  }
  if (k.sizes) Object.assign(t, k.sizes);
  content.tokens = t;
  content.slices = { ...records(k.base?.slices), ...records(k.slices), ...k.slice };
  const d = obj(k.sizes?.design);
  if (d)
    content.design = {
      width: num(d.width) ?? content.design.width,
      height: num(d.height) ?? content.design.height,
      match: num(d.match) ?? content.design.match,
    };
}

/** Font files the kit names (`fonts.json` `{ family, file }`), for a page to load. */
export function kitFontFiles(content: Content): { family: string; file: string }[] {
  const out: { family: string; file: string }[] = [];
  for (const v of Object.values(content.kit.fonts ?? {})) {
    const family = str(obj(v)?.family);
    const file = str(obj(v)?.file);
    if (family && file) out.push({ family, file });
  }
  return out;
}

/**
 * One of the game's own files. A screen carries its sample states (`states`); an actor can be
 * placed in a screen as well as in the world; the theme holds the tokens, the `slices` and the
 * `design` size screens are laid out for.
 */
function applyOwned(
  content: Content,
  rel: string,
  slot: ContentSlot,
  o: JsonObject | undefined,
): void {
  const key = "id" in slot ? `${slot.kind}:${slot.id}` : slot.kind;
  if (o) content.paths[key] = rel;
  else delete content.paths[key];
  const put = (table: Record<string, JsonObject>, id: string, v: JsonObject | undefined) => {
    if (v) table[id] = v;
    else delete table[id];
  };
  if (slot.kind === "theme") {
    content.kit.base = o;
    const d = obj(o?.design);
    content.design = {
      width: num(d?.width) ?? DEFAULT_DESIGN.width,
      height: num(d?.height) ?? DEFAULT_DESIGN.height,
      match: num(d?.match) ?? DEFAULT_DESIGN.match,
    };
    rebuildKit(content);
  } else if (slot.kind.startsWith("kit-")) {
    content.kit[slot.kind.slice(4) as KitPart] = o;
    rebuildKit(content);
  } else if (slot.kind === "slice" && "id" in slot) {
    put(content.kit.slice, slot.id, o);
    rebuildKit(content);
  } else if (slot.kind === "scene" && "id" in slot) {
    put(content.scenes, slot.id, o);
  } else if (slot.kind === "layout" && "id" in slot) {
    put(content.layouts, slot.id, o);
    put(content.states, slot.id, obj(o?.states));
  } else if (slot.kind === "actor" && "id" in slot) {
    put(content.actors, slot.id, o);
    put(content.components, slot.id, o);
  } else if (slot.kind === "feel" && "id" in slot) {
    put(content.feel, slot.id, o);
  } else if (slot.kind === "config" && "id" in slot) {
    put(content.configs, slot.id, o);
  }
}

/** The current JSON of a content file, from the bundle. */
export function fileJson(content: Content, rel: string): Json | undefined {
  const slot = classify(rel);
  if (!slot) return undefined;
  const c = content;
  if (isOwned(rel) && c.paths["id" in slot ? `${slot.kind}:${slot.id}` : slot.kind] !== rel)
    return undefined;
  switch (slot.kind) {
    case "tokens":
    case "theme":
      return c.kit.base;
    case "slices":
      return c.kit.slices;
    case "kit-colors":
    case "kit-texts":
    case "kit-fonts":
    case "kit-sizes":
      return c.kit[slot.kind.slice(4) as KitPart];
    case "slice":
      return c.kit.slice[slot.id];
    case "audio-events":
      return c.audio.events;
    case "audio-buses":
      return c.audio.buses;
    case "feel-profile":
      return c.feelProfile;
    case "flows":
      return c.flows;
    case "character":
      return c.characters[slot.id];
    case "catalog":
      return c.catalog;
    case "aliases":
      return c.aliases;
    case "sheets":
      return { folder: c.sheets.folder, sheets: c.sheets.sheets };
    case "component":
      return c.components[slot.id];
    case "layout":
      return c.layouts[slot.id];
    case "states":
      return c.states[slot.id];
    case "actor":
      return c.actors[slot.id];
    case "scene":
      return c.scenes[slot.id];
    case "feel":
      return c.feel[slot.id];
    case "ops":
      return c.ops[slot.id];
    case "economy":
      return c.economy[slot.id];
    case "curve":
      return c.curves[slot.id];
    case "config":
      return c.configs[slot.id];
    case "retention":
      return c.retention[slot.id];
  }
}

function sheetsFrom(o: JsonObject | undefined): Sheets {
  const out: Sheets = { folder: str(o?.folder) ?? "", sheets: {}, byImage: {} };
  for (const [name, v] of Object.entries(obj(o?.sheets) ?? {})) {
    const s = obj(v);
    const list = (k: string) =>
      (Array.isArray(s?.[k]) ? (s[k] as Json[]) : []).filter(
        (x): x is string => typeof x === "string",
      );
    const frames = list("frames");
    out.sheets[name] = { pages: list("pages"), hash: str(s?.hash) ?? "", frames };
    for (const f of frames) out.byImage[f] = name;
  }
  return out;
}

/** The sheet and frame an image is packed into (`ui/gem.png` → `ui`, `ui/gem`), if it is. */
export function sheetFrame(
  content: Content,
  path: string,
): { sheet: string; frame: string } | undefined {
  const sheet = content.sheets.byImage[path];
  return sheet ? { sheet, frame: path.replace(/\.png$/i, "") } : undefined;
}

/** URL of the sheets folder, with a trailing `/` (`/assets/SpriteSheets/`). */
export function sheetsUrl(content: Content): string {
  const files = content.assets.files;
  if (files) {
    const raw = content.sheets.folder.replace(/^\/+|\/+$/g, "");
    return raw ? `${files}${raw}/` : files;
  }
  const folder = content.sheets.folder.replace(/^public\//, "").replace(/^\/+|\/+$/g, "");
  return folder ? `${publicRoot(content)}${folder}/` : publicRoot(content);
}

/** Where the game's `public/` folder is served, with a trailing `/`. */
export function publicRoot(content: Content): string {
  return content.assets.root ?? "/";
}

/** URL of a `public/` file by its project path (`public/assets/x.png` or `assets/x.png`). */
export function publicUrl(content: Content, path: string): string {
  return publicRoot(content) + path.replace(/^\/+/, "").replace(/^public\//, "");
}

/** Builds a bundle from `{ "ui/shop.layout.json": json, … }` or `{ "/src/ui/shop.screen.json": json, … }`. */
export function contentFromFiles(
  files: Record<string, Json>,
  base: Partial<Pick<Content, "design" | "assets" | "playtest" | "rigUrls">> = {},
): Content {
  const content = emptyContent();
  if (base.design) content.design = base.design;
  if (base.assets) content.assets = base.assets;
  if (base.playtest) content.playtest = base.playtest;
  if (base.rigUrls) content.rigUrls = base.rigUrls;
  for (const [rel, json] of Object.entries(files)) applyFile(content, rel, json);
  return content;
}

/** URL of an `assets.json` file (project-relative): the game serves `public/` at `/`. */
function aliasUrl(content: Content, alias: string): string {
  const files = content.assets.files;
  return files ? `${files}${alias.replace(/^\/+/, "")}` : publicUrl(content, alias);
}

/** URL for an image path from content (`ui/gem.png`), honouring `assets.json` aliases. */
export function imageUrl(content: Content, path: string): string {
  const alias = content.aliases[path];
  if (alias) return aliasUrl(content, alias);
  if (/^(https?:|data:|\/)/.test(path)) return path;
  return content.assets.images + path;
}

export function audioUrl(content: Content, path: string): string {
  const alias = content.aliases[path];
  if (alias) return aliasUrl(content, alias);
  if (/^(https?:|data:|\/)/.test(path)) return path;
  return content.assets.audio + path;
}
