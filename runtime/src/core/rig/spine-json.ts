/**
 * Spine 4.2 and 3.8 JSON → Mosim rig, in memory (doc 19, Reference demo; doc 19, engine split
 * fixtures; later "Import from Spine").
 *
 * Written for Mosim's model; Spine's own runtime is only a learning source (doc 19, engine split).
 * Moves are converted on first use, since a reference rig can hold hundreds of them.
 *
 * 3.8 differs in names (`angle`, `rotateMix`…, `color`/`twoColor` keys, `deform` under the
 * move), in curves (one 0..1 bezier `curve, c2, c3, c4` for all of a key's values) and in
 * rotation keys (each step turns the short way). Both become the same Mosim clip.
 */

import {
  type Blend,
  type ClipData,
  type Curve,
  DANGLE_KEYS,
  type DangleData,
  type DangleKey,
  type DangleTrack,
  emptyClip,
  type FollowData,
  type Inherit,
  type JointData,
  type JointTrack,
  type Keys,
  type Look,
  type OutfitData,
  type PathData,
  type PathPosition,
  type PathRotate,
  type PathSpacing,
  type PathTrack,
  type PieceData,
  type PieceTrack,
  type ReachData,
  type Rgba,
  type RigData,
  WHITE,
} from "./model";

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
/**
 * Key times as Spine keeps them (32-bit floats): a frame landing exactly on a key's time
 * (0.6 s at 60 fps) then switches on the same frame the official runtime does.
 */
const keyTime = (v: unknown) => Math.fround(num(v, 0));

export function parseColor(hex: unknown, fallback: Rgba = WHITE): Rgba {
  if (typeof hex !== "string" || hex.length < 6) return [...fallback] as Rgba;
  const c = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16) / 255;
  return [c(0), c(2), c(4), hex.length >= 8 ? c(6) : 1];
}

const INHERITS: Inherit[] = [
  "normal",
  "onlyTranslation",
  "noRotationOrReflection",
  "noScale",
  "noScaleOrReflection",
];

const BLENDS: Blend[] = ["normal", "additive", "multiply", "screen"];
const POSITIONS: PathPosition[] = ["fixed", "percent"];
const SPACINGS: PathSpacing[] = ["length", "fixed", "percent", "proportional"];
const ROTATES: PathRotate[] = ["tangent", "chain", "chainScale"];
const pick = <T extends string>(list: T[], v: unknown, d: T): T =>
  list.includes(v as T) ? (v as T) : d;

/**
 * Skins the moves need under any dress: none of their attachments is a slot's setup attachment,
 * and some attachment the moves switch to is in that skin only (expression faces, held props).
 * Without them those moves show nothing there (closed eyes vanish).
 */
export function supportSkins(json: unknown): Set<string> {
  const root = obj(json);
  const setup = new Set<string>();
  for (const raw of arr(root.slots)) {
    const s = obj(raw);
    if (typeof s.attachment === "string") setup.add(`${str(s.name)}\n${s.attachment}`);
  }
  const keyed = new Set<string>();
  for (const anim of Object.values(obj(root.animations))) {
    for (const [slot, tl] of Object.entries(obj(obj(anim).slots))) {
      for (const k of arr(obj(tl).attachment)) {
        const n = obj(k).name;
        if (typeof n === "string") keyed.add(`${slot}\n${n}`);
      }
    }
  }
  const owners = new Map<string, string[]>();
  const skins = new Map<string, string[]>();
  for (const raw of arr(root.skins)) {
    const s = obj(raw);
    const name = str(s.name);
    if (name === "default") continue;
    const keys: string[] = [];
    for (const [slot, entries] of Object.entries(obj(s.attachments))) {
      for (const key of Object.keys(obj(entries))) keys.push(`${slot}\n${key}`);
    }
    skins.set(name, keys);
    for (const k of keys) owners.set(k, [...(owners.get(k) ?? []), name]);
  }
  const out = new Set<string>();
  for (const [name, keys] of skins) {
    if (keys.some((k) => setup.has(k))) continue;
    if (keys.some((k) => keyed.has(k) && owners.get(k)?.length === 1)) out.add(name);
  }
  return out;
}

