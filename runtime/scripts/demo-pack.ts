// Builds a demo character pack (Characters → Demos) from a decoded Spine 4.2 export: keeps the
// chosen outfits (skins), drops the bones, constraints, keys and atlas pages only the others use,
// and renders a thumbnail with Mosim's own software renderer.
//
//   node runtime/scripts/demo-pack.ts <export-dir> <out-dir> <spec.json>
//   node runtime/scripts/demo-pack.ts --preview <export-dir> <out.png> <skin,skin,...> [move]
//   node runtime/scripts/demo-pack.ts --auto <export-root> <out-root> [skeleton…]
//   node runtime/scripts/demo-pack.ts --character <demos-root> [id…]
//
// `--character` (re)makes the Mosim character inside packs already made (see `character`).
// `--auto` packs every export folder under `<export-root>` (or the named ones) with a spec read
// from the rig (`autoSpec`), into `<out-root>/<id>/`: for local demos, `~/.mosim/demos/<game>`
// (the game picker in Demos groups by that folder). Spine 3.8 binaries: `mosim ref spine` first.
//
// The spec: `{ "id", "name", "about", "keep": [skin…], "looks": [{ "name", "wear": [skin…],
// "highlights": [move…] }] }`; worn skins are kept too, and so are the support skins every
// dress wears underneath (expressions, props: see `supportSkins`).
// Output: `demo.json`, `rig.json.gz` (skeleton + every move), `rig.atlas`, `images/*.png`,
// `thumb.png`, and `character/` (`body.json`, `scene.json`, `master.png`, `scene/pieces/`,
// `parts/`, `moves/`): the same rig as a Mosim
// character, which "Add to project" copies so it opens like any other. The core serves packs from `~/.mosim/demos/<id>/` (or embeds ones put in
// `crates/engine/demos/`, see `build.rs`).
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, gunzipSync, gzipSync, inflateSync } from "node:zlib";
import { createServer } from "vite";
import type { Atlas } from "../src/core/rig/atlas";

type J = Record<string, unknown>;
const here = dirname(fileURLToPath(import.meta.url));
const zlib = {
  inflate: (d: Uint8Array) => new Uint8Array(inflateSync(d)),
  deflate: (d: Uint8Array) => new Uint8Array(deflateSync(d, { level: 9 })),
};

interface Look {
  name: string;
  wear: string[];
  highlights: string[];
}

interface Spec {
  id: string;
  name: string;
  about: string;
  keep: string[];
  looks: Look[];
}

const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): J[] => (Array.isArray(v) ? (v as J[]) : []);

/** Image paths every attachment of a skin draws. */
function skinImages(skin: J): Set<string> {
  const out = new Set<string>();
  for (const slot of Object.values(obj(skin.attachments))) {
    for (const [key, raw] of Object.entries(obj(slot))) {
      const a = obj(raw);
      const type = typeof a.type === "string" ? a.type : "region";
      if (type !== "region" && type !== "mesh" && type !== "linkedmesh") continue;
      const path = (a.path ?? a.name ?? key) as string;
      const seq = obj(a.sequence);
      if (typeof seq.count === "number") {
        const digits = typeof seq.digits === "number" ? seq.digits : 0;
        const start = typeof seq.start === "number" ? seq.start : 1;
        for (let i = 0; i < seq.count; i++)
          out.add(`${path}${String(start + i).padStart(digits, "0")}`);
      } else out.add(path);
    }
  }
  return out;
}

/**
 * Calls `at(vertices, i)` for the bone index at `vertices[i]` of every weighted attachment
 * (`count, (bone, x, y, weight) × count` per vertex).
 */
function eachWeighted(skin: J, at: (vertices: number[], i: number) => void): void {
  for (const slot of Object.values(obj(skin.attachments))) {
    for (const raw of Object.values(obj(slot))) {
      const a = obj(raw);
      const v = a.vertices as number[] | undefined;
      if (!Array.isArray(v)) continue;
      const type = typeof a.type === "string" ? a.type : "region";
      const count =
        type === "mesh"
          ? ((a.uvs as number[] | undefined)?.length ?? 0) / 2
          : typeof a.vertexCount === "number"
            ? a.vertexCount
            : v.length / 2;
      if (v.length <= count * 2) continue;
      for (let i = 0; i < v.length; ) {
        const n = v[i] ?? 0;
        for (let k = 0; k < n; k++) at(v, i + 1 + k * 4);
        i += 1 + n * 4;
      }
    }
  }
}

