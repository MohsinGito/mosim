/**
 * Imported rig → Mosim character (doc 19, "Import from Spine"): turns any rig the runtime can play
 * (a Spine export read by `fromSpineJson`, or later other formats read into `RigData`) into the
 * files a rigged character keeps: `body.json`, canvas-sized `parts/*.png` and
 * `moves/<name>.move.json`. The result opens like a character made in Mosim (scene, animate,
 * outfits) and keeps being edited there.
 *
 * - Joints sit where the rig's bones are in its setup pose; pieces are its slots, one part picture
 *   per look (attachment), drawn in place on one canvas at the art's own resolution. Meshes keep
 *   their triangles and weights (`meshes` by image); clipping becomes masks, points and boxes
 *   become points and hit shapes, physics becomes dangles on the same joints.
 * - Moves are measured, not translated: every frame the rig is played (reaches, follows and paths
 *   included) and each joint's resulting transform is written as keys on one layer, then thinned.
 *   So a move looks the same whatever constraints made it. Look switches, colours, draw order and
 *   events are kept; what can't be carried yet is listed in `notes`.
 */

import { applyClip } from "./apply";
import {
  type BodyDangle,
  type BodyFile,
  type BodyHitbox,
  type BodyMask,
  type BodyMesh,
  type BodyOutfit,
  type BodyPiece,
  type BodyPoint,
  buildBody,
  type DangleSettings,
  type TemplateId,
} from "./body";
import { drawPiece, lookVertices, type ResolveRegion } from "./draw";
import { opaqueBox, type Pt } from "./geom";
import { type CurveChannel, type CurveKey, type CurveSet, colorHex } from "./keys";
import { CH, CHANNELS, type ClipData, type Look, type Rgba, type RigData } from "./model";
import {
  type Beat,
  type ColorKey,
  type LookKey,
  type MoveFile,
  type MoveKind,
  type OrderKey,
  orderChange,
} from "./move";
import { Rig, wrapDeg } from "./pose";
import { type Bitmap, blank, rasterize, straight } from "./raster";

const DEG = 180 / Math.PI;

export interface ConvertOptions {
  /** Atlas region of an image key. */
  resolve: ResolveRegion;
  /** Atlas pages by name, straight alpha. */
  pages: Map<string, Bitmap>;
  /** Body template (posing handles and test poses), default `prop`. */
  template?: TemplateId;
  /** Longest canvas side in pixels; art is scaled down to fit (default 2048). */
  maxCanvas?: number;
  /**
   * Outfits folded into the body's own look, in order (later ones win): the dress it opens in.
   * Outfits worn under every other (faces, held props) are always folded in.
   */
  base?: string[];
  /**
   * The rig's own frame (rig units, y up: Spine's `skeleton` x, y, width, height) to use as the
   * canvas instead of the art's bounds, so the body lines up with the painting the rig was built on.
   */
  frame?: { x: number; y: number; width: number; height: number };
}

/** Thinning tolerances per channel (keys a straight line between neighbours reproduces go). */
const TOLERANCE: Record<CurveChannel, number> = {
  rotate: 0.01,
  x: 0.02,
  y: 0.02,
  scaleX: 0.001,
  scaleY: 0.001,
  shearX: 0.05,
  shearY: 0.05,
};

/** Lowercase `[a-z0-9_]`, starting with a letter (`prefix` when it doesn't). */
export function cleanName(raw: string, prefix: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!s) return prefix;
  return /^[a-z]/.test(s) ? s : `${prefix}_${s}`;
}

/** Hands out clean names, unique within one set. */
class Names {
  private readonly used = new Set<string>();
  constructor(private readonly prefix: string) {}
  take(raw: string): string {
    const base = cleanName(raw, this.prefix);
    let name = base;
    for (let n = 2; this.used.has(name); n++) name = `${base}_${n}`;
    this.used.add(name);
    return name;
  }
  reserve(name: string): void {
    this.used.add(name);
  }
}

/** 2×3 affine `[a, b, c, d, x, y]` (x' = a·x + b·y + x). */
type Affine = [number, number, number, number, number, number];

function mul(p: Affine, q: Affine): Affine {
  return [
    p[0] * q[0] + p[1] * q[2],
    p[0] * q[1] + p[1] * q[3],
    p[2] * q[0] + p[3] * q[2],
    p[2] * q[1] + p[3] * q[3],
    p[0] * q[4] + p[1] * q[5] + p[4],
    p[2] * q[4] + p[3] * q[5] + p[5],
  ];
}