/** Whether a skeleton JSON was written by Spine 3.x (3.8 samples). */
export function isSpine3(json: unknown): boolean {
  return str(obj(obj(json).skeleton).spine).startsWith("3.");
}

/** Reads a Spine 4.x or 3.8 skeleton JSON (already parsed). */
export function fromSpineJson(json: unknown, name = "rig"): RigData {
  const root = obj(json);
  const v3 = isSpine3(json);
  const support = supportSkins(json);
  const skeleton = obj(root.skeleton);
  const jointIndex = new Map<string, number>();
  const joints: JointData[] = arr(root.bones).map((raw, i) => {
    const b = obj(raw);
    const n = str(b.name);
    jointIndex.set(n, i);
    const parent = b.parent === undefined ? -1 : (jointIndex.get(str(b.parent)) ?? -1);
    const inherit = str(b.inherit ?? b.transform, "normal") as Inherit;
    return {
      name: n,
      parent,
      x: num(b.x, 0),
      y: num(b.y, 0),
      rotate: num(b.rotation, 0),
      scaleX: num(b.scaleX, 1),
      scaleY: num(b.scaleY, 1),
      shearX: num(b.shearX, 0),
      shearY: num(b.shearY, 0),
      length: num(b.length, 0),
      inherit: INHERITS.includes(inherit) ? inherit : "normal",
      outfit: bool(b.skin, false),
      ...(typeof b.color === "string" ? { color: b.color } : {}),
    };
  });
  const pieceIndex = new Map<string, number>();
  const pieces: PieceData[] = arr(root.slots).map((raw, i) => {
    const s = obj(raw);
    const n = str(s.name);
    pieceIndex.set(n, i);
    const blend = str(s.blend, "normal") as Blend;
    return {
      name: n,
      joint: jointIndex.get(str(s.bone)) ?? 0,
      color: parseColor(s.color),
      look: typeof s.attachment === "string" ? s.attachment : null,
      blend: BLENDS.includes(blend) ? blend : "normal",
      ...(typeof s.dark === "string" ? { dark: parseColor(s.dark) } : {}),
    };
  });
  const reachIndex = new Map<string, number>();
  const reaches: ReachData[] = arr(root.ik).map((raw, i) => {
    const k = obj(raw);
    reachIndex.set(str(k.name), i);
    return {
      name: str(k.name),
      order: num(k.order, 0),
      joints: arr(k.bones).map((b) => jointIndex.get(str(b)) ?? 0),
      target: jointIndex.get(str(k.target)) ?? 0,
      mix: num(k.mix, 1),
      bend: bool(k.bendPositive, true) ? 1 : -1,
      softness: num(k.softness, 0),
      compress: bool(k.compress, false),
      stretch: bool(k.stretch, false),
      outfit: bool(k.skin, false),
    };
  });
  const followIndex = new Map<string, number>();
  const follows: FollowData[] = arr(root.transform).map((raw, i) => {
    const t = obj(raw);
    followIndex.set(str(t.name), i);
    const mixX = num(v3 ? t.translateMix : t.mixX, 1);
    const mixScaleX = num(v3 ? t.scaleMix : t.mixScaleX, 1);
    return {
      name: str(t.name),
      order: num(t.order, 0),
      joints: arr(t.bones).map((b) => jointIndex.get(str(b)) ?? 0),
      target: jointIndex.get(str(t.target)) ?? 0,
      local: bool(t.local, false),
      relative: bool(t.relative, false),
      offset: {
        rotate: num(t.rotation, 0),
        x: num(t.x, 0),
        y: num(t.y, 0),
        scaleX: num(t.scaleX, 0),
        scaleY: num(t.scaleY, 0),
        shearY: num(t.shearY, 0),
      },
      mix: {
        rotate: num(v3 ? t.rotateMix : t.mixRotate, 1),
        x: mixX,
        y: v3 ? mixX : num(t.mixY, mixX),
        scaleX: mixScaleX,
        scaleY: v3 ? mixScaleX : num(t.mixScaleY, mixScaleX),
        shearY: num(v3 ? t.shearMix : t.mixShearY, 1),
      },
      outfit: bool(t.skin, false),
    };
  });
  const dangleIndex = new Map<string, number>();
  const dangles: DangleData[] = arr(root.physics).map((raw, i) => {
    const p = obj(raw);
    dangleIndex.set(str(p.name), i);
    return {
      name: str(p.name),
      order: num(p.order, 0),
      joint: jointIndex.get(str(p.bone)) ?? 0,
      x: num(p.x, 0),
      y: num(p.y, 0),
      rotate: num(p.rotate, 0),
      scaleX: num(p.scaleX, 0),
      shearX: num(p.shearX, 0),
      limit: num(p.limit, 5000),
      fps: num(p.fps, 60),
      inertia: num(p.inertia, 1),
      strength: num(p.strength, 100),
      damping: num(p.damping, 1),
      mass: num(p.mass, 1),
      wind: num(p.wind, 0),
      gravity: num(p.gravity, 0),
      mix: num(p.mix, 1),
      outfit: bool(p.skin, false),
      ...globalKeys(p),
    };
  });

  const pathIndex = new Map<string, number>();
  const paths: PathData[] = arr(root.path).map((raw, i) => {
    const p = obj(raw);
    pathIndex.set(str(p.name), i);
    const mixX = num(v3 ? p.translateMix : p.mixX, 1);
    return {
      name: str(p.name),
      order: num(p.order, 0),
      joints: arr(p.bones).map((b) => jointIndex.get(str(b)) ?? 0),
      piece: pieceIndex.get(str(p.target)) ?? 0,
      positionMode: pick(POSITIONS, p.positionMode, "percent"),
      spacingMode: pick(SPACINGS, p.spacingMode, "length"),
      rotateMode: pick(ROTATES, p.rotateMode, "tangent"),
      rotate: num(p.rotation, 0),
      position: num(p.position, 0),
      spacing: num(p.spacing, 0),
      mix: {
        rotate: num(v3 ? p.rotateMix : p.mixRotate, 1),
        x: mixX,
        y: v3 ? mixX : num(p.mixY, mixX),
      },
      outfit: bool(p.skin, false),
    };
  });

  const outfits: OutfitData[] = [];
  const linked: Linked[] = [];
  for (const raw of arr(root.skins)) {
    const s = obj(raw);
    const looks = new Map<number, Map<string, Look>>();
    for (const [slotName, entries] of Object.entries(obj(s.attachments))) {
      const piece = pieceIndex.get(slotName);
      if (piece === undefined) continue;
      const map = new Map<string, Look>();
      for (const [key, raw] of Object.entries(obj(entries))) {
        const a = obj(raw);
        if (str(a.type) === "linkedmesh" || (str(a.type) === "mesh" && a.parent !== undefined)) {
          linked.push({
            outfit: str(s.name),
            piece,
            key,
            parent: str(a.parent),
            from: typeof a.skin === "string" ? a.skin : "default",
            deform: bool(a.timelines ?? a.deform, true),
            raw: a,
          });
          continue;
        }
        const look = readLook(a, key, pieceIndex);
        if (look) map.set(key, look);
      }
      looks.set(piece, map);
    }
    const outfit: OutfitData = {
      name: str(s.name),
      looks,
      joints: arr(s.bones)
        .map((b) => jointIndex.get(str(b)))
        .filter((i): i is number => i !== undefined),
      reaches: arr(s.ik)
        .map((b) => reachIndex.get(str(b)))
        .filter((i): i is number => i !== undefined),
      follows: arr(s.transform)
        .map((b) => followIndex.get(str(b)))
        .filter((i): i is number => i !== undefined),
      dangles: arr(s.physics)
        .map((b) => dangleIndex.get(str(b)))
        .filter((i): i is number => i !== undefined),
      paths: arr(s.path)
        .map((b) => pathIndex.get(str(b)))
        .filter((i): i is number => i !== undefined),
    };
    if (support.has(outfit.name)) outfit.support = true;
    if (outfit.name === "default") outfits.unshift(outfit);
    else outfits.push(outfit);
  }
  if (outfits[0]?.name !== "default") {
    outfits.unshift({
      name: "default",
      looks: new Map(),
      joints: [],
      reaches: [],
      follows: [],
      dangles: [],
    });
  }
  const shares = linkMeshes(linked, outfits);

  const animations = obj(root.animations);
  const clipNames = Object.keys(animations);
  const built = new Map<string, ClipData | null>();
  const ctx: Ctx = {
    v3,
    jointIndex,
    pieceIndex,
    reachIndex,
    followIndex,
    dangleIndex,
    pathIndex,
    paths,
    pieces,
    shares,
    events: obj(root.events),
  };
  const rig: RigData = {
    name,
    fps: num(skeleton.fps, 30),
    joints,
    pieces,
    outfits,
    reaches,
    follows,
    dangles,
    ...(paths.length ? { paths } : {}),
    clipNames,
    referenceScale: num(skeleton.referenceScale, 100),
    clip(clipName: string) {
      if (!built.has(clipName)) {
        const raw = animations[clipName];
        built.set(clipName, raw === undefined ? null : readClip(clipName, obj(raw), ctx));
      }
      return built.get(clipName) ?? null;
    },
  };
  if (skeleton.width !== undefined) {
    rig.bounds = {
      x: num(skeleton.x, 0),
      y: num(skeleton.y, 0),
      width: num(skeleton.width, 0),
      height: num(skeleton.height, 0),
    };
  }
  return rig;
}