/** Keeps only the kept skins and what they need. */
export function trimSkeleton(json: J, keep: Set<string>): J {
  const skins = arr(json.skins).filter((s) => s.name === "default" || keep.has(String(s.name)));
  const missing = [...keep].filter((k) => !skins.some((s) => s.name === k));
  if (missing.length) throw new Error(`no skin ${missing.join(", ")}`);
  const listed = (field: string) => new Set(skins.flatMap((s) => (s[field] as string[]) ?? []));
  const keptBones = listed("bones");
  const allBones = arr(json.bones);
  // Bones the kept attachments are weighted to stay, with their parents.
  for (const skin of skins) {
    eachWeighted(skin, (v, i) => {
      let b: J | undefined = allBones[v[i] ?? -1];
      while (b) {
        keptBones.add(String(b.name));
        b = allBones.find((p) => p.name === b?.parent);
      }
    });
  }
  // Outfit bones nobody kept go, with their children.
  const removed = new Set<string>();
  const newIndex = new Map<number, number>();
  const bones = allBones.filter((b, i) => {
    const name = String(b.name);
    const gone =
      (b.skin === true && !keptBones.has(name)) ||
      (typeof b.parent === "string" && removed.has(b.parent));
    if (gone) removed.add(name);
    else newIndex.set(i, newIndex.size);
    return !gone;
  });
  // Weighted vertices name bones by index: renumber them.
  for (const skin of skins) {
    eachWeighted(skin, (v, i) => {
      const n = newIndex.get(v[i] ?? -1);
      if (n === undefined) throw new Error(`${String(skin.name)}: weighted to a removed bone`);
      v[i] = n;
    });
  }
  const constraintsOf = (field: string) => {
    const brought = new Set(
      arr(json.skins).flatMap((s) => ((s[field] as string[]) ?? []).map(String)),
    );
    const kept = listed(field);
    return arr(json[field]).filter((c) => {
      const name = String(c.name);
      if (brought.has(name) && !kept.has(name)) return false;
      const used = [
        ...((c.bones as string[]) ?? []),
        ...(typeof c.bone === "string" ? [c.bone] : []),
        ...(typeof c.target === "string" ? [c.target] : []),
      ];
      return !used.some((n) => removed.has(n));
    });
  };
  const ik = constraintsOf("ik");
  const transform = constraintsOf("transform");
  const physics = constraintsOf("physics");
  const path = constraintsOf("path");
  const names = (list: J[]) => new Set(list.map((c) => String(c.name)));
  const keptIk = names(ik);
  const keptTransform = names(transform);
  const keptPhysics = names(physics);
  const keptPath = names(path);
  const slots = arr(json.slots).filter((s) => !removed.has(String(s.bone)));
  const keptSlots = new Set(slots.map((s) => String(s.name)));
  const skinNames = new Set(skins.map((s) => String(s.name)));
  for (const s of skins) {
    for (const field of ["ik", "transform", "physics", "path"]) {
      const kept = { ik: keptIk, transform: keptTransform, physics: keptPhysics, path: keptPath }[
        field
      ] as Set<string>;
      if (Array.isArray(s[field])) s[field] = (s[field] as string[]).filter((n) => kept.has(n));
    }
    if (Array.isArray(s.bones)) s.bones = (s.bones as string[]).filter((n) => !removed.has(n));
    const atts = obj(s.attachments);
    for (const slot of Object.keys(atts)) if (!keptSlots.has(slot)) delete atts[slot];
  }

  const filterKeys = (o: unknown, keepKey: (k: string) => boolean) => {
    const src = obj(o);
    const out: J = {};
    for (const [k, v] of Object.entries(src)) if (keepKey(k)) out[k] = v;
    return out;
  };
  const animations: J = {};
  for (const [name, raw] of Object.entries(obj(json.animations))) {
    const a = { ...obj(raw) };
    if (a.bones) a.bones = filterKeys(a.bones, (k) => !removed.has(k));
    if (a.slots) a.slots = filterKeys(a.slots, (k) => keptSlots.has(k));
    if (a.ik) a.ik = filterKeys(a.ik, (k) => keptIk.has(k));
    if (a.transform) a.transform = filterKeys(a.transform, (k) => keptTransform.has(k));
    if (a.physics) a.physics = filterKeys(a.physics, (k) => k === "" || keptPhysics.has(k));
    if (a.path) a.path = filterKeys(a.path, (k) => keptPath.has(k));
    if (a.attachments) {
      const skinsKept = filterKeys(a.attachments, (k) => skinNames.has(k));
      for (const k of Object.keys(skinsKept))
        skinsKept[k] = filterKeys(skinsKept[k], (slot) => keptSlots.has(slot));
      a.attachments = skinsKept;
    }
    if (Array.isArray(a.drawOrder)) {
      a.drawOrder = arr(a.drawOrder).map((k) => ({
        ...k,
        offsets: arr(k.offsets).filter((o) => keptSlots.has(String(o.slot))),
      }));
    }
    animations[name] = a;
  }
  return {
    ...json,
    bones,
    slots,
    ik,
    transform,
    physics,
    ...(json.path ? { path } : {}),
    skins,
    animations,
  };
}