function inverse(m: Affine): Affine {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + b * m[5]), -(c * m[4] + d * m[5])];
}

function worldOf(rig: Rig, joint: number): Affine {
  const o = joint * 6;
  const w = rig.world;
  return [w[o] ?? 1, w[o + 1] ?? 0, w[o + 2] ?? 0, w[o + 3] ?? 1, w[o + 4] ?? 0, w[o + 5] ?? 0];
}

function appliedOf(rig: Rig, joint: number): Affine {
  const o = joint * 6;
  const a = rig.applied;
  return [a[o] ?? 1, a[o + 1] ?? 0, a[o + 2] ?? 0, a[o + 3] ?? 1, a[o + 4] ?? 0, a[o + 5] ?? 0];
}

/** Local channels (x, y, rotate, scaleX, scaleY, shearY) of a matrix, shearX 0. */
function channelsOf(m: Affine): [number, number, number, number, number, number] {
  const rotate = Math.atan2(m[2], m[0]) * DEG;
  const sx = Math.hypot(m[0], m[2]);
  const sy = Math.hypot(m[1], m[3]);
  const shearY = wrapDeg(Math.atan2(m[3], m[1]) * DEG - 90 - rotate);
  return [m[4], m[5], rotate, sx, sy, shearY];
}

/** A rectangle of a picture. */
function crop(img: Bitmap, x: number, y: number, w: number, h: number): Bitmap {
  const out = blank(w, h);
  for (let row = 0; row < h; row++) {
    const from = ((y + row) * img.width + x) * 4;
    out.data.set(img.data.subarray(from, from + w * 4), row * w * 4);
  }
  return out;
}

const round = (v: number, places = 3) => {
  const k = 10 ** places;
  const r = Math.round(v * k) / k;
  return Object.is(r, -0) ? 0 : r;
};

/** Per-frame values thinned to the keys a straight line between them can't reproduce. */
export function thinKeys(values: number[], tolerance: number): CurveKey[] {
  const n = values.length;
  if (!n) return [];
  const keep = [0];
  let start = 0;
  for (let end = 2; end < n; end++) {
    const a = values[start] ?? 0;
    const b = values[end] ?? 0;
    let fits = true;
    for (let i = start + 1; i < end; i++) {
      const lerp = a + ((b - a) * (i - start)) / (end - start);
      if (Math.abs((values[i] ?? 0) - lerp) > tolerance) {
        fits = false;
        break;
      }
    }
    if (!fits) {
      keep.push(end - 1);
      start = end - 1;
    }
  }
  if (n > 1) keep.push(n - 1);
  return keep.map((f) => [f, round(values[f] ?? 0)] as CurveKey);
}

/** loop (idle, run), reaction (hit, block, die) or action, by the move's name. */
export function moveKind(name: string): MoveKind {
  const n = name.toLowerCase();
  if (/idle|run|walk|stand|loop|fly|move|swim|breath/.test(n)) return "loop";
  if (/hit|hurt|die|death|dead|block|stun|knock|damage/.test(n)) return "reaction";
  return "action";
}

const DRAWN = new Set(["region", "mesh"]);

interface PieceMap {
  /** Body piece name, when the piece became one. */
  name: string | null;
  /** Rig look name → body look name. */
  looks: Map<string, string>;
}

/** What a converted part picture holds: one look of one piece, from one outfit. */
interface PartJob {
  path: string;
  piece: number;
  outfit: number;
  look: Look;
  /** The piece's own picture in the setup pose: it goes in the scene too. */
  setup: boolean;
}

/** One piece of a character's scene (`scene.json`, see `crates/engine/src/scene.rs`). */
export interface ScenePieceFile {
  name: string;
  joint: string;
  make: "cut";
  outline: Pt[];
  image: string;
  x: number;
  y: number;
}

/** A character's scene: its pieces placed over the master picture, back to front. */
export interface SceneFile {
  canvas: [number, number];
  reference: string;
  pieces: ScenePieceFile[];
  comments: [];
  approved?: string;
}

/**
 * Converts a playable rig into a Mosim body, its part pictures, its scene and its moves. The body
 * is ready at once; `parts()` draws the pictures one at a time (with the scene's pieces and the
 * master picture), `scene` is ready once it has, and `move()` measures one move, so callers can
 * write each as it comes.
 */