/** Settings a physics constraint takes from the move's all-constraints keys (`inertiaGlobal`…). */
function globalKeys(p: J): { global?: DangleKey[] } {
  const global = DANGLE_KEYS.filter((k) => p[`${k}Global`] === true);
  return global.length ? { global } : {};
}

/** A mesh look that reuses another mesh's shape with its own image (Spine's linked mesh). */
interface Linked {
  outfit: string;
  piece: number;
  key: string;
  parent: string;
  /** Outfit holding the parent mesh. */
  from: string;
  /** Plays the parent's deform keys. */
  deform: boolean;
  raw: J;
}

/**
 * Gives each linked look its parent mesh's shape (vertices, weights, triangles, UVs) with its own
 * image and colour. Returns, per piece, the looks that play another look's deform keys.
 */
function linkMeshes(linked: Linked[], outfits: OutfitData[]): Map<number, Map<string, string[]>> {
  const shares = new Map<number, Map<string, string[]>>();
  const find = (name: string) => outfits.find((o) => o.name === name);
  for (const l of linked) {
    const parent = find(l.from)?.looks.get(l.piece)?.get(l.parent);
    const outfit = find(l.outfit);
    if (parent?.type !== "mesh" || !outfit) continue;
    let looks = outfit.looks.get(l.piece);
    if (!looks) {
      looks = new Map();
      outfit.looks.set(l.piece, looks);
    }
    looks.set(l.key, {
      ...parent,
      image: str(l.raw.path, str(l.raw.name, l.key)),
      width: num(l.raw.width, parent.width),
      height: num(l.raw.height, parent.height),
      color: parseColor(l.raw.color),
    });
    if (!l.deform) continue;
    const byPiece = shares.get(l.piece) ?? new Map<string, string[]>();
    byPiece.set(l.parent, [...(byPiece.get(l.parent) ?? []), l.key]);
    shares.set(l.piece, byPiece);
  }
  return shares;
}

