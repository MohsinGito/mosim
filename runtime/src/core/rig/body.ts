/**
 * Bodies (doc 19): `body.json` → a rig the player, the solver and the renderer use.
 *
 * A body is fitted on its parts canvas (pixels, y down). The rig lives in rig space (pixels, y up,
 * (0, 0) at `origin`). Pieces are bound in the drawn pose; the setup pose is the stance.
 */

import type { Pt } from "./geom";
import { hexColor } from "./keys";
import {
  type DangleData,
  type FollowAmounts,
  type FollowData,
  type Inherit,
  type JointData,
  type Look,
  type OutfitData,
  type PathData,
  type PathRotate,
  type PathSpacing,
  type PieceData,
  type ReachData,
  type Rgba,
  type RigData,
  WHITE,
} from "./model";
import { type CompiledRule, compileRule, type LookRule } from "./rules";

// ── files ─────────────────────────────────────────────────────────────────

export interface JointChange {
  rotate?: number;
  x?: number;
  y?: number;
}

export interface BodyJoint {
  name: string;
  parent?: string;
  at: Pt;
  tip?: Pt;
  limit?: [number, number];
  /** What the joint takes from its parent (doc 19, engine split), default `normal`. */
  inherit?: Inherit;
}

export interface BodyMesh {
  vertices: number[];
  triangles: number[];
  hull: number;
  weights: [string, number][][];
  painted?: boolean;
}

export interface BodyPiece {
  name: string;
  image: string;
  joint: string;
  to?: string;
  /** Bends over any chain or set of joints (meshed and weighted by the Rust builder). */
  bones?: string[];
  /** Mesh density for bendy pieces (1 is the default). */
  density?: number;
  box?: [number, number, number, number];
  mesh?: BodyMesh;
  /**
   * Meshes by image, for pieces whose looks each have their own (imported rigs): a look's image
   * found here uses this mesh instead of `mesh`. Kept as written (the builder never remeshes them).
   */
  meshes?: Record<string, BodyMesh>;
  /** Setup colour `#rrggbb` or `#rrggbbaa` the pictures are multiplied by (default white). */
  color?: string;
  looks?: Record<string, string>;
  look?: string;
  hidden?: boolean;
  blend?: "normal" | "additive" | "multiply" | "screen";
  /** Only drawn while this outfit is worn (a cape, a plume). */
  outfit?: string;
  /** Tint mask: a greyscale picture of the parts that take an outfit's tint colour. */
  tint?: string;
  /** Looks by rule (doc 20, C3): the first matching rule picks the look on every frame. */
  rules?: LookRule[];
  /** Shape keys (doc 19, engine split) by name: moves key them by weight (`shapes: {"face.puff": …}`). */
  shapes?: Record<string, BodyShape>;
}

/**
 * A shape key: how the piece's mesh changes at weight 1. Written as a description (canvas px);
 * the builder (`mosim anim shape`) works out `offsets`, one x,y per mesh vertex, canvas px.
 */
export interface BodyShape {
  /** Push vertices out from a point: [x, y, radius, amount]. */
  bulge?: [number, number, number, number];
  /** Pull vertices toward a joint by a share of the way (0..1), fading over `radius`. */
  pull?: { joint: string; amount: number; radius?: number };
  /** Squash along an angle (degrees, canvas, y down) around a point: amount > 0 squashes. */
  squash?: { angle: number; amount: number; at?: Pt };
  offsets?: number[];
}

/** A handle a body adds to its template's (doc 19, engine split). */
export interface BodyHandle {
  name: string;
  joint: string;
  /** One or two joints above `joint` that bend to reach. */
  chain?: string[];
  /** Turns `joint` to point at the goal instead of reaching (a gun, a head). */
  aim?: boolean;
  pin?: boolean;
  in?: string;
  /** The game can point it at a world point while playing (adds `<name>.aim` and a reach). */
  live?: boolean;
}

/** Joints that copy another joint's transform (doc 19, engine split): pupils, wheels, held props. */
export interface BodyFollow {
  name: string;
  joints: string[];
  target: string;
  local?: boolean;
  relative?: boolean;
  offset?: Partial<FollowAmounts>;
  /** One number for every amount, or per amount (rotate, x, y, scaleX, scaleY, shearY). */
  mix?: number | Partial<FollowAmounts>;
}

/** A named point on a joint (muzzle, fx spot), canvas px (doc 19, engine split). */
export interface BodyPoint {
  name: string;
  joint: string;
  at: Pt;
  /** Direction, degrees (canvas, counter-clockwise from right). */
  rotate?: number;
}

