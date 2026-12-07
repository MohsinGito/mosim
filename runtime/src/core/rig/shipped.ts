/**
 * The shipped rig (doc 19, "Use in game"): `characters/<id>.rig.json`, written by Mosim's bake
 * and never hand-edited. It holds the body as a rig (joints, pieces, looks, dangles, outfits),
 * every move solved into keyed channels (keys reduced to what the motion needs), beats as events
 * and one packed atlas page (a PNG data URL). The game plays it without any solver.
 */

import type { Region } from "./atlas";
import { type BuiltBody, TINT_SUFFIX } from "./body";
import {
  type ClipData,
  type ClipEvent,
  type DangleData,
  type DeformTrack,
  emptyClip,
  type FollowData,
  type JointData,
  type JointTrack,
  type Keys,
  keysOf,
  type Look,
  type OutfitData,
  type PathData,
  type PathTrack,
  type PieceData,
  type ReachData,
  type Rgba,
  type RigData,
} from "./model";

export const RIG_FORMAT = 1;

/** One channel group: times (seconds) then values (n per key), all linear between keys. */
export interface ShippedKeys {
  n: number;
  t: number[];
  v: number[];
}

export interface ShippedMove {
  kind: "loop" | "action" | "reaction";
  /** Seconds. */
  length: number;
  fps: number;
  /** Joint name → channel group → keys. */
  joints: Record<string, Partial<Record<"rotate" | "translate" | "scale" | "shear", ShippedKeys>>>;
  /** Piece name → stepped looks. */
  looks?: Record<string, { t: number[]; v: (string | null)[] }>;
  /** Piece name → rgba keys (n = 4). Holds are written as a key just before the next. */
  colors?: Record<string, ShippedKeys>;
  /** Draw order (piece names, back to front) held from each time; null is the body's order. */
  order?: { t: number[]; v: (string[] | null)[] };
  events?: ClipEvent[];
  /** Shape keys: offsets per vertex value (mesh look `look` of `piece` in `outfit`), n per key. */
  deforms?: { outfit: string; piece: string; look: string; keys: ShippedKeys }[];
  /** Piece name → dark tint rgb keys (n = 3), held like colours. */
  darks?: Record<string, ShippedKeys>;
  /** Path name → position, spacing (n = 1) and rotate, x, y mix (n = 3) keys. */
  paths?: Record<string, Partial<Record<"position" | "spacing" | "mix", ShippedKeys>>>;
  /** Reach name → mix, softness, bend keys (n = 3). */
  reaches?: Record<string, ShippedKeys>;
  /** Follow name → rotate, x, y, scaleX, scaleY, shearY mix keys (n = 6). */
  follows?: Record<string, ShippedKeys>;
  /** Weight slider → dangle heaviness. */
  dangleWeight?: number;
  /** Plays on top of other moves, adding its change (breathing, flinch). */
  additive?: boolean;
}

export interface ShippedRig {
  $schema?: string;
  format: number;
  id: string;
  fps: number;
  /** Ground to the top of the body, pixels (actor sizing). */
  height: number;
  joints: (Pick<JointData, "name" | "x" | "y" | "rotate" | "length"> & {
    parent?: string;
    /** Setup scale and slant when not 1 / 0, and inherit when not `normal`. */
    scaleX?: number;
    scaleY?: number;
    shearX?: number;
    shearY?: number;
    inherit?: JointData["inherit"];
    /** Only there while an outfit that brings it is worn. */
    outfit?: true;
  })[];
  pieces: {
    name: string;
    joint: string;
    look: string | null;
    blend?: PieceData["blend"];
    /** Setup colour when not white (tint masks start hidden). */
    color?: number[];
    /** Dark tint rgb (two-colour pieces only). */
    dark?: number[];
  }[];
  /** Outfit name → piece name → look name → look. The first is the base. */
  outfits: {
    name: string;
    looks: Record<string, Record<string, Look>>;
    /** Joints, dangles and paths it brings (names). */
    joints?: string[];
    dangles?: string[];
    paths?: string[];
    /** Piece name → tint colour rgba. */
    tints?: Record<string, number[]>;
  }[];
  dangles: (Omit<DangleData, "joint" | "outfit" | "order"> & { joint: string; outfit?: true })[];
  /** Reaches (IK) and follows, joints by name, in update order. */
  reaches?: (Omit<ReachData, "joints" | "target" | "outfit"> & {
    joints: string[];
    target: string;
    outfit?: true;
  })[];
  follows?: (Omit<FollowData, "joints" | "target" | "outfit"> & {
    joints: string[];
    target: string;
    outfit?: true;
  })[];
  /** Paths joints are laid along; `piece` shows the path look. */
  paths?: (Omit<PathData, "joints" | "piece" | "outfit"> & {
    joints: string[];
    piece: string;
    outfit?: true;
  })[];
  /** Crossfade seconds between two moves (`from` "*" is any move); 0.1 s when not listed. */
  mixes?: { from: string; to: string; duration: number }[];
  atlas: {
    width: number;
    height: number;
    /** A packed picture: `data:image/<png|webp|…>;base64,…` */
    image: string;
    /** Image key → [x, y, w, h, offX, offY, origW, origH] on the page. */
    regions: Record<string, number[]>;
  };
  moves: Record<string, ShippedMove>;
}