/** Splits weighted vertex data into Mosim's flat `n, (joint, x, y, w) × n` (already that shape). */
function vertexData(raw: unknown[], count: number): { vertices?: number[]; weights?: number[] } {
  const values = raw.map((v) => num(v, 0));
  if (values.length === count * 2) return { vertices: values };
  return { weights: values };
}

function readLook(a: J, key: string, pieceIndex: Map<string, number>): Look | null {
  const type = str(a.type, "region");
  const image = str(a.path, str(a.name, key));
  const color = parseColor(a.color);
  switch (type) {
    case "region":
      return {
        type: "region",
        image,
        x: num(a.x, 0),
        y: num(a.y, 0),
        rotate: num(a.rotation, 0),
        scaleX: num(a.scaleX, 1),
        scaleY: num(a.scaleY, 1),
        width: num(a.width, 32),
        height: num(a.height, 32),
        color,
      };
    case "mesh": {
      const uvs = arr(a.uvs).map((v) => num(v, 0));
      const count = uvs.length / 2;
      return {
        type: "mesh",
        image,
        uvs,
        triangles: arr(a.triangles).map((v) => num(v, 0)),
        count,
        hull: num(a.hull, 0),
        width: num(a.width, 0),
        height: num(a.height, 0),
        color,
        ...vertexData(arr(a.vertices), count),
        ...(Array.isArray(a.edges) ? { edges: a.edges.map((v) => num(v, 0)) } : {}),
      };
    }
    case "point":
      return { type: "point", x: num(a.x, 0), y: num(a.y, 0), rotate: num(a.rotation, 0) };
    case "clipping": {
      const count = num(a.vertexCount, 0);
      return {
        type: "clip",
        end: pieceIndex.get(str(a.end)) ?? -1,
        count,
        ...vertexData(arr(a.vertices), count),
      };
    }
    case "path": {
      const count = num(a.vertexCount, 0);
      return {
        type: "path",
        count,
        closed: bool(a.closed, false),
        even: bool(a.constantSpeed, true),
        lengths: arr(a.lengths).map((v) => num(v, 0)),
        ...vertexData(arr(a.vertices), count),
      };
    }
    case "boundingbox": {
      const count = num(a.vertexCount, 0);
      return { type: "box", count, ...vertexData(arr(a.vertices), count) };
    }
    default:
      return null;
  }
}

