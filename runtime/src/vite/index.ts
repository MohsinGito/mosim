/**
 * `@mosim/runtime/vite`: the Vite plugin (doc 04).
 *
 * - `import content from "virtual:mosim"` gives the game everything under `.mosim/content/` as one object
 *   (bundled into the build). Baked rigs are the exception in a build: each ships as its own file
 *   and the game loads it with `loadRigs` (in dev they stay inline).
 * - Asset URLs start from Vite's `base`, so a build with `base: "./"` works from any folder.
 * - In dev, a change to a content file reaches the running game as a `mosim:reload` event and is
 *   applied in place (no page reload), so Mosim's edits show up live.
 * - The live link and editor only load behind `import.meta.env.DEV`, so production builds never
 *   contain them. Under `vite serve` it also adds Mosim's dev link ([`mosimLink`]), so the game's
 *   Scenarios run however its dev server was started.
 * - A hand edit Mosim wrote into game code (doc 25) is already shown by the running game, so it
 *   doesn't reload the page: Mosim notes each such write in `.mosim/local/live-writes.json`.
 *
 * ```ts
 * // vite.config.ts
 * import { mosim } from "@mosim/runtime/vite";
 * export default { plugins: [mosim()] };
 * ```
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { configDeclaration, shippedConfig } from "../core/config";
import { contentFromFiles } from "../core/content";
import { idsDeclaration } from "../core/economy";
import { contentDeclaration } from "../core/ids";
import type { Json } from "../core/json";
import { mosimLink } from "./link";
import { mayHaveProbes, stripProbes } from "./strip";

export interface MosimPluginOptions {
  /** The game root (holds `.mosim/project.json`). Defaults to the nearest one above Vite's root. */
  root?: string;
}

const VIRTUAL_ID = "virtual:mosim";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;
const RELOAD_EVENT = "mosim:reload";

interface ProjectInfo {
  root: string;
  contentDir: string;
  design: { width: number; height: number; match: number };
  assets: { images: string; audio: string; models: string; root: string };
  engine: string;
  /** The images folder, absolute, when the project names one. */
  imagesDir: string | undefined;
}