interface AtlasPageText {
  name: string;
  text: string;
  regions: string[];
  /** Export folder the page's image comes from, when not the rig's own. */
  from?: string;
}

function splitAtlas(text: string): AtlasPageText[] {
  const pages: AtlasPageText[] = [];
  for (const block of text.replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim());
    const first = lines[0]?.trim();
    if (!first) continue;
    const regions = lines.filter((l, i) => i > 0 && !/^\s/.test(l) && !l.includes(":"));
    pages.push({ name: first, text: lines.join("\n"), regions: regions.map((r) => r.trim()) });
  }
  return pages;
}

/** Width and height from a PNG header. */
function pngSize(file: string): [number, number] {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

/**
 * Swaps in a sibling export's copy of a page when it holds every region of ours at a larger
 * original size (the player rig carries small stand-ins of the weapon rigs' art; the game draws
 * the weapon rigs'). Placeholder images (not the size their atlas says) are never taken.
 */
const siblingCache = new Map<string, { dir: string; pages: AtlasPageText[] }[]>();

/** Every export next to `dir` (read once per folder), with its atlas pages. */
function siblingsOf(root: string) {
  let found = siblingCache.get(root);
  if (!found) {
    found = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(root, e.name))
      .filter((d) => existsSync(join(d, `${basename(d)}.atlas`)))
      .map((d) => ({
        dir: d,
        pages: splitAtlas(readFileSync(join(d, `${basename(d)}.atlas`), "utf8")),
      }));
    siblingCache.set(root, found);
  }
  return found;
}

function fullerPages(dir: string, pages: AtlasPageText[], parse: (t: string) => Atlas) {
  const own = dir.replace(/\/$/, "");
  const siblings = siblingsOf(dirname(own)).filter((s) => s.dir !== own);
  const swapped: string[] = [];
  const out = pages.map((page) => {
    const ours = parse(page.text);
    for (const s of siblings) {
      const theirs = s.pages.find((p) => p.name === page.name);
      const image = join(s.dir, "images", page.name);
      if (!theirs || !existsSync(image)) continue;
      const atlas = parse(theirs.text);
      const larger = [...ours.regions.values()].every((r) => {
        const t = atlas.regions.get(r.name);
        return t !== undefined && t.origW > r.origW && t.origH > r.origH;
      });
      const [w, h] = pngSize(image);
      const fits = atlas.pages[0]?.width === w && atlas.pages[0]?.height === h;
      if (larger && fits) {
        swapped.push(`${page.name} (${s.dir.split("/").pop()})`);
        return { ...theirs, from: s.dir };
      }
    }
    return page;
  });
  return { pages: out, swapped };
}

type Runtime = typeof import("../src/core/rig/index");
let loaded: Promise<{ rig: Runtime; close: () => Promise<void> }> | null = null;

/** Mosim's rig runtime, loaded once per run. */
async function runtime(): Promise<Runtime> {
  loaded ??= (async () => {
    const server = await createServer({
      configFile: false,
      logLevel: "silent",
      root: join(here, ".."),
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
    });
    const rig = (await server.ssrLoadModule("/src/core/rig/index.ts")) as Runtime;
    return { rig, close: () => server.close() };
  })();
  return (await loaded).rig;
}