interface Ctx {
  /** Spine 3.x names and curves. */
  v3: boolean;
  jointIndex: Map<string, number>;
  pieceIndex: Map<string, number>;
  reachIndex: Map<string, number>;
  followIndex: Map<string, number>;
  dangleIndex: Map<string, number>;
  pathIndex: Map<string, number>;
  paths: PathData[];
  pieces: PieceData[];
  /** piece → look → linked looks that play its deform keys. */
  shares: Map<number, Map<string, string[]>>;
  /** Event defaults (`int`, `float`, `string`) by name. */
  events: J;
}

/**
 * How a key's values change towards the next key. 4.x: `"stepped"` or absolute handles, 4 per
 * value; `shared` keys (deform) hold one handle pair whose values are 0..1 of the change.
 * 3.x: `"stepped"` or `curve, c2, c3, c4`, one 0..1 bezier (time and change) for every value.
 * Relative handles are kept here and made absolute by `absolute` once the next key is known.
 */
type RawCurve = Curve | { rel: number[]; timesAbs: boolean };

function curveOf(k: J, v3: boolean, shared: boolean): RawCurve {
  const c = k.curve;
  if (c === "stepped") return 1;
  if (v3) {
    if (typeof c !== "number") return 0;
    return { rel: [c, num(k.c2, 0), num(k.c3, 1), num(k.c4, 1)], timesAbs: false };
  }
  if (!Array.isArray(c)) return 0;
  const h = c.map((v) => num(v, 0));
  return shared ? { rel: h.slice(0, 4), timesAbs: true } : h;
}

/** Absolute handles for every value from a relative bezier between keys `i` and `i + 1`. */
function absolute(keys: Keys, i: number, rel: number[], timesAbs: boolean): number[] {
  const { n, times, values } = keys;
  const t0 = times[i] ?? 0;
  const t3 = times[i + 1] ?? t0;
  const span = t3 - t0;
  const [x1 = 0, y1 = 0, x2 = 1, y2 = 1] = rel;
  const ta = timesAbs ? x1 : t0 + x1 * span;
  const tb = timesAbs ? x2 : t0 + x2 * span;
  const out = new Array<number>(n * 4);
  for (let k = 0; k < n; k++) {
    const v0 = values[i * n + k] ?? 0;
    const dv = (values[(i + 1) * n + k] ?? v0) - v0;
    out[k * 4] = ta;
    out[k * 4 + 1] = v0 + y1 * dv;
    out[k * 4 + 2] = tb;
    out[k * 4 + 3] = v0 + y2 * dv;
  }
  return out;
}