export class RigConverter {
  readonly body: BodyFile;
  /** What didn't carry over (shown to whoever imports). */
  readonly notes: string[] = [];
  /** Rig outfit name → body outfit name (the base is not listed). */
  readonly outfits = new Map<string, string>();
  /** Canvas pixels per rig unit. */
  readonly scale: number;
  private readonly data: RigData;
  private readonly options: ConvertOptions;
  private readonly rig: Rig;
  private readonly jointNames: string[];
  private readonly pieceMap: PieceMap[];
  private readonly jobs: PartJob[] = [];
  private readonly origin: Pt;
  private readonly canvas: [number, number];
  /** Body world = K · rig world · correction, per joint. */
  private readonly correction: Affine[];
  /** Body joint (built) index per rig joint, and the built rig's setup channels. */
  private readonly bodyJoint: number[];
  private readonly bodySetup: Float64Array;
  /** Body piece names in the body's own draw order (masks included), for draw-order keys. */
  private readonly maskBefore = new Map<number, string[]>();
  private readonly moveNames = new Names("move");

  constructor(data: RigData, options: ConvertOptions) {
    this.data = data;
    this.options = options;
    const rig = new Rig(data);
    this.rig = rig;
    this.wearAll();
    rig.pose();
    rig.update(0, "off");

    // Names.
    const joints = new Names("joint");
    this.jointNames = data.joints.map((j) => joints.take(j.name));
    const merged = [0];
    const fold = (i: number) => {
      if (i > 0 && !merged.includes(i)) merged.push(i);
    };
    data.outfits.forEach((o, i) => {
      if (o.support) fold(i);
    });
    for (const name of options.base ?? []) fold(data.outfits.findIndex((o) => o.name === name));
    const outfitNames = new Names("outfit");
    outfitNames.reserve("default");
    data.outfits.forEach((o, i) => {
      if (!merged.includes(i)) this.outfits.set(o.name, outfitNames.take(o.name));
    });

    // Scale: the art's own resolution (atlas pixels per unit), then the canvas fits.
    this.scale = this.density();
    const f = options.frame;
    const bounds = f ? { x: f.x, y: f.y, w: f.width, h: f.height } : this.bounds();
    const maxCanvas = options.maxCanvas ?? 2048;
    const span = Math.max(bounds.w, bounds.h, 1);
    if (span * this.scale > maxCanvas - 8) this.scale = (maxCanvas - 8) / span;
    const k = this.scale;
    const margin = f ? 0 : 4;
    this.canvas = [
      Math.max(16, Math.ceil(bounds.w * k) + margin * 2),
      Math.max(16, Math.ceil(bounds.h * k) + margin * 2),
    ];
    this.origin = [round(-bounds.x * k + margin, 2), round((bounds.y + bounds.h) * k + margin, 2)];

    // Joints where the bones are; each points along its bone (so the setup pose is the drawn one).
    const bodyJoints = data.joints.map((j, i) => {
      const w = worldOf(rig, i);
      const at = this.toCanvas(w[4], w[5]);
      const angle = Math.atan2(w[2], w[0]);
      const len = Math.max(1, j.length * Math.hypot(w[0], w[2]) * k);
      const tip: Pt = [
        round(at[0] + Math.cos(angle) * len, 2),
        round(at[1] - Math.sin(angle) * len, 2),
      ];
      return {
        name: this.jointNames[i] ?? `joint_${i}`,
        ...(j.parent >= 0 ? { parent: this.jointNames[j.parent] ?? "" } : {}),
        at,
        tip,
      };
    });

    // Pieces, masks, points and hit shapes, in draw order.
    const pieces = new Names("piece");
    const pieceList: BodyPiece[] = [];
    const masks: BodyMask[] = [];
    const points: BodyPoint[] = [];
    const hitboxes: BodyHitbox[] = [];
    const outfitLooks = new Map<number, Record<string, string>>();
    this.pieceMap = data.pieces.map(() => ({ name: null, looks: new Map() }));
    const skipped = new Map<string, number>();
    const skip = (what: string) => skipped.set(what, (skipped.get(what) ?? 0) + 1);
    data.pieces.forEach((p, pi) => {
      const map = this.pieceMap[pi] as PieceMap;
      const setup = p.look ? this.findLook(pi, p.look) : null;
      const joint = this.jointNames[p.joint] ?? "";
      if (setup && !DRAWN.has(setup.type)) {
        const name = pieces.take(p.name);
        if (setup.type === "clip") {
          const from = data.pieces[pi + 1];
          const end = data.pieces[setup.end];
          if (!from || !end) return;
          map.name = name;
          masks.push({
            name,
            joint,
            polygon: this.canvasPoints(lookVertices(rig, p.joint, setup)),
            from: "", // filled below, once the next piece has its name
            end: "",
          });
          this.maskBefore.set(pi + 1, [...(this.maskBefore.get(pi + 1) ?? []), name]);
          this.pendingMasks.push({
            mask: masks[masks.length - 1] as BodyMask,
            from: pi + 1,
            end: setup.end,
          });
        } else if (setup.type === "point") {
          const w = worldOf(rig, p.joint);
          const [x, y] = rig.toWorld(p.joint, setup.x, setup.y);
          const angle = Math.atan2(w[2], w[0]) * DEG + setup.rotate;
          points.push({ name, joint, at: this.toCanvas(x, y), rotate: round(angle, 2) });
          map.name = name;
        } else if (setup.type === "box") {
          const poly = this.canvasPoints(lookVertices(rig, p.joint, setup));
          if (poly.length >= 3) hitboxes.push({ name, joint, polygon: poly });
          map.name = name;
        } else skip("paths");
        return;
      }
      // Drawn looks from every outfit.
      const lookNames = new Names("look");
      const name = pieces.take(p.name);
      map.name = name;
      const piece: BodyPiece = { name, image: "", joint };
      const baseLooks: Record<string, string> = {};
      const meshes: Record<string, BodyMesh> = {};
      // The folded outfits make one set of base looks (later ones win); the rest stay outfits.
      const sets: { oi: number; looks: Map<string, Look> }[] = [{ oi: 0, looks: new Map() }];
      for (const oi of merged) {
        for (const [n, l] of data.outfits[oi]?.looks.get(pi) ?? []) sets[0]?.looks.set(n, l);
      }
      data.outfits.forEach((o, oi) => {
        if (!merged.includes(oi)) sets.push({ oi, looks: o.looks.get(pi) ?? new Map() });
      });
      for (const { oi, looks } of sets) {
        for (const [lookName, look] of looks) {
          if (!DRAWN.has(look.type)) {
            if (lookName !== p.look)
              skip(look.type === "clip" ? "switched clipping" : "switched points and boxes");
            continue;
          }
          if (!options.resolve((look as { image: string }).image)) {
            skip("looks whose art is missing");
            continue;
          }
          let ln = map.looks.get(lookName);
          if (!ln) {
            ln = lookNames.take(lookName);
            if (ln === name) ln = lookNames.take(`${lookName}_look`);
            map.looks.set(lookName, ln);
          }
          const outfit = oi === 0 ? null : (data.outfits[oi]?.name ?? "");
          const folder = outfit === null ? "parts" : `parts/${this.outfits.get(outfit)}`;
          // The piece's setup picture is `parts/<piece>.png`, as the scene writes it.
          const setup = oi === 0 && lookName === p.look;
          const path = setup ? `parts/${name}.png` : `${folder}/${name}--${ln}.png`;
          this.jobs.push({ path, piece: pi, outfit: oi, look, setup });
          if (look.type === "mesh") meshes[path] = this.meshOf(p.joint, look);
          if (oi === 0) baseLooks[ln] = path;
          else {
            const list = outfitLooks.get(oi) ?? {};
            list[`${name}--${ln}`] = path;
            outfitLooks.set(oi, list);
          }
        }
      }
      const first = Object.values(baseLooks)[0] ?? this.jobs.find((j) => j.piece === pi)?.path;
      if (!first) {
        map.name = null;
        return;
      }
      const setupName = p.look ? map.looks.get(p.look) : undefined;
      piece.image = (setupName && baseLooks[setupName]) || first;
      if (Object.keys(baseLooks).length) piece.looks = baseLooks;
      if (setupName) piece.look = setupName;
      else piece.hidden = true;
      if (Object.keys(meshes).length) piece.meshes = meshes;
      const c = p.color;
      if (c.some((v) => Math.abs(v - 1) > 1e-3)) piece.color = colorHex(c);
      if (p.blend !== "normal") piece.blend = p.blend;
      if (p.dark) skip("shadow tints");
      pieceList.push(piece);
    });
    for (const { mask, from, end } of this.pendingMasks) {
      mask.from = this.pieceMap[from]?.name ?? "";
      mask.end = this.pieceMap[end]?.name ?? mask.from;
    }

    // Outfits.
    const bodyOutfits: BodyOutfit[] = [];
    data.outfits.forEach((o, oi) => {
      if (merged.includes(oi)) return;
      const looks = outfitLooks.get(oi);
      const out: BodyOutfit = { name: this.outfits.get(o.name) ?? o.name };
      if (looks) out.looks = looks;
      bodyOutfits.push(out);
    });

    // Dangles on the joints the rig's own springs move.
    const dangleNames = new Names("dangle");
    for (const j of this.jointNames) dangleNames.reserve(j);
    const dangles: BodyDangle[] = data.dangles.map((d, di) => {
      const jd = data.joints[d.joint];
      const at = bodyJoints[d.joint];
      const name = dangleNames.take(`${this.jointNames[d.joint]}_sway`);
      const settings: DangleSettings = {
        inertia: round(Math.min(1, Math.max(0, d.inertia))),
        strength: round(Math.max(0, d.strength)),
        damping: round(Math.min(1, Math.max(0, d.damping))),
        mass: round(Math.max(0.01, d.mass)),
        gravity: round(d.gravity),
        wind: round(d.wind),
      };
      const always = merged.some((oi) => data.outfits[oi]?.dangles.includes(di));
      for (const o of always ? [] : data.outfits) {
        if (!o.dangles.includes(di)) continue;
        const out = bodyOutfits.find((b) => b.name === this.outfits.get(o.name));
        if (out) out.dangles = [...(out.dangles ?? []), name];
      }
      return {
        name,
        parent:
          jd && jd.parent >= 0 ? (this.jointNames[jd.parent] ?? "") : (this.jointNames[0] ?? ""),
        points: [at?.at ?? [0, 0], at?.tip ?? [0, 1]],
        bones: [this.jointNames[d.joint] ?? ""],
        settings,
      };
    });
    if ((data.paths ?? []).length) skip("paths joints ride on (their moves are kept)");

    this.body = {
      template: options.template ?? "prop",
      canvas: this.canvas,
      origin: this.origin,
      joints: bodyJoints,
      pieces: pieceList,
      ...(dangles.length ? { dangles } : {}),
      ...(bodyOutfits.length ? { outfits: bodyOutfits } : {}),
      ...(points.length ? { points } : {}),
      ...(hitboxes.length ? { hitboxes } : {}),
      ...(masks.length ? { masks } : {}),
    };
    for (const [what, n] of skipped) this.notes.push(`${n} ${what} not carried over`);

    // How the body's joints relate to the rig's, for measuring moves.
    const built = buildBody(this.body);
    const bodyRig = new Rig(built.rig);
    bodyRig.wear(built.rig.outfits.map((_, i) => i).filter((i) => i > 0));
    bodyRig.pose();
    bodyRig.update(0, "off");
    this.bodyJoint = this.jointNames.map((n) => built.joint(n));
    this.bodySetup = new Float64Array(built.rig.joints.length * CHANNELS);
    built.rig.joints.forEach((j, i) => {
      const o = i * CHANNELS;
      this.bodySetup[o + CH.x] = j.x;
      this.bodySetup[o + CH.y] = j.y;
      this.bodySetup[o + CH.rotate] = j.rotate;
      this.bodySetup[o + CH.scaleX] = j.scaleX;
      this.bodySetup[o + CH.scaleY] = j.scaleY;
      this.bodySetup[o + CH.shearX] = j.shearX;
      this.bodySetup[o + CH.shearY] = j.shearY;
    });
    const K: Affine = [k, 0, 0, k, 0, 0];
    this.correction = data.joints.map((_, i) => {
      const b = this.bodyJoint[i] ?? -1;
      const bw = b >= 0 ? worldOf(bodyRig, b) : ([1, 0, 0, 1, 0, 0] as Affine);
      return mul(inverse(mul(K, worldOf(rig, i))), bw);
    });
  }