const round = (v: number, places: number) => {
  const k = 10 ** places;
  return Math.round(v * k) / k;
};

/**
 * Keeps only the keys linear interpolation can't rebuild within `tolerance` (per value), so a
 * baked move ships its poses and the turns between them, not every frame.
 */
export function reduceKeys(keys: Keys, tolerance: number): Keys {
  const { n, times, values } = keys;
  const count = times.length;
  if (count <= 2) return keys;
  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[count - 1] = 1;
  // Douglas-Peucker on time: split where the worst value deviates most.
  const stack: [number, number][] = [[0, count - 1]];
  while (stack.length) {
    const [a, b] = stack.pop() as [number, number];
    if (b - a < 2) continue;
    const ta = times[a] ?? 0;
    const tb = times[b] ?? 0;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const u = tb > ta ? ((times[i] ?? 0) - ta) / (tb - ta) : 0;
      for (let k = 0; k < n; k++) {
        const va = values[a * n + k] ?? 0;
        const vb = values[b * n + k] ?? 0;
        const d = Math.abs((values[i * n + k] ?? 0) - (va + (vb - va) * u));
        if (d > worst) {
          worst = d;
          at = i;
        }
      }
    }
    if (worst > tolerance && at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const frames: { t: number; v: number[] }[] = [];
  for (let i = 0; i < count; i++) {
    if (!keep[i]) continue;
    const v: number[] = [];
    for (let k = 0; k < n; k++) v.push(values[i * n + k] ?? 0);
    frames.push({ t: times[i] ?? 0, v });
  }
  return keysOf(n, frames);
}

function ship(keys: Keys, tolerance: number, places: number): ShippedKeys {
  const r = reduceKeys(keys, tolerance);
  return {
    n: r.n,
    t: Array.from(r.times, (t) => round(t, 4)),
    v: Array.from(r.values, (v) => round(v, places)),
  };
}

const TOLERANCE = { rotate: 0.05, translate: 0.05, scale: 0.0005 } as const;

/** Colour keys as linear keys: a held gap gets a key just before the next. */
function shipColor(keys: Keys): ShippedKeys {
  const t: number[] = [];
  const v: number[] = [];
  const n = keys.n;
  for (let i = 0; i < keys.times.length; i++) {
    const at = keys.times[i] ?? 0;
    const vals = Array.from(keys.values.subarray(i * n, i * n + n), (x) => round(x, 3));
    t.push(round(at, 4));
    v.push(...vals);
    const next = keys.times[i + 1];
    if (keys.curves[i] === 1 && next !== undefined && next - at > 2e-3) {
      t.push(round(next - 1e-3, 4));
      v.push(...vals);
    }
  }
  return { n, t, v };
}

/** A clip as shipped keys (joint names, reduced). */
export function shipClip(
  rig: RigData,
  clip: ClipData,
  kind: ShippedMove["kind"],
  fps: number,
  dangleWeight?: number,
  additive?: boolean,
): ShippedMove {
  const joints: ShippedMove["joints"] = {};
  for (const [j, track] of clip.joints) {
    const name = rig.joints[j]?.name;
    if (!name) continue;
    const out: ShippedMove["joints"][string] = {};
    if (track.rotate) out.rotate = ship(track.rotate, TOLERANCE.rotate, 2);
    if (track.translate) out.translate = ship(track.translate, TOLERANCE.translate, 2);
    if (track.scale) out.scale = ship(track.scale, TOLERANCE.scale, 4);
    if (track.shear) out.shear = ship(track.shear, TOLERANCE.rotate, 2);
    if (Object.keys(out).length) joints[name] = out;
  }
  const deforms = clip.deforms.flatMap((d: DeformTrack) => {
    const piece = rig.pieces[d.piece]?.name;
    return piece
      ? [{ outfit: d.outfit, piece, look: d.look, keys: ship(d.keys, TOLERANCE.translate, 2) }]
      : [];
  });
  const named = <T extends { name: string }>(list: T[], m: Map<number, Keys>) => {
    const out: Record<string, ShippedKeys> = {};
    for (const [i, k] of m) {
      const name = list[i]?.name;
      if (name && k.times.length) out[name] = ship(k, 0.001, 4);
    }
    return out;
  };
  const reaches = named(rig.reaches, clip.reaches);
  const follows = named(rig.follows, clip.follows);
  const looks: NonNullable<ShippedMove["looks"]> = {};
  const colors: NonNullable<ShippedMove["colors"]> = {};
  const darks: NonNullable<ShippedMove["darks"]> = {};
  const paths: NonNullable<ShippedMove["paths"]> = {};
  for (const [i, track] of clip.paths ?? []) {
    const name = rig.paths?.[i]?.name;
    if (!name) continue;
    const out: NonNullable<ShippedMove["paths"]>[string] = {};
    if (track.position?.times.length) out.position = ship(track.position, 0.0005, 4);
    if (track.spacing?.times.length) out.spacing = ship(track.spacing, 0.0005, 4);
    if (track.mix?.times.length) out.mix = ship(track.mix, 0.001, 4);
    if (Object.keys(out).length) paths[name] = out;
  }
  for (const [p, track] of clip.pieces) {
    const name = rig.pieces[p]?.name;
    if (name && track.look) {
      looks[name] = { t: track.look.times.map((t) => round(t, 4)), v: track.look.values };
    }
    if (name && track.color?.times.length) colors[name] = shipColor(track.color);
    if (name && track.dark?.times.length) darks[name] = shipColor(track.dark);
  }
  const order = clip.drawOrder
    ? {
        t: clip.drawOrder.times.map((t) => round(t, 4)),
        v: clip.drawOrder.values.map((o) => o?.map((i) => rig.pieces[i]?.name ?? "") ?? null),
      }
    : undefined;
  return {
    kind,
    length: round(clip.length, 4),
    fps,
    joints,
    ...(Object.keys(looks).length ? { looks } : {}),
    ...(Object.keys(colors).length ? { colors } : {}),
    ...(Object.keys(darks).length ? { darks } : {}),
    ...(Object.keys(paths).length ? { paths } : {}),
    ...(order ? { order } : {}),
    ...(deforms.length ? { deforms } : {}),
    ...(Object.keys(reaches).length ? { reaches } : {}),
    ...(Object.keys(follows).length ? { follows } : {}),
    ...(clip.events.length ? { events: clip.events.map((e) => ({ ...e, t: round(e.t, 4) })) } : {}),
    ...(dangleWeight !== undefined && dangleWeight !== 1 ? { dangleWeight } : {}),
    ...(additive ? { additive: true } : {}),
  };
}

function roundLook(look: Look): Look {
  const r = (a: number[] | undefined) => a?.map((v) => round(v, 3));
  switch (look.type) {
    case "mesh":
      return {
        ...look,
        uvs: r(look.uvs) ?? [],
        ...(look.vertices ? { vertices: r(look.vertices) ?? [] } : {}),
        ...(look.weights ? { weights: r(look.weights) ?? [] } : {}),
      };
    case "region":
      return {
        ...look,
        x: round(look.x, 3),
        y: round(look.y, 3),
        rotate: round(look.rotate, 3),
      };
    default:
      return look;
  }
}

/** The rig file for a built body, its moves and a packed atlas. */
export function shipRig(
  id: string,
  built: BuiltBody,
  moves: {
    name: string;
    clip: ClipData;
    kind: ShippedMove["kind"];
    fps: number;
    dangleWeight?: number;
    additive?: boolean;
  }[],
  atlas: ShippedRig["atlas"],
): ShippedRig {
  const rig = built.rig;
  const jointName = (i: number) => rig.joints[i]?.name ?? "";
  const outfits = rig.outfits.map((o) => {
    const looks: Record<string, Record<string, Look>> = {};
    for (const [p, byName] of o.looks) {
      const piece = rig.pieces[p]?.name;
      if (!piece) continue;
      const entry: Record<string, Look> = {};
      for (const [name, look] of byName) entry[name] = roundLook(look);
      looks[piece] = entry;
    }
    const tints: Record<string, number[]> = {};
    for (const [p, c] of o.tints ?? []) {
      const piece = rig.pieces[p]?.name;
      if (piece) tints[piece] = c.map((v) => round(v, 3));
    }
    return {
      name: o.name,
      looks,
      ...(o.joints.length ? { joints: o.joints.map(jointName) } : {}),
      ...(o.dangles.length
        ? { dangles: o.dangles.map((d) => jointName(rig.dangles[d]?.joint ?? -1)) }
        : {}),
      ...(o.paths?.length ? { paths: o.paths.map((p) => rig.paths?.[p]?.name ?? "") } : {}),
      ...(Object.keys(tints).length ? { tints } : {}),
    };
  });
  return {
    format: RIG_FORMAT,
    id,
    fps: rig.fps,
    height: round(built.height, 2),
    joints: rig.joints.map((j) => ({
      name: j.name,
      ...(j.parent >= 0 ? { parent: jointName(j.parent) } : {}),
      x: round(j.x, 3),
      y: round(j.y, 3),
      rotate: round(j.rotate, 3),
      length: round(j.length, 3),
      ...(j.scaleX !== 1 ? { scaleX: round(j.scaleX, 4) } : {}),
      ...(j.scaleY !== 1 ? { scaleY: round(j.scaleY, 4) } : {}),
      ...(j.shearX !== 0 ? { shearX: round(j.shearX, 3) } : {}),
      ...(j.shearY !== 0 ? { shearY: round(j.shearY, 3) } : {}),
      ...(j.inherit !== "normal" ? { inherit: j.inherit } : {}),
      ...(j.outfit ? { outfit: true as const } : {}),
    })),
    pieces: rig.pieces.map((p) => ({
      name: p.name,
      joint: jointName(p.joint),
      look: p.look,
      ...(p.blend !== "normal" ? { blend: p.blend } : {}),
      ...(p.color.some((c) => c !== 1) ? { color: [...p.color] } : {}),
      ...(p.dark ? { dark: p.dark.slice(0, 3).map((v) => round(v, 3)) } : {}),
    })),
    outfits,
    dangles: rig.dangles.map(({ joint, outfit, order: _r, ...d }) => ({
      ...d,
      joint: jointName(joint),
      ...(outfit ? { outfit: true as const } : {}),
    })),
    ...(rig.reaches.length
      ? {
          reaches: rig.reaches.map(({ joints, target, outfit, ...r }) => ({
            ...r,
            joints: joints.map(jointName),
            target: jointName(target),
            ...(outfit ? { outfit: true as const } : {}),
          })),
        }
      : {}),
    ...(rig.follows.length
      ? {
          follows: rig.follows.map(({ joints, target, outfit, ...f }) => ({
            ...f,
            joints: joints.map(jointName),
            target: jointName(target),
            ...(outfit ? { outfit: true as const } : {}),
          })),
        }
      : {}),
    ...(rig.paths?.length
      ? {
          paths: rig.paths.map(({ joints, piece, outfit, ...p }) => ({
            ...p,
            joints: joints.map(jointName),
            piece: rig.pieces[piece]?.name ?? "",
            ...(outfit ? { outfit: true as const } : {}),
          })),
        }
      : {}),
    atlas,
    moves: Object.fromEntries(
      moves.map((m) => [m.name, shipClip(rig, m.clip, m.kind, m.fps, m.dangleWeight, m.additive)]),
    ),
  };
}

const toKeys = (k: ShippedKeys): Keys => ({
  n: k.n,
  times: Float64Array.from(k.t),
  values: Float64Array.from(k.v),
  curves: k.t.map(() => 0),
});

/** The atlas page key a loaded rig draws from. */
export const ATLAS_PAGE = "atlas";

/** A shipped rig → rig data the player and renderers use, plus its atlas regions. */
export function loadShippedRig(file: ShippedRig): {
  data: RigData;
  regions: Map<string, Region>;
  moves: Record<string, ShippedMove>;
} {
  const index = new Map(file.joints.map((j, i) => [j.name, i]));
  const joint = (name: string | undefined) => (name ? (index.get(name) ?? -1) : -1);
  const joints: JointData[] = file.joints.map((j) => ({
    name: j.name,
    parent: joint(j.parent),
    x: j.x,
    y: j.y,
    rotate: j.rotate,
    scaleX: j.scaleX ?? 1,
    scaleY: j.scaleY ?? 1,
    shearX: j.shearX ?? 0,
    shearY: j.shearY ?? 0,
    length: j.length,
    inherit: j.inherit ?? "normal",
    outfit: j.outfit === true,
  }));
  const pieceIndex = new Map(file.pieces.map((p, i) => [p.name, i]));
  const pieces: PieceData[] = file.pieces.map((p) => {
    const tintOf = p.name.endsWith(TINT_SUFFIX)
      ? pieceIndex.get(p.name.slice(0, -TINT_SUFFIX.length))
      : undefined;
    return {
      name: p.name,
      joint: Math.max(0, joint(p.joint)),
      color: [p.color?.[0] ?? 1, p.color?.[1] ?? 1, p.color?.[2] ?? 1, p.color?.[3] ?? 1],
      look: p.look,
      blend: p.blend ?? "normal",
      ...(tintOf !== undefined ? { tintOf } : {}),
      ...(p.dark ? { dark: [p.dark[0] ?? 0, p.dark[1] ?? 0, p.dark[2] ?? 0, 1] as Rgba } : {}),
    };
  });
  const paths: PathData[] = (file.paths ?? []).map((p) => ({
    ...p,
    joints: p.joints.map(joint).filter((j) => j >= 0),
    piece: pieceIndex.get(p.piece) ?? 0,
    outfit: p.outfit === true,
  }));
  const reaches: ReachData[] = (file.reaches ?? []).map((r) => ({
    ...r,
    joints: r.joints.map(joint),
    target: joint(r.target),
    outfit: r.outfit === true,
  }));
  const follows: FollowData[] = (file.follows ?? []).map((f) => ({
    ...f,
    joints: f.joints.map(joint),
    target: joint(f.target),
    outfit: f.outfit === true,
  }));
  const dangles: DangleData[] = file.dangles
    .map((d, i) => ({ ...d, joint: joint(d.joint), order: 100 + i, outfit: d.outfit === true }))
    .filter((d) => d.joint >= 0);
  const outfits: OutfitData[] = file.outfits.map((o) => {
    const looks = new Map<number, Map<string, Look>>();
    for (const [piece, byName] of Object.entries(o.looks)) {
      const p = pieceIndex.get(piece);
      if (p === undefined) continue;
      looks.set(p, new Map(Object.entries(byName)));
    }
    const tints = new Map<number, Rgba>();
    for (const [piece, c] of Object.entries(o.tints ?? {})) {
      const p = pieceIndex.get(piece);
      if (p !== undefined) tints.set(p, [c[0] ?? 1, c[1] ?? 1, c[2] ?? 1, c[3] ?? 1]);
    }
    const broughtJoints = new Set((o.joints ?? []).map((n) => joint(n)));
    const broughtDangles = new Set((o.dangles ?? []).map((n) => joint(n)));
    return {
      name: o.name,
      looks,
      joints: [...broughtJoints].filter((j) => j >= 0),
      reaches: [],
      follows: [],
      dangles: dangles.flatMap((d, i) => (broughtDangles.has(d.joint) ? [i] : [])),
      ...(o.paths?.length
        ? { paths: o.paths.map((n) => paths.findIndex((x) => x.name === n)).filter((i) => i >= 0) }
        : {}),
      ...(tints.size ? { tints } : {}),
    };
  });
  if (outfits.length === 0) {
    outfits.push({
      name: "default",
      looks: new Map(),
      joints: [],
      reaches: [],
      follows: [],
      dangles: [],
    });
  }
  const clips = new Map<string, ClipData>();
  const data: RigData = {
    name: file.id,
    fps: file.fps,
    joints,
    pieces,
    outfits,
    reaches,
    follows,
    dangles,
    ...(paths.length ? { paths } : {}),
    clipNames: Object.keys(file.moves),
    clip(name) {
      const hit = clips.get(name);
      if (hit) return hit;
      const m = file.moves[name];
      if (!m) return null;
      const clip = emptyClip(name, m.length);
      for (const [jn, chans] of Object.entries(m.joints)) {
        const j = joint(jn);
        if (j < 0) continue;
        const track: JointTrack = {};
        if (chans.rotate) track.rotate = toKeys(chans.rotate);
        if (chans.translate) track.translate = toKeys(chans.translate);
        if (chans.scale) track.scale = toKeys(chans.scale);
        if (chans.shear) track.shear = toKeys(chans.shear);
        clip.joints.set(j, track);
      }
      for (const d of m.deforms ?? []) {
        const p = pieceIndex.get(d.piece);
        if (p !== undefined) {
          clip.deforms.push({ outfit: d.outfit, piece: p, look: d.look, keys: toKeys(d.keys) });
        }
      }
      for (const [rn, k] of Object.entries(m.reaches ?? {})) {
        const r = reaches.findIndex((x) => x.name === rn);
        if (r >= 0) clip.reaches.set(r, toKeys(k));
      }
      for (const [fn, k] of Object.entries(m.follows ?? {})) {
        const f = follows.findIndex((x) => x.name === fn);
        if (f >= 0) clip.follows.set(f, toKeys(k));
      }
      for (const [pn, keys] of Object.entries(m.paths ?? {})) {
        const p = paths.findIndex((x) => x.name === pn);
        if (p < 0) continue;
        const track: PathTrack = {};
        if (keys.position) track.position = toKeys(keys.position);
        if (keys.spacing) track.spacing = toKeys(keys.spacing);
        if (keys.mix) track.mix = toKeys(keys.mix);
        if (!clip.paths) clip.paths = new Map();
        clip.paths.set(p, track);
      }
      for (const [pn, look] of Object.entries(m.looks ?? {})) {
        const p = pieceIndex.get(pn);
        if (p !== undefined) clip.pieces.set(p, { look: { times: look.t, values: look.v } });
      }
      for (const [pn, color] of Object.entries(m.colors ?? {})) {
        const p = pieceIndex.get(pn);
        if (p !== undefined) clip.pieces.set(p, { ...clip.pieces.get(p), color: toKeys(color) });
      }
      for (const [pn, dark] of Object.entries(m.darks ?? {})) {
        const p = pieceIndex.get(pn);
        if (p !== undefined) clip.pieces.set(p, { ...clip.pieces.get(p), dark: toKeys(dark) });
      }
      if (m.order) {
        clip.drawOrder = {
          times: m.order.t,
          values: m.order.v.map(
            (o) => o?.map((n) => pieceIndex.get(n) ?? -1).filter((i) => i >= 0) ?? null,
          ),
        };
      }
      clip.events = m.events ?? [];
      clips.set(name, clip);
      return clip;
    },
    referenceScale: 100,
  };
  const { width, height } = file.atlas;
  const regions = new Map<string, Region>();
  for (const [name, r] of Object.entries(file.atlas.regions)) {
    const [x = 0, y = 0, w = 1, h = 1, offX = 0, offY = 0, origW = w, origH = h] = r;
    regions.set(name, {
      name,
      page: ATLAS_PAGE,
      x,
      y,
      w,
      h,
      rotate: 0,
      offX,
      offY,
      origW,
      origH,
      pageW: width,
      pageH: height,
    });
  }
  return { data, regions, moves: file.moves };
}