function findRoot(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, ".mosim", "project.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** URL base for an asset folder: `public/assets` is served at `<served>assets/`. */
function urlBase(
  folder: string | undefined,
  publicDir: string,
  root: string,
  served: string,
): string {
  if (!folder) return served;
  const abs = resolve(root, folder);
  const rel = relative(publicDir, abs);
  const path = !rel.startsWith("..") && !rel.startsWith(sep) ? rel : relative(root, abs);
  const clean = path
    .split(sep)
    .join("/")
    .replace(/^\/+|\/+$/g, "");
  return clean ? `${served}${clean}/` : served;
}

/** Vite's base (`/` in dev, `./` in a build with a relative base), so a build works from any folder. */
function servedAt(config: ResolvedConfig): string {
  const base = config.base || "/";
  return base.endsWith("/") ? base : `${base}/`;
}

/** A baked rig's id from its content path (`characters/<id>.rig.json`). */
const RIG_FILE = /^characters\/([^/]+)\.rig\.json$/;

function projectInfo(root: string, config: ResolvedConfig): ProjectInfo {
  const p = (readJson(join(root, ".mosim", "project.json")) ?? {}) as {
    content?: string;
    engine?: string;
    design?: { width?: number; height?: number; match?: number };
    assets?: { images?: string; audio?: string; models?: string };
  };
  const publicDir = config.publicDir || join(config.root, "public");
  const served = servedAt(config);
  return {
    root,
    contentDir: join(root, p.content ?? "mosim"),
    design: {
      width: p.design?.width ?? 720,
      height: p.design?.height ?? 1280,
      match: p.design?.match ?? 0.5,
    },
    assets: {
      images: urlBase(p.assets?.images, publicDir, root, served),
      audio: urlBase(p.assets?.audio, publicDir, root, served),
      models: urlBase(p.assets?.models, publicDir, root, served),
      root: served,
    },
    engine: p.engine ?? "other",
    imagesDir: p.assets?.images ? resolve(root, p.assets.images) : undefined,
  };
}

/**
 * A Phaser build draws packed images from their sheets (`sheets.json`), so the loose copies Vite
 * copied out of `public/` (and the folder's `sheets.json` manifest) don't ship. Other engines
 * load the files, so they keep them.
 */
function dropPacked(info: ProjectInfo, config: ResolvedConfig): void {
  if (info.engine !== "phaser" || !info.imagesDir) return;
  const publicDir = config.publicDir || join(config.root, "public");
  const rel = relative(publicDir, info.imagesDir);
  if (rel.startsWith("..") || rel.startsWith(sep)) return;
  const index = readJson(join(info.contentDir, "sheets.json")) as
    | { sheets?: Record<string, { frames?: unknown }> }
    | undefined;
  const out = join(resolve(config.root, config.build.outDir), rel);
  const frames = Object.values(index?.sheets ?? {}).flatMap((s) =>
    Array.isArray(s.frames) ? s.frames.filter((f): f is string => typeof f === "string") : [],
  );
  for (const f of [...frames, "sheets.json"]) rmSync(join(out, f), { force: true });
  removeEmpty(out);
}

/** Removes folders left empty under `dir` (and `dir` itself when it ends up empty). */
function removeEmpty(dir: string): boolean {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  const left = entries.filter((e) => !(e.isDirectory() && removeEmpty(join(dir, e.name))));
  if (left.length > 0) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/** Economy tables and curves (`economy/**\/*.csv`, doc 17) travel as text; the runtime parses them. */
function isCsvContent(rel: string): boolean {
  return rel.startsWith("economy/") && rel.endsWith(".csv");
}

/** Whether a content file goes into the bundle (JSON, or economy CSV), by its relative path. */
function isContentFile(rel: string): boolean {
  return (rel.endsWith(".json") && !rel.endsWith(".schema.json")) || isCsvContent(rel);
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** A content file's bundle value: parsed JSON, or the CSV text. */
function readContentFile(abs: string, rel: string): unknown {
  return isCsvContent(rel) ? readText(abs) : readJson(abs);
}

/** Every JSON (and economy CSV) file under the content folder, keyed by path relative to it. */
function readContent(dir: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const walk = (d: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = join(d, e.name);
      if (e.isDirectory()) {
        walk(abs);
        continue;
      }
      const rel = relative(dir, abs).split(sep).join("/");
      if (!isContentFile(rel)) continue;
      const value = readContentFile(abs, rel);
      if (value !== undefined) out[rel] = value;
    }
  };
  walk(dir);
  return out;
}

/**
 * Writes `.mosim/types/mosim-ids.d.ts` (the economy, step and level ids as types, docs 17 and 22)
 * when the game has an economy or retention files and the text changed.
 */
function writeIds(info: ProjectInfo): void {
  if (
    !existsSync(join(info.contentDir, "economy")) &&
    !existsSync(join(info.contentDir, "retention"))
  )
    return;
  const content = contentFromFiles(readContent(info.contentDir) as Record<string, Json>);
  const text = idsDeclaration(content.economy, content.curves, content.retention);
  const out = join(info.root, ".mosim", "types", "mosim-ids.d.ts");
  if (readText(out) === text) return;
  try {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
  } catch {
    // a read-only checkout: ids stay plain strings
  }
}

/**
 * Writes `.mosim/types/mosim-config.d.ts` (each config's values as a type, doc 18) when the game
 * has configs and the text changed.
 */
function writeConfigTypes(info: ProjectInfo): void {
  if (!existsSync(join(info.contentDir, "config"))) return;
  const content = contentFromFiles(readContent(info.contentDir) as Record<string, Json>);
  const text = configDeclaration(content.configs);
  const out = join(info.root, ".mosim", "types", "mosim-config.d.ts");
  if (readText(out) === text) return;
  try {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
  } catch {
    // a read-only checkout: configs stay plain JSON
  }
}

/**
 * Writes `.mosim/types/content.d.ts` (actor, layout, scene and moment ids, doc 25) when the text
 * changed.
 */
function writeContentTypes(info: ProjectInfo): void {
  const content = contentFromFiles(readContent(info.contentDir) as Record<string, Json>);
  const text = contentDeclaration(content);
  const out = join(info.root, ".mosim", "types", "content.d.ts");
  if (readText(out) === text) return;
  try {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
  } catch {
    // a read-only checkout: ids stay plain strings
  }
}

/** Content folders whose ids `content.d.ts` lists. */
const ID_FOLDERS = /^(actors|ui|scenes|feel|audio)\//;

/**
 * Whether Mosim wrote this exact text as a hand edit the running game already applied
 * (`.mosim/local/live-writes.json`: root-relative path → sha256 of the text).
 */
export function isLiveWrite(root: string, file: string, text: string): boolean {
  const rel = relative(root, file).split(sep).join("/");
  if (rel.startsWith("..")) return false;
  const notes = readJson(join(root, ".mosim", "local", "live-writes.json")) as
    | Record<string, unknown>
    | undefined;
  const want = notes?.[rel];
  return typeof want === "string" && createHash("sha256").update(text).digest("hex") === want;
}

/** A production bundle keeps a config's values and presets, not its knob words (editor data). */
function forBuild(files: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [rel, v] of Object.entries(files))
    out[rel] = /^config\/[^/]+\.json$/.test(rel) ? shippedConfig(v as Json) : v;
  return out;
}

/**
 * A playtest build (doc 22): Mosim's web builder sets `MOSIM_PLAYTEST=1` (and `MOSIM_COLLECT` to
 * the target's collector) for a target with `playtest`, so retention records for real players.
 */
function playtestBase(): { playtest?: { collect?: string } } {
  if (process.env.MOSIM_PLAYTEST !== "1") return {};
  const collect = process.env.MOSIM_COLLECT;
  return { playtest: collect && /^https?:\/\//.test(collect) ? { collect } : {} };
}

/** The `.mosim-stamp` Mosim writes beside a game's runtime copy (`vite.js` sits at its root). */
function runtimeStamp(): string | undefined {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const dir of [here, join(here, "..", "..")]) {
      const file = join(dir, ".mosim-stamp");
      if (existsSync(file)) return readFileSync(file, "utf8").trim();
    }
  } catch {
    // Not a file URL (bundled elsewhere): no stamp, the plain hash.
  }
  return undefined;
}