/**
 * Keys with `n` values read by `read(key)`. `turns`: 3.x rotation, where each step goes the
 * short way round, so each value is moved by whole turns to sit within 180° of the one before.
 */
function keys(
  list: unknown[],
  n: number,
  read: (k: J) => number[],
  v3 = false,
  opts: { shared?: boolean; turns?: boolean } = {},
): Keys {
  const times = new Float64Array(list.length);
  const values = new Float64Array(list.length * n);
  const raw: RawCurve[] = [];
  list.forEach((item, i) => {
    const k = obj(item);
    times[i] = keyTime(k.time);
    const v = read(k);
    for (let j = 0; j < n; j++) {
      let x = v[j] ?? 0;
      if (opts.turns && i > 0) {
        const prev = values[(i - 1) * n + j] ?? 0;
        x = prev + wrap180(x - prev);
      }
      values[i * n + j] = x;
    }
    raw.push(curveOf(k, v3, opts.shared ?? false));
  });
  const out: Keys = { n, times, values, curves: [] };
  out.curves = raw.map((c, i) => {
    if (typeof c === "number" || Array.isArray(c)) return c;
    if (i + 1 >= list.length) return 0;
    return absolute(out, i, c.rel, c.timesAbs);
  });
  return out;
}

/** An angle change moved by whole turns into -180..180. */
function wrap180(d: number): number {
  return d - 360 * Math.round(d / 360);
}

