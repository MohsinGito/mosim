/**
 * Dev only (doc 25 Part A): which line of game code made each object (`src/scenes/Level.ts:2:14`),
 * so Mosim can select code-made objects, show their site and edit its literals. Recorded from the
 * stack when an object is added to a scene and mapped through the dev server's source map once
 * per call site. Only installed when the live link is on; never in production.
 */
import type Phaser from "phaser";

/** One call site in the game's code. */
export interface SiteRecord {
  /** `src/scenes/Level.ts:2:14` once the source map is read; until then the served position. */
  site: string;
  /** Whether `site` is the original source position. */
  resolved: boolean;
  /** Objects this site has made so far. */
  count: number;
}

/** Where one object came from: its site and occurrence (`#3` = the third object that call made). */
export interface ObjectSite {
  rec: SiteRecord;
  n: number;
}

/** Above this many objects, a site keeps counting but stops numbering them. */
export const SITE_CAP = 50;

const records = new Map<string, SiteRecord>();
const objects = new WeakMap<object, ObjectSite>();
const codeIds = new WeakMap<object, string>();
let nextId = 0;
let onResolve: (() => void) | undefined;

interface Frame {
  /** The served URL without its query (`http://localhost:5173/src/scenes/Level.ts`). */
  url: string;
  line: number;
  col: number;
}

/**
 * The first stack frame in the game's own source (not Phaser, not the runtime). `skip` drops
 * more lines (a behavior's own constructor frames).
 */
export function gameFrame(
  stack: string | undefined,
  skip?: (line: string) => boolean,
): Frame | undefined {
  for (const line of (stack ?? "").split("\n")) {
    if (skip?.(line)) continue;
    const m = /((?:https?:\/\/[^/\s]+)?\/[^\s?)]+?)(?:\?[^:\s)]*)?:(\d+):(\d+)\)?\s*$/.exec(line);
    if (!m) continue;
    const url = m[1] ?? "";
    if (/node_modules|\/\.vite\/|\/@fs\/|\/@vite\/|\/@id\/|\/runtime\/src\//.test(url)) continue;
    return { url, line: Number(m[2]), col: Number(m[3]) };
  }
  return undefined;
}

/** `src/scenes/Level.ts` from a served URL. */
export function urlPath(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, "").replace(/^\/+/, "");
}

// --- source maps -------------------------------------------------------------------------------

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Decodes a source map's `mappings` into per-line segments `[genCol, src, line, col]`. */
export function decodeMappings(mappings: string): number[][][] {
  const lines: number[][][] = [];
  let src = 0;
  let srcLine = 0;
  let srcCol = 0;
  for (const text of mappings.split(";")) {
    const segs: number[][] = [];
    let genCol = 0;
    for (const seg of text.split(",")) {
      if (!seg) continue;
      const vals: number[] = [];
      let value = 0;
      let shift = 0;
      for (const c of seg) {
        const d = B64_INDEX.get(c) ?? 0;
        value += (d & 31) << shift;
        if (d & 32) {
          shift += 5;
        } else {
          vals.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = 0;
          shift = 0;
        }
      }
      genCol += vals[0] ?? 0;
      if (vals.length >= 4) {
        src += vals[1] ?? 0;
        srcLine += vals[2] ?? 0;
        srcCol += vals[3] ?? 0;
        segs.push([genCol, src, srcLine, srcCol]);
      }
    }
    lines.push(segs);
  }
  return lines;
}

/** The original 1-based `[line, col]` for a 1-based generated position, if mapped. */
export function mapPosition(
  lines: number[][][],
  line: number,
  col: number,
): [number, number] | undefined {
  const segs = lines[line - 1];
  if (!segs || segs.length === 0) return undefined;
  let best: number[] | undefined;
  for (const s of segs) {
    if ((s[0] ?? 0) <= col - 1) best = s;
    else break;
  }
  best ??= segs[0];
  return best ? [(best[2] ?? 0) + 1, (best[3] ?? 0) + 1] : undefined;
}

/** The inline source map Vite appends to a served module. */
export function inlineMap(code: string): { mappings: string } | undefined {
  const m =
    /\/\/[#@] sourceMappingURL=data:application\/json;(?:charset=[^;,]+;)?base64,([A-Za-z0-9+/=]+)\s*$/.exec(
      code,
    );
  if (!m?.[1]) return undefined;
  try {
    const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    const map = JSON.parse(new TextDecoder().decode(bytes)) as { mappings?: unknown };
    return typeof map.mappings === "string" ? { mappings: map.mappings } : undefined;
  } catch {
    return undefined;
  }
}

const maps = new Map<string, Promise<number[][][] | undefined>>();

function mapFor(url: string): Promise<number[][][] | undefined> {
  let p = maps.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? r.text() : ""))
      .then((code) => {
        const map = inlineMap(code);
        return map ? decodeMappings(map.mappings) : undefined;
      })
      .catch(() => undefined);
    maps.set(url, p);
  }
  return p;
}

function resolve(rec: SiteRecord, f: Frame): void {
  void mapFor(f.url).then((lines) => {
    const pos = lines ? mapPosition(lines, f.line, f.col) : undefined;
    // Without a map (plain JS served as is) the served position is the source position.
    const [line, col] = pos ?? [f.line, f.col];
    rec.site = `${urlPath(f.url)}:${line}:${col}`;
    rec.resolved = true;
    onResolve?.();
  });
}

// --- recording ---------------------------------------------------------------------------------

/** The stack here, deep enough to get past Phaser's own frames. */
export function deepStack(): string | undefined {
  // V8's knob (Chrome, Electron); other engines ignore it.
  const v8 = Error as { stackTraceLimit?: number | undefined };
  const limit = v8.stackTraceLimit;
  v8.stackTraceLimit = 40;
  const stack = new Error().stack;
  v8.stackTraceLimit = limit;
  return stack;
}

/**
 * Counts one more object (or behavior) made at the stack's first game frame and returns its
 * site and occurrence. Sites past the cap keep counting without numbering.
 */
export function recordSite(
  stack: string | undefined,
  skip?: (line: string) => boolean,
): ObjectSite | undefined {
  const f = gameFrame(stack, skip);
  if (!f) return undefined;
  const key = `${f.url}:${f.line}:${f.col}`;
  let rec = records.get(key);
  if (!rec) {
    rec = { site: `${urlPath(f.url)}:${f.line}:${f.col}`, resolved: false, count: 0 };
    records.set(key, rec);
    resolve(rec, f);
  }
  rec.count++;
  return { rec, n: rec.count <= SITE_CAP ? rec.count : 0 };
}

/** Records where each object added to `scene` was made. */
export function watchSites(scene: Phaser.Scene): void {
  scene.sys.events.on("addedtoscene", (go: Phaser.GameObjects.GameObject) => {
    if (objects.has(go) || go.getData?.("mosim:name") !== undefined) return;
    // Phaser's own frames (event emitter, display list, factory) come first.
    const at = recordSite(deepStack());
    if (at) objects.set(go, at);
  });
}

/** Called when a site's source position becomes known (the hierarchy re-sends). */
export function onSiteResolved(f: () => void): void {
  onResolve = f;
}

/** The site an object came from, if it was made by game code. */
export function objectSite(go: object): ObjectSite | undefined {
  return objects.get(go);
}

/** A code-made object's id in the hierarchy, stable for the page's life. */
export function codeId(go: object, sceneKey: string): string {
  let id = codeIds.get(go);
  if (!id) {
    id = `code:${sceneKey}/${nextId++}`;
    codeIds.set(go, id);
  }
  return id;
}