async function closeRuntime() {
  if (loaded) await (await loaded).close();
  loaded = null;
}

/** A software render of the rig wearing `wear`, `move` at `time` (or the setup pose). */
async function render(
  json: J,
  atlasText: string,
  imagesDir: string,
  wear: string[],
  frames: { move?: string; time: number }[],
  size: [number, number],
): Promise<Uint8Array> {
  const R = await runtime();
  const data = R.fromSpineJson(json, "demo");
  const atlas = R.parseAtlas(atlasText);
  const rig = new R.Rig(data);
  rig.wear(wear);
  const pages = new Map<string, import("../src/core/rig/raster").Bitmap>();
  const used = new Set<string>();
  const cells: import("../src/core/rig/draw").DrawCommand[][] = [];
  for (const f of frames) {
    rig.pose();
    const clip = f.move ? data.clip(f.move) : null;
    if (f.move && !clip) throw new Error(`no move ${f.move}`);
    if (clip) R.applyClip(rig, clip, f.time, { pieces: true });
    rig.update(0, "off");
    const list = R.drawList(rig, (img) => atlas.regions.get(img));
    for (const c of list) if (c.kind === "draw") used.add(c.page);
    cells.push(list);
  }
  for (const page of used) {
    const file = join(imagesDir, page);
    if (!existsSync(file)) continue;
    pages.set(page, R.decodePng(new Uint8Array(readFileSync(file)), zlib));
  }
  const [w, h] = size;
  const sheet = R.blank(w * cells.length, h);
  for (const list of cells) {
    const drawn = list.filter((c) => c.kind !== "draw" || pages.has(c.page));
    const b = R.drawBounds(drawn) ?? { x: -100, y: 0, width: 200, height: 400 };
    const zoom = Math.min(w / b.width, h / b.height) * 0.9;
    const target = R.blank(w, h);
    R.rasterize(target, drawn, { x: b.x + b.width / 2, y: b.y + b.height / 2, zoom }, { pages });
    R.paste(sheet, target, cells.indexOf(list) * w, 0);
  }
  return R.encodePng(R.straight(sheet), zlib);
}

/** Builds one pack from an export folder; returns a one-line summary. */
async function pack(dir: string, outDir: string, spec: Spec, json: J): Promise<string> {
  const name = basename(dir.replace(/\/$/, ""));
  const first = spec.looks[0];
  if (!first) throw new Error("a demo needs at least one look");
  const R = await runtime();
  const support = R.supportSkins(json);
  const trimmed = trimSkeleton(
    json,
    new Set([...spec.keep, ...spec.looks.flatMap((l) => l.wear), ...support]),
  );
  for (const look of spec.looks)
    for (const m of look.highlights)
      if (!obj(trimmed.animations)[m]) throw new Error(`${look.name}: no move ${m}`);
  const images = new Set<string>();
  for (const s of arr(trimmed.skins)) for (const i of skinImages(s)) images.add(i);
  const { pages, swapped } = fullerPages(
    dir,
    splitAtlas(readFileSync(join(dir, `${name}.atlas`), "utf8")).filter((p) =>
      p.regions.some((r) => images.has(r)),
    ),
    R.parseAtlas,
  );
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "images"), { recursive: true });
  const atlasText = `${pages.map((p) => p.text).join("\n\n")}\n`;
  writeFileSync(join(outDir, "rig.atlas"), atlasText);
  // Pages the export lacks stay out: the player names them as missing.
  const missing: string[] = [];
  for (const p of pages) {
    const from = join(p.from ?? dir, "images", p.name);
    if (existsSync(from)) copyFileSync(from, join(outDir, "images", p.name));
    else missing.push(p.name);
  }
  writeFileSync(join(outDir, "rig.json.gz"), gzipSync(JSON.stringify(trimmed), { level: 9 }));
  const thumb = await render(
    trimmed,
    atlasText,
    join(outDir, "images"),
    first.wear,
    [{ move: first.highlights[0] ?? "", time: 0 }],
    [360, 480],
  );
  writeFileSync(join(outDir, "thumb.png"), thumb);
  const skins = arr(trimmed.skins).map((s) => String(s.name));
  const meta = {
    id: spec.id,
    name: spec.name,
    about: spec.about,
    looks: spec.looks,
    stats: {
      joints: arr(trimmed.bones).length,
      dangles: arr(trimmed.physics).length,
      reaches: arr(trimmed.ik).length,
      pieces: arr(trimmed.slots).length,
      outfits: skins.filter((s) => s !== "default").length,
      moves: Object.keys(obj(trimmed.animations)).length,
      fps: 30,
    },
  };
  writeFileSync(join(outDir, "demo.json"), `${JSON.stringify(meta, null, 2)}\n`);
  console.log(await character(outDir));
  return `${spec.id}: ${meta.stats.joints} joints, ${meta.stats.dangles} dangles, ${meta.stats.moves} moves, ${pages.length} pages${missing.length ? ` (${missing.length} missing)` : ""}; under every dress: ${[...support].join(", ") || "none"}; full-size art from sibling rigs: ${swapped.join(", ") || "none"}`;
}