/** A hit shape on a joint: polygon in canvas px, traced from pieces by `mosim anim hitbox`. */
export interface BodyHitbox {
  name: string;
  joint: string;
  polygon: Pt[];
  /** Pieces it was traced from. */
  from?: string[];
}

/**
 * A path (doc 19, engine split): joints laid along a smooth line through `points` (canvas px). Moves
 * key its `position` to slide them along (a tread rolling, a snake crawling, a vine growing).
 */
export interface BodyPath {
  name: string;
  /** The joint the line rides on. */
  joint: string;
  points: Pt[];
  /** Joints laid along it, in order. */
  joints: string[];
  closed?: boolean;
  /** `tangent` (default) turns joints along the line; `chain` points each at the next. */
  rotate?: PathRotate;
  spacing?: PathSpacing;
}

/** A mask: pieces from `from` to `end` (draw order) only show inside the polygon. */
export interface BodyMask {
  name: string;
  joint: string;
  polygon: Pt[];
  from: string;
  end?: string;
}

export type DanglePreset = "hair" | "cloth" | "tail" | "ribbon" | "heavy" | "stiff";

export interface DangleSettings {
  inertia?: number;
  strength?: number;
  damping?: number;
  mass?: number;
  gravity?: number;
  wind?: number;
}

export interface BodyDangle {
  name: string;
  parent: string;
  points: Pt[];
  joints?: number;
  /** Existing joints it moves instead of making its own along `points` (imported rigs). */
  bones?: string[];
  preset?: DanglePreset;
  pieces?: string[];
  settings?: DangleSettings;
}

export interface BodyOutfit {
  name: string;
  /** Piece (or `piece--look`) → image, or a look name the piece already has. */
  looks?: Record<string, string>;
  /** Dangles that come with it (they only move and draw while it is worn). */
  dangles?: string[];
  /** Piece → tint mask while it is worn (replaces the piece's own `tint`). */
  masks?: Record<string, string>;
  /** Piece (or "*") → tint colour `#rrggbb` for its mask. */
  tints?: Record<string, string>;
  notes?: string;
}

/** The target joint of a live handle: `<handle>.aim`. */
export const AIM_SUFFIX = ".aim";

/** Tint masks draw as their own piece, named after the piece, right above it. */
export const TINT_SUFFIX = ".tint";

/** Every image a body uses (pieces, looks, masks, outfits), body-relative. */
export function bodyImages(body: BodyFile | null): string[] {
  if (!body) return [];
  const out = new Set<string>();
  for (const p of body.pieces) {
    out.add(p.image);
    for (const i of Object.values(p.looks ?? {})) out.add(i);
    if (p.tint) out.add(p.tint);
  }
  for (const o of body.outfits ?? []) {
    for (const i of Object.values(o.looks ?? {})) if (i.includes("/")) out.add(i);
    for (const i of Object.values(o.masks ?? {})) out.add(i);
  }
  return [...out];
}

export type TemplateId = "humanoid" | "quadruped" | "flyer" | "serpent" | "blob" | "prop";

export interface BodyFile {
  template: TemplateId;
  canvas?: [number, number];
  origin?: Pt;
  joints: BodyJoint[];
  stance?: Record<string, JointChange>;
  pieces: BodyPiece[];
  dangles?: BodyDangle[];
  outfits?: BodyOutfit[];
  handles?: BodyHandle[];
  follows?: BodyFollow[];
  points?: BodyPoint[];
  hitboxes?: BodyHitbox[];
  masks?: BodyMask[];
  paths?: BodyPath[];
  notes?: string;
}

// ── templates ─────────────────────────────────────────────────────────────

export interface TemplateHandle {
  name: string;
  joint: string;
  /** Two-joint (or one-joint) IK chain above the handle's joint. */
  chain?: string[];
  /** Default space for `to` goals. */
  in?: string;
  /** Pinned by default (feet). */
  pin?: boolean;
  /** Hip, chest, head: turn and shift. */
  body?: boolean;
  /** The handle sits at the joint's tip (weapon tip, wing tip). */
  tip?: boolean;
}

export interface TemplatePartRule {
  match: string[];
  joint: string;
  to?: string;
}

export interface TemplateDangleRule {
  match: string[];
  parent: string;
  preset: DanglePreset;
}

