/**
 * `mosimLink()`: Mosim's dev link for a game that doesn't depend on Mosim (doc 29). Mosim starts
 * the game's dev server with its own Vite config (`.mosim/local/link/vite.config.mjs`: the game's
 * config plus this plugin), so the game's code, `package.json` and `vite.config` stay plain. It
 * only runs under `vite serve`; the game's own builds never see it.
 *
 * - Adds one module script to the page, the link client (`src/link/client.ts` for Phaser,
 *   `client.three.ts` for Three.js, by the game's `package.json`): it hooks the
 *   running game for trace, picking, takes, seeding and what happened, and loads the Scenario
 *   files in `.mosim/scenarios/`. Game code never imports those, so builds never contain them.
 * - A hand edit Mosim wrote into game code is already shown by the running game: no page reload.
 * - A change to one of the game's content files (doc 30) is sent to the page, which applies it
 *   in place: no page reload either.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { isLiveWrite } from "./index";

/** The URL the page loads the client from (after Vite's `base`). */
const CLIENT_URL = "@mosim-link";
/** What the client needs from `.mosim/project.json`: where the game's images and sounds are served. */
const INFO_ID = "virtual:mosim-link";

/** URL base for an asset folder: `public/assets` is served at `/assets/`. */
function urlBase(folder: string | undefined, publicDir: string, root: string): string {
  if (!folder) return "/";
  const rel = relative(publicDir, resolve(root, folder));
  const path =
    !rel.startsWith("..") && !rel.startsWith(sep) ? rel : relative(root, resolve(root, folder));
  const clean = path
    .split(sep)
    .join("/")
    .replace(/^\/+|\/+$/g, "");
  return clean ? `/${clean}/` : "/";
}

/** The asset folders the game's content files name images and sounds from. */
function linkInfo(root: string, publicDir: string): { assets: Record<string, string> } {
  let assets: Record<string, string | undefined> = {};
  try {
    const p = JSON.parse(readFileSync(join(root, ".mosim", "project.json"), "utf8")) as {
      assets?: Record<string, string | undefined>;
    };
    assets = p.assets ?? {};
  } catch {
    // No project file: images resolve from the site root.
  }
  return {
    assets: {
      images: urlBase(assets.images, publicDir, root),
      audio: urlBase(assets.audio, publicDir, root),
      models: urlBase(assets.models, publicDir, root),
    },
  };
}

export interface MosimLinkOptions {
  /** The game root (holds `.mosim/`). Defaults to Vite's root. */
  root?: string;
}

/** The engine a game uses, from its `package.json` (Phaser when it lists both or neither). */
export function engineOf(root: string): "phaser" | "three" {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<
      string,
      Record<string, unknown> | undefined
    >;
    const uses = (name: string) =>
      pkg.dependencies?.[name] !== undefined || pkg.devDependencies?.[name] !== undefined;
    return !uses("phaser") && uses("three") ? "three" : "phaser";
  } catch {
    return "phaser";
  }
}

/** The client's source: beside the bundle in Mosim's copy, or in the runtime's own sources. */
function clientFile(engine: "phaser" | "three"): string | undefined {
  const name = engine === "three" ? "client.three.ts" : "client.ts";
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return [join(here, "src", "link", name), join(here, "..", "link", name)].find((f) =>
      existsSync(f),
    );
  } catch {
    return undefined;
  }
}

/** Whether a path from the game's root is one of its own content files. */
export function isOwnedContent(rel: string): boolean {
  if (rel.startsWith("..") || /(^|\/)(node_modules|dist|public|\.mosim)\//.test(rel)) return false;
  return /(^|\/)(theme|[^/]+\.(screen|actor|feel|tuning))\.json$/.test(rel);
}

export function mosimLink(options: MosimLinkOptions = {}): Plugin {
  let root = options.root ? resolve(options.root) : process.cwd();
  let client = clientFile(engineOf(root));
  let viteRoot = root;
  let publicDir = join(root, "public");
  return {
    name: "mosim-link",
    apply: "serve",
    enforce: "pre",

    configResolved(config) {
      viteRoot = config.root;
      if (!options.root) root = config.root;
      publicDir = config.publicDir || join(config.root, "public");
      client = clientFile(engineOf(root));
      if (!client) config.logger.warn("[mosim] the link client is missing; the game runs unlinked");
    },

    resolveId(id) {
      if (id === INFO_ID) return `\0${INFO_ID}`;
      if (!client) return undefined;
      return id === `/${CLIENT_URL}` || id === CLIENT_URL ? client : undefined;
    },

    load(id) {
      if (id !== `\0${INFO_ID}`) return undefined;
      return `export default ${JSON.stringify(linkInfo(root, publicDir))};`;
    },

    transformIndexHtml: {
      order: "pre",
      handler() {
        if (!client) return [];
        // First in <head>: it hooks Phaser before the game's own module creates the game.
        return [
          {
            tag: "script",
            attrs: { type: "module", src: `/${CLIENT_URL}` },
            injectTo: "head-prepend",
          },
        ];
      },
    },

    async handleHotUpdate(ctx) {
      // One of the game's content files (doc 30): the running game takes it in place.
      const rel = relative(viteRoot, ctx.file).split(sep).join("/");
      if (isOwnedContent(rel)) {
        try {
          const json = JSON.parse(await ctx.read()) as unknown;
          ctx.server.ws.send({
            type: "custom",
            event: "mosim:reload",
            data: { files: { [`/${rel}`]: json } },
          });
        } catch {
          // Mid-write or not JSON yet: the next save sends it.
        }
        return [];
      }
      if (/\.[cm]?[jt]sx?$/.test(ctx.file) && isLiveWrite(root, ctx.file, await ctx.read()))
        return [];
      return undefined;
    },
  };
}