  private readonly pendingMasks: { mask: BodyMask; from: number; end: number }[] = [];

  /** Every outfit worn, so every joint is active and every constraint runs. */
  private wearAll(): void {
    this.rig.wear(this.data.outfits.map((_, i) => i).filter((i) => i > 0));
  }

  private toCanvas(x: number, y: number): Pt {
    const [ox, oy] = this.origin ?? [0, 0];
    return [round(ox + x * this.scale, 2), round(oy - y * this.scale, 2)];
  }

  private canvasPoints(world: Float32Array | Float64Array): Pt[] {
    const out: Pt[] = [];
    for (let i = 0; i + 1 < world.length; i += 2)
      out.push(this.toCanvas(world[i] ?? 0, world[i + 1] ?? 0));
    return out;
  }

  /** A piece's look by name, from the base or any outfit. */
  private findLook(piece: number, name: string): Look | null {
    for (const o of this.data.outfits) {
      const look = o.looks.get(piece)?.get(name);
      if (look) return look;
    }
    return null;
  }

  /** Atlas pixels per rig unit, the most common across looks (1 when unknown). */
  private density(): number {
    const seen: number[] = [];
    for (const o of this.data.outfits) {
      for (const looks of o.looks.values()) {
        for (const look of looks.values()) {
          if (look.type !== "region" && look.type !== "mesh") continue;
          const r = this.options.resolve(look.image);
          if (!r || look.width <= 0) continue;
          const d = r.origW / look.width;
          if (Number.isFinite(d) && d > 0) seen.push(d);
        }
      }
    }
    if (!seen.length) return 1;
    seen.sort((a, b) => a - b);
    return seen[Math.floor(seen.length / 2)] ?? 1;
  }