/**
 * Writes `<pack>/character/`: the pack's rig turned into a Mosim character by the runtime's
 * converter (`RigConverter`), wearing the first look. Returns a one-line summary.
 */
async function character(packDir: string): Promise<string> {
  const R = await runtime();
  const meta = JSON.parse(readFileSync(join(packDir, "demo.json"), "utf8")) as {
    id: string;
    looks: Look[];
  };
  const json = JSON.parse(
    new TextDecoder().decode(gunzipSync(readFileSync(join(packDir, "rig.json.gz")))),
  ) as J;
  const atlas = R.parseAtlas(readFileSync(join(packDir, "rig.atlas"), "utf8"));
  const pages = new Map<string, import("../src/core/rig/raster").Bitmap>();
  for (const p of atlas.pages) {
    const file = join(packDir, "images", p.name);
    if (existsSync(file)) pages.set(p.name, R.decodePng(new Uint8Array(readFileSync(file)), zlib));
  }
  const data = R.fromSpineJson(json, meta.id);
  const conv = new R.RigConverter(data, {
    resolve: (img) => atlas.regions.get(img),
    pages,
    base: meta.looks[0]?.wear ?? [],
  });
  const out = join(packDir, "character");
  const staging = join(packDir, ".character");
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(join(staging, "parts"), { recursive: true });
  mkdirSync(join(staging, "moves"), { recursive: true });
  writeFileSync(join(staging, "body.json"), JSON.stringify(conv.body));
  for (const [path, bitmap] of conv.parts()) {
    mkdirSync(dirname(join(staging, path)), { recursive: true });
    writeFileSync(join(staging, path), R.encodePng(bitmap, zlib));
  }
  // The art is finished: the scene comes approved.
  const scene = conv.scene;
  if (scene) {
    writeFileSync(
      join(staging, "scene.json"),
      JSON.stringify({ ...scene, approved: new Date().toISOString() }),
    );
  }
  const moves: Record<string, string> = {};
  for (const clip of conv.clipNames) {
    const move = conv.move(clip);
    if (!move) continue;
    moves[clip] = move.name;
    writeFileSync(join(staging, "moves", `${move.name}.move.json`), JSON.stringify(move));
  }
  // Which outfit each of the pack's own outfit names became, and each move's new name.
  writeFileSync(
    join(staging, "import.json"),
    `${JSON.stringify({ outfits: Object.fromEntries(conv.outfits), moves, notes: conv.notes }, null, 2)}\n`,
  );
  rmSync(out, { recursive: true, force: true });
  renameSync(staging, out);
  const [w, h] = conv.body.canvas ?? [0, 0];
  return `${meta.id}: character ${conv.body.joints.length} joints, ${conv.body.pieces.length} pieces, ${conv.partPaths.length} parts on ${w}×${h}, ${Object.keys(moves).length} moves${conv.notes.length ? `; ${conv.notes.join("; ")}` : ""}`;
}

/** A pack id from a skeleton name: lowercase words joined by `-` (`monster_3201` → `monster-3201`). */
export function demoId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Moves worth showing first, in this order; then the rest in file order. */
const SHOWCASE = [/idle/, /run|walk|move/, /attack|skill|atk/, /hit/, /die|death/];

/**
 * A spec read from the rig itself: one look per outfit (or the default skin), and up to six
 * moves to show (idle, run, attack, hit, die first).
 */