/** A family of looks drawn on one sheet (`lookSheets`; the Rust builder lays out and cuts it). */
export interface LookFamily {
  name: string;
  about?: string;
  /** Pieces on these joints (`{side}` is r and l). */
  joints: string[];
  /** And whose name contains one of these (all pieces on the joints when absent). */
  match?: string[];
  looks: string[];
}

export interface TemplateTest {
  name: string;
  pose: Record<string, unknown>;
}

export interface Template {
  id: TemplateId;
  name: string;
  about: string;
  /** Height in pixels that library moves and test poses are written for. */
  unit: number;
  /** Positions in units of body height, y up from the ground centre. */
  joints: { name: string; parent?: string; at: Pt; tip?: Pt; limit?: [number, number] }[];
  handles: TemplateHandle[];
  /** Joint chains for overlap (root to tip). */
  chains: string[][];
  stance: Record<string, JointChange>;
  parts: TemplatePartRule[];
  dangles: TemplateDangleRule[];
  tests: TemplateTest[];
  /** Look families drawn one sheet each (doc 20, C2). */
  lookSheets?: LookFamily[];
}

// ── dangle presets ────────────────────────────────────────────────────────

/** Preset numbers; `hair` is the reference rigs' common setting. */
export const DANGLE_PRESETS: Record<DanglePreset, Required<DangleSettings>> = {
  hair: { inertia: 0.5, strength: 100, damping: 0.85, mass: 1, gravity: 0, wind: 0 },
  cloth: { inertia: 0.6, strength: 70, damping: 0.8, mass: 1.2, gravity: 2, wind: 0 },
  tail: { inertia: 0.35, strength: 140, damping: 0.88, mass: 1, gravity: 0, wind: 0 },
  ribbon: { inertia: 0.7, strength: 45, damping: 0.75, mass: 0.8, gravity: 1, wind: 0 },
  heavy: { inertia: 0.3, strength: 170, damping: 0.9, mass: 2.5, gravity: 1, wind: 0 },
  stiff: { inertia: 0.2, strength: 260, damping: 0.92, mass: 1, gravity: 0, wind: 0 },
};

// ── building ──────────────────────────────────────────────────────────────

export interface BuiltBody {
  rig: RigData;
  /** Rig-space point of a canvas point. */
  toRig(p: Pt): Pt;
  toCanvas(p: Pt): Pt;
  /** Drawn-pose world angle (deg) and position (rig space) per joint. */
  drawn: { angle: number; at: Pt; length: number }[];
  /** Ground to the highest joint tip, pixels. */
  height: number;
  /** Joint index by name. */
  joint(name: string): number;
  /** Joints made for dangles, by dangle name. */
  dangleJoints: Map<string, number[]>;
  /** Piece index by name. */
  piece(name: string): number;
  /** Image keys used (base, looks and outfits). */
  images: string[];
  /** Looks by rule, by piece index (doc 20, C3). */
  rules: Map<number, CompiledRule[]>;
  /** Rules that could not be read: `piece: why`. */
  ruleErrors: string[];
  /** The body's own handles (added to the template's). */
  handles: TemplateHandle[];
  /** Shape keys by `piece.shape`: offsets per vertex value of the piece's own mesh look. */
  shapes: Map<string, { piece: number; outfit: string; look: string; offsets: number[] }>;
}

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