  /** Setup-pose bounds (rig units) of every drawn look in every outfit. */
  private bounds(): { x: number; y: number; w: number; h: number } {
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    const add = (x: number, y: number) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    };
    this.data.outfits.forEach((o) => {
      for (const [pi, looks] of o.looks) {
        for (const look of looks.values()) {
          if (!DRAWN.has(look.type)) continue;
          const item = this.item(pi, look as Look & { type: "region" | "mesh" });
          if (!item) continue;
          for (let i = 0; i + 1 < item.positions.length; i += 2)
            add(item.positions[i] ?? 0, item.positions[i + 1] ?? 0);
        }
      }
    });
    for (let j = 0; j < this.data.joints.length; j++) {
      const [x, y] = this.rig.origin(j);
      add(x, y);
    }
    if (!Number.isFinite(x0)) return { x: -50, y: 0, w: 100, h: 100 };
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  /** A look drawn in the setup pose, white (its piece's colour is kept on the piece). */
  private item(piece: number, look: Look & { type: "region" | "mesh" }) {
    const rig = this.rig;
    const o = piece * 4;
    const saved = rig.colors.slice(o, o + 4);
    rig.colors.set([1, 1, 1, 1], o);
    const item = drawPiece(rig, piece, look, this.options.resolve, [1, 1, 1, 1]);
    rig.colors.set(saved, o);
    if (item) delete item.dark;
    return item;
  }