function readClip(name: string, a: J, ctx: Ctx): ClipData {
  const clip = emptyClip(name, 0);
  let end = 0;
  const seen = (k: Keys) => {
    const last = k.times[k.times.length - 1];
    if (last !== undefined && last > end) end = last;
    return k;
  };

  for (const [bone, timelines] of Object.entries(obj(a.bones))) {
    const joint = ctx.jointIndex.get(bone);
    if (joint === undefined) continue;
    const t = obj(timelines);
    const track: JointTrack = {};
    const v3 = ctx.v3;
    const one = (key: string, d: number) =>
      seen(keys(arr(t[key]), 1, (k) => [num(k.value, d)], v3));
    const two = (key: string, d: number) =>
      seen(keys(arr(t[key]), 2, (k) => [num(k.x, d), num(k.y, d)], v3));
    if (t.rotate && v3)
      track.rotate = seen(keys(arr(t.rotate), 1, (k) => [num(k.angle, 0)], v3, { turns: true }));
    else if (t.rotate) track.rotate = one("rotate", 0);
    if (t.translate) track.translate = two("translate", 0);
    if (t.translatex) track.x = one("translatex", 0);
    if (t.translatey) track.y = one("translatey", 0);
    if (t.scale) track.scale = two("scale", 1);
    if (t.scalex) track.scaleX = one("scalex", 1);
    if (t.scaley) track.scaleY = one("scaley", 1);
    if (t.shear) track.shear = two("shear", 0);
    if (t.shearx) track.shearX = one("shearx", 0);
    if (t.sheary) track.shearY = one("sheary", 0);
    clip.joints.set(joint, track);
  }

  for (const [slot, timelines] of Object.entries(obj(a.slots))) {
    const piece = ctx.pieceIndex.get(slot);
    if (piece === undefined) continue;
    const t = obj(timelines);
    const track: PieceTrack = {};
    if (t.attachment) {
      const list = arr(t.attachment).map(obj);
      track.look = {
        times: list.map((k) => keyTime(k.time)),
        values: list.map((k) => (typeof k.name === "string" ? k.name : null)),
      };
      const last = track.look.times[track.look.times.length - 1] ?? 0;
      if (last > end) end = last;
    }
    const setup = ctx.pieces[piece]?.color ?? WHITE;
    // 3.x `color` is rgba and `twoColor` adds a dark tint; 4.x calls them `rgba`, and `rgba2` or
    // `rgb2` (light rgb only) with a dark tint.
    const two = ctx.v3 ? t.twoColor : (t.rgba2 ?? t.rgb2);
    const dark = ctx.pieces[piece]?.dark ?? WHITE;
    if (two)
      track.dark = seen(keys(arr(two), 3, (k) => parseColor(k.dark, dark).slice(0, 3), ctx.v3));
    const rgba = ctx.v3 ? (t.color ?? t.twoColor) : (t.rgba ?? t.rgba2);
    const light = rgba === t.twoColor || rgba === t.rgba2 ? "light" : "color";
    if (rgba) track.color = seen(keys(arr(rgba), 4, (k) => parseColor(k[light], setup), ctx.v3));
    else if (t.rgb2)
      track.color = seen(
        keys(arr(t.rgb2), 4, (k) => {
          const c = parseColor(k.light, setup);
          return [c[0], c[1], c[2], setup[3]];
        }),
      );
    else if (t.rgb)
      track.color = seen(
        keys(arr(t.rgb), 4, (k) => {
          const c = parseColor(k.color, setup);
          return [c[0], c[1], c[2], setup[3]];
        }),
      );
    else if (t.alpha)
      track.color = seen(
        keys(arr(t.alpha), 4, (k) => [setup[0], setup[1], setup[2], num(k.value, 1)]),
      );
    clip.pieces.set(piece, track);
  }

  for (const [ik, list] of Object.entries(obj(a.ik))) {
    const reach = ctx.reachIndex.get(ik);
    if (reach === undefined) continue;
    clip.reaches.set(
      reach,
      seen(
        keys(
          arr(list),
          3,
          (k) => [num(k.mix, 1), num(k.softness, 0), bool(k.bendPositive, true) ? 1 : -1],
          ctx.v3,
        ),
      ),
    );
  }

  for (const [tc, list] of Object.entries(obj(a.transform))) {
    const follow = ctx.followIndex.get(tc);
    if (follow === undefined) continue;
    clip.follows.set(
      follow,
      seen(
        keys(
          arr(list),
          6,
          (k) => {
            if (ctx.v3) {
              const t = num(k.translateMix, 1);
              const sc = num(k.scaleMix, 1);
              return [num(k.rotateMix, 1), t, t, sc, sc, num(k.shearMix, 1)];
            }
            const mx = num(k.mixX, 1);
            const msx = num(k.mixScaleX, 1);
            return [
              num(k.mixRotate, 1),
              mx,
              num(k.mixY, mx),
              msx,
              num(k.mixScaleY, msx),
              num(k.mixShearY, 1),
            ];
          },
          ctx.v3,
        ),
      ),
    );
  }

  for (const [pc, timelines] of Object.entries(obj(a.physics))) {
    const t = obj(timelines);
    const track: DangleTrack = {};
    for (const key of DANGLE_KEYS) {
      if (t[key]) track[key] = seen(keys(arr(t[key]), 1, (k) => [num(k.value, 0)]));
    }
    const resets = arr(t.reset).map((k) => keyTime(obj(k).time));
    for (const r of resets) if (r > end) end = r;
    if (resets.length) track.resets = resets;
    if (pc === "") {
      clip.danglesAll = track;
      continue;
    }
    const dangle = ctx.dangleIndex.get(pc);
    if (dangle !== undefined) clip.dangles.set(dangle, track);
  }

  for (const [pc, timelines] of Object.entries(obj(a.path))) {
    const path = ctx.pathIndex.get(pc);
    if (path === undefined) continue;
    const t = obj(timelines);
    const track: PathTrack = {};
    // 3.x names each value after its timeline; 4.x calls it `value`.
    const value = (k: J, name: string, d: number) =>
      num(ctx.v3 ? k[name] : (k.value ?? k[name]), d);
    if (t.position)
      track.position = seen(keys(arr(t.position), 1, (k) => [value(k, "position", 0)], ctx.v3));
    if (t.spacing)
      track.spacing = seen(keys(arr(t.spacing), 1, (k) => [value(k, "spacing", 0)], ctx.v3));
    if (t.mix)
      track.mix = seen(
        keys(
          arr(t.mix),
          3,
          (k) => {
            if (ctx.v3) {
              const tm = num(k.translateMix, 1);
              return [num(k.rotateMix, 1), tm, tm];
            }
            const mx = num(k.mixX, 1);
            return [num(k.mixRotate, 1), mx, num(k.mixY, mx)];
          },
          ctx.v3,
        ),
      );
    if (!clip.paths) clip.paths = new Map();
    clip.paths.set(path, track);
  }

  for (const [skin, slots] of Object.entries(obj(a.attachments ?? a.deform))) {
    for (const [slot, entries] of Object.entries(obj(slots))) {
      const piece = ctx.pieceIndex.get(slot);
      if (piece === undefined) continue;
      for (const [look, timelines] of Object.entries(obj(entries))) {
        const t = obj(timelines);
        const list = arr(t.deform ?? (Array.isArray(timelines) ? timelines : []));
        if (list.length === 0) continue;
        let n = 0;
        for (const raw of list) {
          const k = obj(raw);
          n = Math.max(n, num(k.offset, 0) + arr(k.vertices).length);
        }
        const deform = seen(
          keys(
            list,
            n,
            (k) => {
              const out = new Array<number>(n).fill(0);
              const off = num(k.offset, 0);
              arr(k.vertices).forEach((v, i) => {
                out[off + i] = num(v, 0);
              });
              return out;
            },
            ctx.v3,
            { shared: true },
          ),
        );
        clip.deforms.push({ outfit: skin, piece, look, keys: deform });
        for (const other of ctx.shares.get(piece)?.get(look) ?? []) {
          clip.deforms.push({ outfit: skin, piece, look: other, keys: deform });
        }
      }
    }
  }

  const order = arr(a.drawOrder ?? a.draworder).map(obj);
  if (order.length) {
    const count = ctx.pieces.length;
    clip.drawOrder = {
      times: order.map((k) => keyTime(k.time)),
      values: order.map((k) => {
        const offsets = arr(k.offsets).map(obj);
        if (offsets.length === 0) return null;
        return reorder(
          count,
          offsets
            .map((o) => ({
              piece: ctx.pieceIndex.get(str(o.slot)) ?? -1,
              offset: num(o.offset, 0),
            }))
            .filter((o) => o.piece >= 0),
        );
      }),
    };
    const last = clip.drawOrder.times[clip.drawOrder.times.length - 1] ?? 0;
    if (last > end) end = last;
  }

  clip.events = arr(a.events)
    .map(obj)
    .map((e) => {
      // Values left out take the event's defaults.
      const d = obj(ctx.events[str(e.name)]);
      const int = e.int ?? d.int;
      const float = e.float ?? d.float;
      const string = e.string ?? d.string;
      // Audio events: a sound path with its own loudness and left/right.
      const audio = typeof d.audio === "string" && d.audio !== "";
      const volume = audio ? num(e.volume ?? d.volume, 1) : undefined;
      const balance = audio ? num(e.balance ?? d.balance, 0) : undefined;
      return {
        t: keyTime(e.time),
        name: str(e.name),
        ...(int !== undefined ? { int: num(int, 0) } : {}),
        ...(float !== undefined ? { float: num(float, 0) } : {}),
        ...(string !== undefined ? { string: str(string) } : audio ? { string: str(d.audio) } : {}),
        ...(volume !== undefined ? { volume } : {}),
        ...(balance !== undefined ? { balance } : {}),
      };
    });
  for (const e of clip.events) if (e.t > end) end = e.t;
  clip.length = end;
  return clip;
}

/**
 * Draw order from moved pieces: each listed piece moves `offset` places from its setup index;
 * the rest keep their relative order in the free places.
 */
export function reorder(count: number, moved: { piece: number; offset: number }[]): number[] {
  const out = new Array<number>(count).fill(-1);
  const placed = new Set<number>();
  for (const m of [...moved].sort((a, b) => a.piece - b.piece)) {
    const at = Math.max(0, Math.min(count - 1, m.piece + m.offset));
    if (out[at] === -1) {
      out[at] = m.piece;
      placed.add(m.piece);
    }
  }
  let next = 0;
  for (let i = 0; i < count; i++) {
    if (placed.has(i)) continue;
    while (next < count && out[next] !== -1) next++;
    if (next < count) out[next] = i;
  }
  return out;
}