/** Points evenly along a polyline (n + 1 points for n joints). */
export function resample(points: Pt[], n: number): Pt[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] ?? [0, 0];
    const b = points[i] ?? [0, 0];
    lengths.push((lengths[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = lengths[lengths.length - 1] ?? 0;
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const d = (total * k) / n;
    let i = 1;
    while (i < lengths.length - 1 && (lengths[i] ?? 0) < d) i++;
    const a = points[i - 1] ?? [0, 0];
    const b = points[i] ?? a;
    const l0 = lengths[i - 1] ?? 0;
    const span = (lengths[i] ?? l0) - l0;
    const t = span > 0 ? (d - l0) / span : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

/** Names of the joints a dangle makes: `<name>.1` … `<name>.<n>`. */
export function dangleJointNames(d: BodyDangle): string[] {
  if (d.bones?.length) return d.bones;
  return Array.from({ length: d.joints ?? 3 }, (_, i) => `${d.name}.${i + 1}`);
}

/** Every joint of a body (its own and the dangles'), with canvas positions. */
export function allJoints(body: BodyFile): BodyJoint[] {
  const out = [...body.joints];
  for (const d of body.dangles ?? []) {
    if (d.points.length < 2 || d.bones?.length) continue;
    const names = dangleJointNames(d);
    const pts = resample(d.points, names.length);
    names.forEach((name, k) => {
      out.push({
        name,
        parent: k === 0 ? d.parent : (names[k - 1] ?? d.parent),
        at: pts[k] ?? [0, 0],
        ...(k === names.length - 1 ? { tip: pts[k + 1] ?? [0, 0] } : {}),
      });
    });
  }
  return out;
}

export function buildBody(body: BodyFile): BuiltBody {
  const [cw, ch] = body.canvas ?? [1024, 1024];
  const [ox, oy] = body.origin ?? [cw / 2, ch];
  const toRig = (p: Pt): Pt => [p[0] - ox, oy - p[1]];
  const toCanvas = (p: Pt): Pt => [p[0] + ox, oy - p[1]];
  const list = allJoints(body);
  // Live handles get a target joint on the root the game moves (`<handle>.aim`).
  const rootName = list[0]?.name;
  for (const h of body.handles ?? []) {
    const at = list.find((j) => j.name === h.joint);
    if (!h.live || !at || !rootName) continue;
    const spot = h.aim ? (at.tip ?? at.at) : at.at;
    list.push({ name: `${h.name}${AIM_SUFFIX}`, parent: rootName, at: spot });
  }
  const index = new Map<string, number>();
  list.forEach((j, i) => {
    index.set(j.name, i);
  });
  const joint = (name: string) => index.get(name) ?? -1;

  // Drawn pose: each joint points at its tip, else its first child, else along its parent.
  const drawn: BuiltBody["drawn"] = [];
  list.forEach((j, i) => {
    const at = toRig(j.at);
    const child = list.find((c) => c.parent === j.name && !isDangleOf(body, c.name));
    const target = j.tip ? toRig(j.tip) : child ? toRig(child.at) : null;
    const parent = j.parent ? joint(j.parent) : -1;
    let angle: number;
    let length = 0;
    if (target && Math.hypot(target[0] - at[0], target[1] - at[1]) > 1e-3) {
      angle = Math.atan2(target[1] - at[1], target[0] - at[0]) * DEG;
      length = Math.hypot(target[0] - at[0], target[1] - at[1]);
    } else {
      angle = parent >= 0 ? (drawn[parent]?.angle ?? 0) : 0;
    }
    if (i === 0 && !j.parent) angle = 0;
    drawn.push({ angle, at, length });
  });

  const joints: JointData[] = list.map((j, i) => {
    const d = drawn[i] ?? { angle: 0, at: [0, 0] as Pt, length: 0 };
    const p = j.parent ? joint(j.parent) : -1;
    const pd = p >= 0 ? drawn[p] : undefined;
    let x = d.at[0];
    let y = d.at[1];
    let rotate = d.angle;
    if (pd) {
      const r = -pd.angle * RAD;
      const dx = d.at[0] - pd.at[0];
      const dy = d.at[1] - pd.at[1];
      x = dx * Math.cos(r) - dy * Math.sin(r);
      y = dx * Math.sin(r) + dy * Math.cos(r);
      // A joint that ignores its parent's turn (a foot that stays flat) keeps its drawn angle.
      const own = j.inherit === "onlyTranslation" || j.inherit === "noRotationOrReflection";
      rotate = own ? d.angle : d.angle - pd.angle;
    }
    const s = body.stance?.[j.name];
    if (s) {
      rotate += s.rotate ?? 0;
      // Stance shifts are in rig space; turn them into the parent's frame.
      const r = -(pd?.angle ?? 0) * RAD;
      const sx = s.x ?? 0;
      const sy = s.y ?? 0;
      x += sx * Math.cos(r) - sy * Math.sin(r);
      y += sx * Math.sin(r) + sy * Math.cos(r);
    }
    return {
      name: j.name,
      parent: p,
      x,
      y,
      rotate,
      scaleX: 1,
      scaleY: 1,
      shearX: 0,
      shearY: 0,
      length: d.length,
      inherit: j.inherit ?? "normal",
      outfit: false,
    };
  });

  // Pieces bound in the drawn pose.
  const toJoint = (ji: number, p: Pt): Pt => {
    const d = drawn[ji] ?? { angle: 0, at: [0, 0] as Pt };
    const r = -d.angle * RAD;
    const dx = p[0] - d.at[0];
    const dy = p[1] - d.at[1];
    return [dx * Math.cos(r) - dy * Math.sin(r), dx * Math.sin(r) + dy * Math.cos(r)];
  };
  const centre = toRig([cw / 2, ch / 2]);
  const pieces: PieceData[] = [];
  const outfitData = (name: string): OutfitData => ({
    name,
    looks: new Map(),
    joints: [],
    reaches: [],
    follows: [],
    dangles: [],
  });
  const base = outfitData("default");
  // Outfits: each swaps pictures, may bring pieces and dangles, and tints masks.
  const outfits: OutfitData[] = [base, ...(body.outfits ?? []).map((o) => outfitData(o.name))];
  const outfitOf = (name: string | undefined) =>
    (name ? outfits.find((o, i) => i > 0 && o.name === name) : undefined) ?? base;
  const images = new Set<string>();
  const lookFor = (piece: BodyPiece, ji: number, image: string): Look => {
    images.add(image);
    const mesh = piece.meshes?.[image] ?? piece.mesh;
    if (mesh && mesh.vertices.length >= 6) {
      const count = mesh.vertices.length / 2;
      const weights: number[] = [];
      const uvs: number[] = [];
      for (let v = 0; v < count; v++) {
        const cp: Pt = [mesh.vertices[v * 2] ?? 0, mesh.vertices[v * 2 + 1] ?? 0];
        uvs.push(cp[0] / cw, cp[1] / ch);
        const rp = toRig(cp);
        const ws = (mesh.weights[v] ?? []).filter(([n]) => joint(n) >= 0);
        const list2 = ws.length ? ws : ([[piece.joint, 1]] as [string, number][]);
        const sum = list2.reduce((s, [, w]) => s + w, 0) || 1;
        weights.push(list2.length);
        for (const [n, w] of list2) {
          const jj = joint(n);
          const [lx, ly] = toJoint(jj, rp);
          weights.push(jj, lx, ly, w / sum);
        }
      }
      return {
        type: "mesh",
        image,
        uvs,
        triangles: mesh.triangles,
        weights,
        count,
        hull: mesh.hull,
        width: cw,
        height: ch,
        color: [...WHITE],
      };
    }
    const [lx, ly] = toJoint(ji, centre);
    return {
      type: "region",
      image,
      x: lx,
      y: ly,
      rotate: -(drawn[ji]?.angle ?? 0),
      scaleX: 1,
      scaleY: 1,
      width: cw,
      height: ch,
      color: [...WHITE],
    };
  };
  const setLook = (o: OutfitData, pi: number, name: string, look: Look) => {
    let m = o.looks.get(pi);
    if (!m) {
      m = new Map();
      o.looks.set(pi, m);
    }
    m.set(name, look);
  };
  const masked = new Set<string>();
  for (const p of body.pieces) if (p.tint) masked.add(p.name);
  for (const o of body.outfits ?? []) for (const k of Object.keys(o.masks ?? {})) masked.add(k);
  const pieceIndex = new Map<string, number>();
  const bodyPiece = new Map<string, BodyPiece>();
  // Polygons in a joint's space (masks, hit shapes).
  const polygonIn = (ji: number, poly: Pt[]): number[] =>
    poly.flatMap((p) => toJoint(ji, toRig(p)));
  const maskStarts = new Map<string, BodyMask[]>();
  for (const m of body.masks ?? []) maskStarts.set(m.from, [...(maskStarts.get(m.from) ?? []), m]);
  const maskEnds: { piece: number; end: string }[] = [];
  for (const piece of body.pieces) {
    for (const m of maskStarts.get(piece.name) ?? []) {
      const ji = Math.max(0, joint(m.joint));
      const mi = pieces.length;
      pieceIndex.set(m.name, mi);
      pieces.push({ name: m.name, joint: ji, color: [...WHITE], look: m.name, blend: "normal" });
      setLook(base, mi, m.name, {
        type: "clip",
        end: -1,
        vertices: polygonIn(ji, m.polygon),
        count: m.polygon.length,
      });
      maskEnds.push({ piece: mi, end: m.end ?? m.from });
    }
    const ji = Math.max(0, joint(piece.joint));
    const i = pieces.length;
    pieceIndex.set(piece.name, i);
    bodyPiece.set(piece.name, piece);
    pieces.push({
      name: piece.name,
      joint: ji,
      color: piece.color ? hexColor(piece.color) : [...WHITE],
      look: piece.hidden ? null : (piece.look ?? piece.name),
      blend: piece.blend ?? "normal",
    });
    const owner = outfitOf(piece.outfit);
    setLook(owner, i, piece.name, lookFor(piece, ji, piece.image));
    for (const [name, image] of Object.entries(piece.looks ?? {})) {
      setLook(owner, i, name, lookFor(piece, ji, image));
    }
    if (masked.has(piece.name)) {
      // Hidden (alpha 0) until a worn outfit tints it.
      const mi = pieces.length;
      const name = `${piece.name}${TINT_SUFFIX}`;
      pieceIndex.set(name, mi);
      pieces.push({
        name,
        joint: ji,
        color: [1, 1, 1, 0],
        look: name,
        blend: "normal",
        tintOf: i,
      });
      if (piece.tint) setLook(owner, mi, name, lookFor(piece, ji, piece.tint));
    }
  }
  for (const { piece, end } of maskEnds) {
    const look = base.looks.get(piece)?.values().next().value;
    if (look?.type === "clip") look.end = pieceIndex.get(end) ?? piece;
  }
  // Points and hit shapes: pieces that are never drawn.
  for (const p of body.points ?? []) {
    const ji = Math.max(0, joint(p.joint));
    const at = toJoint(ji, toRig(p.at));
    const pi = pieces.length;
    pieceIndex.set(p.name, pi);
    pieces.push({ name: p.name, joint: ji, color: [...WHITE], look: p.name, blend: "normal" });
    setLook(base, pi, p.name, {
      type: "point",
      x: at[0],
      y: at[1],
      rotate: (p.rotate ?? 0) - (drawn[ji]?.angle ?? 0),
    });
  }
  for (const h of body.hitboxes ?? []) {
    if (h.polygon.length < 3) continue;
    const ji = Math.max(0, joint(h.joint));
    const pi = pieces.length;
    pieceIndex.set(h.name, pi);
    pieces.push({ name: h.name, joint: ji, color: [...WHITE], look: h.name, blend: "normal" });
    setLook(base, pi, h.name, {
      type: "box",
      vertices: polygonIn(ji, h.polygon),
      count: h.polygon.length,
    });
  }
  (body.outfits ?? []).forEach((o, k) => {
    const out = outfits[k + 1];
    if (!out) return;
    for (const [key, image] of Object.entries(o.looks ?? {})) {
      const [pieceName = "", lookName] = key.split("--");
      const piece = bodyPiece.get(pieceName);
      const pi = pieceIndex.get(pieceName);
      if (!piece || pi === undefined) continue;
      const img = piece.looks?.[image] ?? image;
      setLook(out, pi, lookName ?? piece.name, lookFor(piece, pieces[pi]?.joint ?? 0, img));
    }
    for (const [pieceName, image] of Object.entries(o.masks ?? {})) {
      const piece = bodyPiece.get(pieceName);
      const mi = pieceIndex.get(`${pieceName}${TINT_SUFFIX}`);
      if (!piece || mi === undefined) continue;
      setLook(out, mi, `${pieceName}${TINT_SUFFIX}`, lookFor(piece, pieces[mi]?.joint ?? 0, image));
    }
    const tints = new Map<number, Rgba>();
    for (const [pieceName, hex] of Object.entries(o.tints ?? {})) {
      const c = hexColor(hex);
      if (pieceName === "*") {
        pieces.forEach((p, i) => {
          if (p.tintOf !== undefined) tints.set(i, c);
        });
      } else {
        const mi = pieceIndex.get(`${pieceName}${TINT_SUFFIX}`);
        if (mi !== undefined) tints.set(mi, c);
      }
    }
    if (tints.size) out.tints = tints;
  });

  // Dangles.
  const dangles: DangleData[] = [];
  const dangleJoints = new Map<string, number[]>();
  const broughtBy = new Map<string, OutfitData[]>();
  (body.outfits ?? []).forEach((o, k) => {
    const out = outfits[k + 1];
    if (!out) return;
    for (const d of o.dangles ?? []) broughtBy.set(d, [...(broughtBy.get(d) ?? []), out]);
  });
  let order = 100;
  for (const d of body.dangles ?? []) {
    const names = dangleJointNames(d).filter((n) => joint(n) >= 0);
    const settings = { ...DANGLE_PRESETS[d.preset ?? "hair"], ...d.settings };
    const by = broughtBy.get(d.name) ?? [];
    for (const n of names) {
      const ji = joint(n);
      const di = dangles.length;
      dangles.push({
        name: n,
        order: order++,
        joint: ji,
        x: 0,
        y: 0,
        rotate: 1,
        scaleX: 0,
        shearX: 0,
        limit: 5000,
        fps: 60,
        inertia: settings.inertia,
        strength: settings.strength,
        damping: settings.damping,
        mass: settings.mass,
        wind: settings.wind,
        gravity: settings.gravity,
        mix: 1,
        outfit: by.length > 0,
      });
      if (by.length) {
        const jd = joints[ji];
        if (jd) jd.outfit = true;
        for (const o of by) {
          o.joints.push(ji);
          o.dangles.push(di);
        }
      }
    }
    dangleJoints.set(
      d.name,
      names.map((n) => joint(n)),
    );
  }

  const rules = new Map<number, CompiledRule[]>();
  const ruleErrors: string[] = [];
  for (const piece of body.pieces) {
    if (!piece.rules?.length) continue;
    const pi = pieceIndex.get(piece.name);
    if (pi === undefined) continue;
    const list: CompiledRule[] = [];
    for (const r of piece.rules) {
      const c = compileRule(r, joint);
      if (typeof c === "string") ruleErrors.push(`${piece.name}: ${c}`);
      else list.push(c);
    }
    if (list.length) rules.set(pi, list);
  }

  // Paths: a line through the points (handles from neighbours, so it is smooth), never drawn.
  const paths: PathData[] = [];
  for (const p of body.paths ?? []) {
    const ji = joint(p.joint);
    const along = p.joints.map(joint).filter((j) => j >= 0);
    if (ji < 0 || p.points.length < 2 || !along.length) continue;
    const knots = p.points.map((q) => toJoint(ji, toRig(q)));
    const n = knots.length;
    const at = (i: number): Pt => {
      const k = p.closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i));
      return knots[k] ?? [0, 0];
    };
    const vertices: number[] = [];
    for (let i = 0; i < n; i++) {
      const [x, y] = at(i);
      const a = at(i - 1);
      const b = at(i + 1);
      const tx = (b[0] - a[0]) / 6;
      const ty = (b[1] - a[1]) / 6;
      vertices.push(x - tx, y - ty, x, y, x + tx, y + ty);
    }
    // Cumulative length per curve (10 steps each), as the player measures it.
    const lengths: number[] = [];
    const curves = p.closed ? n : n - 1;
    let total = 0;
    const v = (k: number): Pt => [
      vertices[(k * 2) % vertices.length] ?? 0,
      vertices[(k * 2 + 1) % vertices.length] ?? 0,
    ];
    for (let c = 0; c < curves; c++) {
      const [p0, p1, p2, p3] = [v(c * 3 + 1), v(c * 3 + 2), v(c * 3 + 3), v(c * 3 + 4)];
      let prev = p0;
      for (let s = 1; s <= 10; s++) {
        const u = s / 10;
        const w = 1 - u;
        const q: Pt = [
          w * w * w * p0[0] + 3 * w * w * u * p1[0] + 3 * w * u * u * p2[0] + u * u * u * p3[0],
          w * w * w * p0[1] + 3 * w * w * u * p1[1] + 3 * w * u * u * p2[1] + u * u * u * p3[1],
        ];
        total += Math.hypot(q[0] - prev[0], q[1] - prev[1]);
        prev = q;
      }
      lengths.push(total);
    }
    const pi = pieces.length;
    pieceIndex.set(p.name, pi);
    pieces.push({ name: p.name, joint: ji, color: [...WHITE], look: p.name, blend: "normal" });
    setLook(base, pi, p.name, {
      type: "path",
      vertices,
      count: n * 3,
      closed: p.closed ?? false,
      even: true,
      lengths,
    });
    paths.push({
      name: p.name,
      order: 80 + paths.length,
      joints: along,
      piece: pi,
      positionMode: "percent",
      spacingMode: p.spacing ?? "length",
      rotateMode: p.rotate ?? "tangent",
      rotate: 0,
      position: 0,
      spacing: 0,
      mix: { rotate: 1, x: 1, y: 1 },
      outfit: false,
    });
  }

  // Handles the body adds; live ones reach for their `.aim` joint (mix 0 until the game aims).
  const handles: TemplateHandle[] = (body.handles ?? []).map((h) => ({
    name: h.name,
    joint: h.joint,
    ...(h.chain?.length ? { chain: h.chain } : {}),
    ...(h.in ? { in: h.in } : {}),
    ...(h.pin ? { pin: true } : {}),
    ...(h.aim ? { tip: true } : {}),
  }));
  const reaches: ReachData[] = [];
  for (const h of body.handles ?? []) {
    const target = joint(`${h.name}${AIM_SUFFIX}`);
    const end = joint(h.joint);
    if (!h.live || target < 0 || end < 0) continue;
    const chain = h.aim ? [end] : (h.chain ?? []).map(joint).filter((j) => j >= 0);
    if (!chain.length) continue;
    let bend: 1 | -1 = 1;
    const [u, l] = chain;
    if (chain.length === 2 && u !== undefined && l !== undefined) {
      const pu = drawn[u]?.at ?? [0, 0];
      const pl = drawn[l]?.at ?? [0, 0];
      const pe = drawn[end]?.at ?? [0, 0];
      const cross = (pl[0] - pu[0]) * (pe[1] - pl[1]) - (pl[1] - pu[1]) * (pe[0] - pl[0]);
      bend = cross >= 0 ? 1 : -1;
    }
    reaches.push({
      name: h.name,
      order: reaches.length,
      joints: chain.slice(0, 2),
      target,
      mix: 0,
      bend,
      softness: 0,
      compress: false,
      stretch: false,
      outfit: false,
    });
  }
  const follows: FollowData[] = [];
  for (const f of body.follows ?? []) {
    const target = joint(f.target);
    const joints2 = f.joints.map(joint).filter((j) => j >= 0 && j !== target);
    if (target < 0 || !joints2.length) continue;
    const m = f.mix ?? 1;
    const amounts = (v: Partial<FollowAmounts> | number, fill: number): FollowAmounts => {
      const one = typeof v === "number" ? v : undefined;
      const get = (k: keyof FollowAmounts) =>
        one ?? (typeof v === "number" ? fill : (v[k] ?? fill));
      return {
        rotate: get("rotate"),
        x: get("x"),
        y: get("y"),
        scaleX: get("scaleX"),
        scaleY: get("scaleY"),
        shearY: get("shearY"),
      };
    };
    const offset = amounts(f.offset ?? {}, 0);
    const t = joints[target];
    if (f.local && f.relative && t) {
      // Relative local adds the target's channels; take its setup out so only its change is added.
      offset.rotate -= t.rotate;
      offset.x -= t.x;
      offset.y -= t.y;
      offset.scaleX -= 1;
      offset.scaleY -= 1;
    }
    follows.push({
      name: f.name,
      order: 50 + follows.length,
      joints: joints2,
      target,
      local: f.local ?? false,
      relative: f.relative ?? false,
      offset,
      mix: amounts(m, typeof m === "number" ? m : 0),
      outfit: false,
    });
  }
  // Shape keys: canvas offsets per vertex → per weighted influence in each joint's drawn space.
  const shapes: BuiltBody["shapes"] = new Map();
  for (const piece of body.pieces) {
    const mesh = piece.mesh;
    const pi = pieceIndex.get(piece.name);
    if (!mesh || pi === undefined) continue;
    for (const [name, shape] of Object.entries(piece.shapes ?? {})) {
      const off = shape.offsets;
      if (!off?.length) continue;
      const out: number[] = [];
      const count = mesh.vertices.length / 2;
      for (let v = 0; v < count; v++) {
        const dx = off[v * 2] ?? 0;
        const dy = -(off[v * 2 + 1] ?? 0);
        const ws = (mesh.weights[v] ?? []).filter(([n]) => joint(n) >= 0);
        const infl = ws.length ? ws : ([[piece.joint, 1]] as [string, number][]);
        for (const [n] of infl) {
          const r = -(drawn[joint(n)]?.angle ?? 0) * RAD;
          out.push(dx * Math.cos(r) - dy * Math.sin(r), dx * Math.sin(r) + dy * Math.cos(r));
        }
      }
      shapes.set(`${piece.name}.${name}`, {
        piece: pi,
        outfit: outfitOf(piece.outfit).name,
        look: piece.name,
        offsets: out,
      });
    }
  }

  let height = 0;
  for (const d of drawn) {
    const tipY = d.at[1] + Math.sin(d.angle * RAD) * d.length;
    height = Math.max(height, d.at[1], tipY);
  }

  const rig: RigData = {
    name: "body",
    fps: 30,
    joints,
    pieces,
    outfits,
    reaches,
    follows,
    ...(paths.length ? { paths } : {}),
    dangles,
    clipNames: [],
    clip: () => null,
    referenceScale: 100,
  };
  return {
    rig,
    toRig,
    toCanvas,
    drawn,
    height: Math.max(1, height),
    joint,
    dangleJoints,
    piece: (name) => pieceIndex.get(name) ?? -1,
    images: [...images],
    rules,
    ruleErrors,
    handles,
    shapes,
  };
}

function isDangleOf(body: BodyFile, joint: string): boolean {
  return (body.dangles ?? []).some((d) => dangleJointNames(d).includes(joint));
}