  private meshOf(joint: number, look: Look & { type: "mesh" }): BodyMesh {
    const world = lookVertices(this.rig, joint, look);
    const vertices: number[] = [];
    for (const [x, y] of this.canvasPoints(world)) vertices.push(x, y);
    const weights: [string, number][][] = [];
    if (look.weights) {
      let p = 0;
      for (let v = 0; v < look.count; v++) {
        const n = look.weights[p++] ?? 0;
        const list: [string, number][] = [];
        for (let i = 0; i < n; i++) {
          const j = look.weights[p] ?? 0;
          const w = look.weights[p + 3] ?? 0;
          p += 4;
          if (w > 0) list.push([this.jointNames[j] ?? "", round(w, 4)]);
        }
        weights.push(list);
      }
    } else {
      const name = this.jointNames[joint] ?? "";
      for (let v = 0; v < look.count; v++) weights.push([[name, 1]]);
    }
    return { vertices, triangles: [...look.triangles], hull: look.hull, weights };
  }

  /** Part pictures, one at a time: `[body-relative path, canvas-sized picture]` (straight alpha). */
  *parts(): Generator<[string, Bitmap]> {
    const [w, h] = this.canvas;
    const k = this.scale;
    const [ox, oy] = this.origin;
    const view = { x: (w / 2 - ox) / k, y: (oy - h / 2) / k, zoom: k };
    const master = blank(w, h);
    const pieces: ScenePieceFile[] = [];
    for (const job of this.jobs) {
      const item = this.item(job.piece, job.look as Look & { type: "region" | "mesh" });
      const target = blank(w, h);
      if (item)
        rasterize(target, [{ ...item, blend: "normal" }], view, { pages: this.options.pages });
      const part = straight(target);
      yield [job.path, part];
      if (!job.setup || !item) continue;
      // The scene: the piece cut from its part (placed back where it was) and drawn on the master.
      const data = this.data.pieces[job.piece];
      const name = this.pieceMap[job.piece]?.name;
      const box = opaqueBox(part, 0);
      if (!data || !name || !box) continue;
      const color = item.color.map((v, i) => v * (data.color[i] ?? 1)) as Rgba;
      rasterize(master, [{ ...item, color, blend: data.blend }], view, {
        pages: this.options.pages,
      });
      const [bx, by, bw, bh] = box;
      const image = `scene/pieces/${name}.png`;
      yield [image, crop(part, bx, by, bw, bh)];
      pieces.push({
        name,
        joint: this.jointNames[data.joint] ?? "",
        make: "cut",
        outline: [
          [bx, by],
          [bx + bw, by],
          [bx + bw, by + bh],
          [bx, by + bh],
        ],
        image,
        x: bx + bw / 2,
        y: by + bh / 2,
      });
    }
    yield ["master.png", straight(master)];
    this.sceneFile = { canvas: [w, h], reference: "master.png", pieces, comments: [] };
  }