export function autoSpec(name: string, json: J): Spec {
  const [kind, prefix] = kindOf(name);
  const moves = Object.keys(obj(json.animations));
  const picked: string[] = [];
  for (const re of SHOWCASE) {
    const m = moves.find((n) => re.test(n.toLowerCase()) && !picked.includes(n));
    if (m) picked.push(m);
  }
  for (const m of moves) if (picked.length < 6 && !picked.includes(m)) picked.push(m);
  const highlights = picked.slice(0, 6);
  const outfits = arr(json.skins)
    .map((s) => String(s.name))
    .filter((s) => s !== "default");
  const looks = outfits.length
    ? outfits.slice(0, 8).map((s) => ({ name: s, wear: [s], highlights }))
    : [{ name: "Default", wear: [], highlights }];
  const rest = name.slice(prefix).replace(/_/g, " ").trim();
  const label = rest ? `${kind} ${rest}` : kind;
  return {
    id: demoId(name),
    name: label,
    about: `${kind} from the reference game (study only): ${moves.length} moves, ${outfits.length || 1} outfit${outfits.length === 1 ? "" : "s"}.`,
    keep: outfits,
    looks,
  };
}

/** What a skeleton is, from its name: `[kind, length of the name prefix that says so]`. */
function kindOf(name: string): [string, number] {
  const n = name.toLowerCase();
  for (const [p, k] of [
    ["npc_illustration", "NPC portrait"],
    ["monster", "Monster"],
    ["npc", "NPC"],
    ["pet", "Pet"],
    ["summons", "Summon"],
    ["character", "Player"],
  ] as const)
    if (n.startsWith(p)) return [k, p.length];
  return ["Rig", 0];
}

async function main() {
  const args = process.argv.slice(2);
  try {
    if (args[0] === "--preview") {
      const [, dir = "", out = "", skins = "", move] = args;
      const name = basename(dir.replace(/\/$/, ""));
      const json = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as J;
      const atlas = readFileSync(join(dir, `${name}.atlas`), "utf8");
      const looks = skins.split(";").map((s) => s.split(",").filter(Boolean));
      const frames = move ? [0, 0.3, 0.6, 0.9].map((time) => ({ move, time })) : [{ time: 0 }];
      const parts: Uint8Array[] = [];
      for (const wear of looks)
        parts.push(await render(json, atlas, join(dir, "images"), wear, frames, [240, 360]));
      for (const [i, p] of parts.entries()) writeFileSync(out.replace(/\.png$/, `-${i}.png`), p);
      return;
    }
    if (args[0] === "--character") {
      const [, root = "", ...only] = args;
      const ids = only.length
        ? only
        : readdirSync(root, { withFileTypes: true })
            .filter((e) => e.isDirectory() && existsSync(join(root, e.name, "demo.json")))
            .map((e) => e.name)
            .sort();
      const failed: string[] = [];
      for (const id of ids) {
        try {
          console.log(await character(join(root, id)));
        } catch (e) {
          failed.push(id);
          console.log(`${id}: FAILED ${(e as Error).stack ?? (e as Error).message}`);
        }
      }
      console.log(`${ids.length - failed.length} characters made; ${failed.length} failed`);
      return;
    }
    if (args[0] === "--auto") {
      const [, root = "", outRoot = "", ...only] = args;
      const names = only.length
        ? only
        : readdirSync(root, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name)
            .sort();
      let made = 0;
      const failed: string[] = [];
      for (const name of names) {
        const dir = join(root, name);
        const file = join(dir, `${name}.json`);
        if (!existsSync(file) || !existsSync(join(dir, `${name}.atlas`))) continue;
        try {
          const json = JSON.parse(readFileSync(file, "utf8")) as J;
          const spec = autoSpec(name, json);
          console.log(await pack(dir, join(outRoot, spec.id), spec, json));
          made++;
        } catch (e) {
          failed.push(`${name}: ${(e as Error).message}`);
          console.log(`${name}: FAILED ${(e as Error).message}`);
        }
      }
      console.log(`${made} packs in ${outRoot}; ${failed.length} failed`);
      return;
    }
    const [dir = "", outDir = "", specPath = ""] = args;
    const name = basename(dir.replace(/\/$/, ""));
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as Spec;
    const json = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as J;
    console.log(await pack(dir, outDir, spec, json));
  } finally {
    await closeRuntime();
  }
}

await main();