/**
 * The game's Mosim plugin, plus Mosim's dev link under `vite serve` (Scenarios, takes, trace).
 * The link comes from this same copy of the runtime, so the game and the link share one
 * Mosim plugin: a second copy would never find the game the first one runs.
 */
export function mosim(options: MosimPluginOptions = {}): Plugin[] {
  return [gamePlugin(options), mosimLink(options)];
}

function gamePlugin(options: MosimPluginOptions): Plugin {
  let info: ProjectInfo | undefined;
  let resolved: ResolvedConfig | undefined;
  let server: ViteDevServer | undefined;
  /** A production build: scenarios and watches are stripped from the game's code. */
  let production = false;

  return {
    name: "mosim",
    enforce: "pre",

    config() {
      // Keep the runtime out of dependency pre-bundling, so `import.meta.env` and
      // `import.meta.hot` work inside it and production builds can drop the dev-only link.
      // The copy's stamp joins the list only to change Vite's `?v=` hash when Mosim updates the
      // copy: browsers keep `?v=` modules for a year, so they would run the old runtime.
      const stamp = runtimeStamp();
      return {
        optimizeDeps: {
          exclude: ["@mosim/runtime", ...(stamp ? [`@mosim/runtime#${stamp}`] : [])],
        },
      };
    },

    configResolved(config) {
      production = config.command === "build" && config.isProduction;
      resolved = config;
      const root = options.root ? resolve(options.root) : findRoot(config.root);
      if (!root) {
        config.logger.warn("[mosim] no .mosim/project.json found; virtual:mosim will be empty");
        return;
      }
      info = projectInfo(root, config);
    },

    buildStart() {
      // Agents typecheck without a dev server running: keep the config types current.
      if (info) {
        writeConfigTypes(info);
        writeContentTypes(info);
      }
    },

    closeBundle() {
      if (production && info && resolved) dropPacked(info, resolved);
    },

    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },

    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const all = info ? readContent(info.contentDir) : {};
      const files = server ? all : forBuild(all);
      // A build ships each baked rig as its own file, loaded when the game asks (`loadRigs`):
      // rigs are most of a game's content and would otherwise make the bundle huge.
      const rigUrls: string[] = [];
      if (!server)
        for (const [rel, rig] of Object.entries(files)) {
          const rigId = RIG_FILE.exec(rel)?.[1];
          if (!rigId) continue;
          delete files[rel];
          const ref = this.emitFile({
            type: "asset",
            name: `${rigId}.rig.json`,
            source: JSON.stringify(rig),
          });
          rigUrls.push(`${JSON.stringify(rigId)}: import.meta.ROLLUP_FILE_URL_${ref}`);
        }
      const base = info ? { design: info.design, assets: info.assets, ...playtestBase() } : {};
      // A game with a custom boot declares `mosim.boot.ts` next to its project.json folder.
      const bootFile = info
        ? ["mosim.boot.ts", "mosim.boot.js", "src/mosim.boot.ts"]
            .map((f) => join(info?.root ?? "", f))
            .find((f) => existsSync(f))
        : undefined;
      const boot = bootFile
        ? `import * as boot from ${JSON.stringify(bootFile.split(sep).join("/"))};\ncontent.boot = boot;\n`
        : "";
      const hot = server
        ? `
if (import.meta.hot) {
  import.meta.hot.on(${JSON.stringify(RELOAD_EVENT)}, (data) => {
    window.dispatchEvent(new CustomEvent(${JSON.stringify(RELOAD_EVENT)}, { detail: data }));
  });
}`
        : "";
      return `import { contentFromFiles } from "@mosim/runtime";
const content = contentFromFiles(${JSON.stringify(files)}, { ...${JSON.stringify(base)}, rigUrls: { ${rigUrls.join(", ")} } });
${boot}export default content;${hot}
`;
    },

    configureServer(s) {
      server = s;
      // Vite marks `?v=` modules immutable for a year. The runtime copy changes when Mosim
      // updates it, and a stale stamp (a copy refreshed by hand or by npm) would leave the
      // browser on the old runtime: its modules are always asked for again (304 when unchanged).
      s.middlewares.use((req, res, next) => {
        if (req.url?.includes("/@mosim/runtime/") || req.url?.includes("/.mosim/runtime/")) {
          const set = res.setHeader.bind(res);
          res.setHeader = (name, value) =>
            set(name, name.toLowerCase() === "cache-control" ? "no-cache" : value);
        }
        next();
      });
      if (!info) return;
      const dir = info.contentDir;
      const project = info;
      writeIds(project);
      writeConfigTypes(project);
      writeContentTypes(project);
      s.watcher.add(dir);
      const onChange = (file: string, removed: boolean) => {
        const rel = relative(dir, file);
        const key = rel.split(sep).join("/");
        if (rel.startsWith("..") || !isContentFile(key)) return;
        const json = removed ? null : readContentFile(file, key);
        if (json === undefined) return; // mid-write; the next event has the full file
        // A page refresh must get fresh content too.
        const mod = s.moduleGraph.getModuleById(RESOLVED_ID);
        if (mod) s.moduleGraph.invalidateModule(mod);
        s.ws.send({ type: "custom", event: RELOAD_EVENT, data: { files: { [key]: json } } });
        if (key.startsWith("economy/") || key.startsWith("retention/")) writeIds(project);
        if (key.startsWith("config/")) writeConfigTypes(project);
        if (ID_FOLDERS.test(key)) writeContentTypes(project);
      };
      s.watcher.on("change", (f) => onChange(f, false));
      s.watcher.on("add", (f) => onChange(f, false));
      s.watcher.on("unlink", (f) => onChange(f, true));
    },

    transform(code, id) {
      if (!production || !info || id.includes("/node_modules/") || id.startsWith("\0")) return;
      const file = id.split("?")[0] ?? id;
      if (!/\.[cm]?[jt]sx?$/.test(file) || !file.startsWith(info.root)) return;
      if (!mayHaveProbes(code)) return;
      const out = stripProbes(code);
      return out === code ? undefined : { code: out, map: null };
    },

    async handleHotUpdate(ctx) {
      // Content files are applied in place by the runtime; don't reload the page for them.
      if (
        info &&
        ctx.file.startsWith(info.contentDir + sep) &&
        isContentFile(relative(info.contentDir, ctx.file).split(sep).join("/"))
      )
        return [];
      // A literal Mosim rewrote by hand edit: the game already shows it. The module stays
      // invalidated, so the next page load gets the new code.
      if (
        info &&
        /\.[cm]?[jt]sx?$/.test(ctx.file) &&
        isLiveWrite(info.root, ctx.file, await ctx.read())
      )
        return [];
      return undefined;
    },
  };
}

export default mosim;

export type { MosimLinkOptions } from "./link";
export { mosimLink };