  private sceneFile: SceneFile | null = null;

  /** The scene (`scene.json`): every piece shown in the setup pose, placed over `master.png`. Ready once `parts()` has run. */
  get scene(): SceneFile | null {
    return this.sceneFile;
  }

  /** Paths of every part picture `parts()` makes. */
  get partPaths(): string[] {
    return this.jobs.map((j) => j.path);
  }

  /** Every move's rig name, in order. */
  get clipNames(): string[] {
    return this.data.clipNames;
  }

  /** The move a rig clip becomes, measured frame by frame (null when the rig has no such clip). */
  move(clipName: string): MoveFile | null {
    const clip = this.data.clip(clipName);
    if (!clip) return null;
    return this.measure(clip);
  }

  private measure(clip: ClipData): MoveFile {
    const { data, rig } = this;
    const fps = data.fps > 0 ? data.fps : 30;
    const frames = Math.max(1, Math.round(clip.length * fps));
    const K: Affine = [this.scale, 0, 0, this.scale, 0, 0];
    const n = data.joints.length;
    const series: number[][][] = Array.from({ length: n }, () => [[], [], [], [], [], []]);
    const looks: (string | null)[][] = data.pieces.map(() => []);
    const colors: Rgba[][] = data.pieces.map(() => []);
    const orders: (string[] | null)[] = [];
    const setupOrder = this.bodyOrder(data.pieces.map((_, i) => i));
    let deformed = false;
    const bodyWorld: Affine[] = new Array(n);
    this.wearAll();
    for (let f = 0; f <= frames; f++) {
      const t = Math.min(f / fps, clip.length);
      rig.pose();
      applyClip(rig, clip, t, { pieces: true });
      rig.update(0, "off");
      if (rig.deform.size) deformed = true;
      for (let j = 0; j < n; j++) {
        bodyWorld[j] = mul(mul(K, worldOf(rig, j)), this.correction[j] as Affine);
      }
      for (let j = 0; j < n; j++) {
        const b = this.bodyJoint[j] ?? -1;
        if (b < 0) continue;
        const parent = data.joints[j]?.parent ?? -1;
        const world = bodyWorld[j] as Affine;
        let local = world;
        if (parent >= 0) {
          const pw = bodyWorld[parent] as Affine;
          // A parent squashed flat (scale 0 hides things) can't be undone: its child keeps the
          // rig's own local transform, carried into the body's joint frames.
          local =
            Math.abs(pw[0] * pw[3] - pw[1] * pw[2]) > 1e-6
              ? mul(inverse(pw), world)
              : mul(
                  mul(inverse(this.correction[parent] as Affine), appliedOf(rig, j)),
                  this.correction[j] as Affine,
                );
        }
        const ch = channelsOf(local);
        const s = series[j] as number[][];
        for (let c = 0; c < 6; c++) (s[c] as number[]).push(ch[c] ?? 0);
      }
      data.pieces.forEach((_, p) => {
        looks[p]?.push(rig.looks[p] ?? null);
        colors[p]?.push(rig.pieceColor(p));
      });
      const order = this.bodyOrder(rig.order);
      orders.push(order.join("|") === setupOrder.join("|") ? null : order);
    }

    // Joint channels → one layer of change from the body's setup.
    const curves: CurveSet = {};
    for (let j = 0; j < n; j++) {
      const b = this.bodyJoint[j] ?? -1;
      if (b < 0) continue;
      const o = b * CHANNELS;
      const setup = this.bodySetup;
      const [xs, ys, rs, sxs, sys, shs] = series[j] as number[][];
      const chans: Partial<Record<CurveChannel, CurveKey[]>> = {};
      const put = (ch: CurveChannel, values: number[]) => {
        if (values.every((v) => Math.abs(v) <= TOLERANCE[ch])) return;
        chans[ch] = thinKeys(values, TOLERANCE[ch]);
      };
      let last: number | null = null;
      put(
        "rotate",
        (rs ?? []).map((r) => {
          let v = wrapDeg(r - (setup[o + CH.rotate] ?? 0));
          if (last !== null) v = last + wrapDeg(v - last);
          last = v;
          return v;
        }),
      );
      put(
        "x",
        (xs ?? []).map((v) => v - (setup[o + CH.x] ?? 0)),
      );
      put(
        "y",
        (ys ?? []).map((v) => v - (setup[o + CH.y] ?? 0)),
      );
      put(
        "scaleX",
        (sxs ?? []).map((v) => v / (setup[o + CH.scaleX] || 1) - 1),
      );
      put(
        "scaleY",
        (sys ?? []).map((v) => v / (setup[o + CH.scaleY] || 1) - 1),
      );
      let lastShear: number | null = null;
      put(
        "shearY",
        (shs ?? []).map((v) => {
          let d = wrapDeg(v - (setup[o + CH.shearY] ?? 0));
          if (lastShear !== null) d = lastShear + wrapDeg(d - lastShear);
          lastShear = d;
          return d;
        }),
      );
      if (Object.keys(chans).length) curves[this.jointNames[j] ?? ""] = chans;
    }

    // Looks and colours, by piece.
    const lookKeys: Record<string, LookKey[]> = {};
    const colorKeys: Record<string, ColorKey[]> = {};
    data.pieces.forEach((p, pi) => {
      const map = this.pieceMap[pi];
      if (!map?.name || !DRAWN.has(this.findLook(pi, p.look ?? "")?.type ?? "region")) return;
      const list = looks[pi] ?? [];
      const keys: LookKey[] = [];
      let prev: string | null | undefined = p.look;
      list.forEach((l, f) => {
        if (l === prev) return;
        keys.push([f, l === null ? null : (map.looks.get(l) ?? null)]);
        prev = l;
      });
      if (keys.length) lookKeys[map.name] = keys;
      const cs = colors[pi] ?? [];
      const setup = p.color;
      if (cs.some((c) => c.some((v, i) => Math.abs(v - (setup[i] ?? 1)) > 1 / 255))) {
        const kept = new Set<number>([0, cs.length - 1]);
        for (let ch = 0; ch < 4; ch++) {
          for (const [f] of thinKeys(
            cs.map((c) => c[ch] ?? 1),
            1 / 255,
          ))
            kept.add(f);
        }
        colorKeys[map.name] = [...kept]
          .sort((a, b) => a - b)
          .map((f) => [f, colorHex(cs[f] ?? [1, 1, 1, 1])] as ColorKey);
      }
    });

    // Draw order, held until it changes.
    const order: OrderKey[] = [];
    let prevOrder: string | null = "";
    orders.forEach((o, f) => {
      const key = o ? o.join("|") : null;
      if (key === prevOrder || (f === 0 && key === null)) {
        prevOrder = key;
        return;
      }
      order.push(o ? { at: f, ...orderChange(setupOrder, o) } : { at: f });
      prevOrder = key;
    });

    const beats: Beat[] = clip.events.map((e) => ({
      at: round(e.t * fps, 2),
      signal: e.name,
    }));
    if (deformed || clip.deforms.length)
      this.noteOnce("mesh bends keyed in some moves not carried over");

    const name = this.moveNames.take(clip.name);
    return {
      name,
      kind: moveKind(clip.name),
      fps,
      length: frames,
      poses: [{ at: 0, role: "ready" }],
      layers: [{ name: "imported", curves }],
      ...(Object.keys(lookKeys).length ? { looks: lookKeys } : {}),
      ...(Object.keys(colorKeys).length ? { colors: colorKeys } : {}),
      ...(order.length ? { order } : {}),
      ...(beats.length ? { beats } : {}),
      ...(name !== clip.name ? { notes: `Imported from ${clip.name}.` } : {}),
    };
  }

  private noteOnce(note: string): void {
    if (!this.notes.includes(note)) this.notes.push(note);
  }

  /** Body piece names (masks included) for a rig draw order. */
  private bodyOrder(order: readonly number[]): string[] {
    const out: string[] = [];
    for (const p of order) {
      for (const m of this.maskBefore.get(p) ?? []) out.push(m);
      const name = this.pieceMap[p]?.name;
      if (name && !out.includes(name) && this.body.pieces.some((b) => b.name === name))
        out.push(name);
    }
    return out;
  }
}
