/**
 * The rig model (doc 19): a small posed body, self-moving dangles and timed beats.
 *
 * Written from Mosim's own format only (clean room). Coordinates are y up, in art pixels.
 * Rotations are degrees. Everything is index-based so a pose is a few flat arrays.
 *
 * Words: a **joint** is a posable bone; a **piece** is a place on a joint that draws one
 * **look** (a picture: region or mesh) at a time; an **outfit** brings looks, joints and
 * constraints; a **reach** is an IK link (a handle's pin); a **follow** copies another joint's
 * transform; a **dangle** is a spring that moves a joint by itself; a **clip** is a move baked
 * into channels.
 */

export type Inherit =
  | "normal"
  | "onlyTranslation"
  | "noRotationOrReflection"
  | "noScale"
  | "noScaleOrReflection";

export type Blend = "normal" | "additive" | "multiply" | "screen";

/** Local transform channels, in this order in pose buffers. */
export const CH = { x: 0, y: 1, rotate: 2, scaleX: 3, scaleY: 4, shearX: 5, shearY: 6 } as const;
export const CHANNELS = 7;

export interface JointData {
  name: string;
  /** Index of the parent joint, -1 for the root. Parents always come before children. */
  parent: number;
  x: number;
  y: number;
  rotate: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  shearY: number;
  length: number;
  inherit: Inherit;
  /** Only active when an outfit that lists it is worn. */
  outfit: boolean;
  /** Editor colour hint (x-ray), optional. */
  color?: string;
}

export interface RegionLook {
  type: "region";
  /** Image key: an atlas region path, or a part file. */
  image: string;
  x: number;
  y: number;
  rotate: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  color: Rgba;
}

export interface MeshLook {
  type: "mesh";
  image: string;
  /** UVs in the image's own 0..1 space (before atlas packing), 2 per vertex. */
  uvs: number[];
  triangles: number[];
  /** Unweighted: x,y per vertex in the joint's space. */
  vertices?: number[];
  /** Weighted: per vertex `n, (joint, x, y, w) × n`, flat. */
  weights?: number[];
  /** Vertex count. */
  count: number;
  hull: number;
  width: number;
  height: number;
  color: Rgba;
  /** Edges for editors (pairs of vertex indices), optional. */
  edges?: number[];
}

export interface PointLook {
  type: "point";
  x: number;
  y: number;
  rotate: number;
}

/** Clips every piece drawn after this one, up to and including `end`. */
export interface ClipLook {
  type: "clip";
  end: number;
  vertices?: number[];
  weights?: number[];
  count: number;
}

/** Hit or bounds polygon (not drawn). */
export interface BoxLook {
  type: "box";
  vertices?: number[];
  weights?: number[];
  count: number;
}

/**
 * A bezier path joints can be laid along (not drawn). Vertices run handle, point, handle per knot
 * (`count / 3` knots); an open path drops the first and last handle when walked.
 */
export interface PathLook {
  type: "path";
  vertices?: number[];
  weights?: number[];
  count: number;
  closed: boolean;
  /** Spaces joints by true distance along the path (else by bezier time, cheaper). */
  even: boolean;
  /** Setup length from the start to the end of each curve. */
  lengths: number[];
}

export type Look = RegionLook | MeshLook | PointLook | ClipLook | BoxLook | PathLook;

export type Rgba = [number, number, number, number];

export interface PieceData {
  name: string;
  joint: number;
  color: Rgba;
  /** Look shown in the setup pose (looked up in the worn outfits). */
  look: string | null;
  blend: Blend;
  /**
   * Dark tint (rgb, alpha unused): the colour the picture's dark parts take, so shading can be
   * recoloured (Spine's two-colour tint). Only pieces with one draw with it.
   */
  dark?: Rgba;
  /** Tint masks: the piece this one tints (drawn only while that piece shows its own look). */
  tintOf?: number;
}

export interface OutfitData {
  name: string;
  /** piece index → look name → look. */
  looks: Map<number, Map<string, Look>>;
  joints: number[];
  reaches: number[];
  follows: number[];
  dangles: number[];
  paths?: number[];
  /** Piece colours while worn (tint masks), later outfits win. */
  tints?: Map<number, Rgba>;
  /**
   * Worn under every dress: it only brings looks that moves switch to and no other outfit has
   * (faces for expressions, held props), never a setup look, so it cannot change a dress.
   */
  support?: boolean;
}

/** IK: one or two joints reach for a target joint. */
export interface ReachData {
  name: string;
  order: number;
  joints: number[];
  target: number;
  mix: number;
  /** 1 bends one way, -1 the other. */
  bend: 1 | -1;
  softness: number;
  compress: boolean;
  stretch: boolean;
  outfit: boolean;
}

export interface FollowAmounts {
  rotate: number;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  shearY: number;
}

/** Copies a target joint's transform (plus an offset) into some joints, by amounts. */
export interface FollowData {
  name: string;
  order: number;
  joints: number[];
  target: number;
  local: boolean;
  relative: boolean;
  offset: FollowAmounts;
  mix: FollowAmounts;
  outfit: boolean;
}

/** Where the first joint sits on a path: path units, or a share of its length. */
export type PathPosition = "fixed" | "percent";
/**
 * Gap between joints: `length` (each joint's own length plus the gap), `fixed` units, `percent`
 * of the path, or `proportional` (the path shared out by joint lengths).
 */
export type PathSpacing = "length" | "fixed" | "percent" | "proportional";
/** `tangent` turns each joint along the path; `chain` points it at the next; `chainScale` also stretches it there. */
export type PathRotate = "tangent" | "chain" | "chainScale";

/** Lays joints along the path a piece shows (a vine, a tread, a bendy limb). */
export interface PathData {
  name: string;
  order: number;
  joints: number[];
  /** The piece whose path look is followed. */
  piece: number;
  positionMode: PathPosition;
  spacingMode: PathSpacing;
  rotateMode: PathRotate;
  /** Degrees added to each joint's turn. */
  rotate: number;
  position: number;
  spacing: number;
  /** How much of the turn and of the x, y move the path takes over (0..1). */
  mix: { rotate: number; x: number; y: number };
  outfit: boolean;
}

/** A spring that moves a joint by itself (hair, cloth, tails). */
export interface DangleData {
  name: string;
  order: number;
  joint: number;
  /** How much of each output the spring drives (0..1). */
  x: number;
  y: number;
  rotate: number;
  scaleX: number;
  shearX: number;
  /** Max speed, units per second. */
  limit: number;
  /** Simulation steps per second. */
  fps: number;
  inertia: number;
  strength: number;
  damping: number;
  mass: number;
  wind: number;
  gravity: number;
  mix: number;
  outfit: boolean;
  /** Settings the move's all-dangles keys drive (Spine's `*Global` flags). */
  global?: DangleKey[];
}

/** Dangle settings a move can key, in this order in `Rig.dangleSettings`. */
export const DANGLE_KEYS = [
  "inertia",
  "strength",
  "damping",
  "mass",
  "wind",
  "gravity",
  "mix",
] as const;
export type DangleKey = (typeof DANGLE_KEYS)[number];

/** A move's keys for one dangle (or all of them), and the times it restarts. */
export type DangleTrack = { [K in DangleKey]?: Keys } & { resets?: number[] };

/** Bezier handles in absolute (time, value) per value: `[t1, v1, t2, v2]`. */
export type Curve = 0 | 1 | number[];
export const LINEAR = 0;
export const STEPPED = 1;

/** Keys for one channel group (one or more values per key). */
export interface Keys {
  /** Values per key. */
  n: number;
  times: Float64Array;
  /** `times.length * n` values. */
  values: Float64Array;
  /** Curve leaving each key; bezier arrays hold 4 numbers per value. */
  curves: Curve[];
}

export interface StepKeys<T> {
  times: number[];
  values: T[];
}

export interface JointTrack {
  rotate?: Keys;
  translate?: Keys;
  x?: Keys;
  y?: Keys;
  scale?: Keys;
  scaleX?: Keys;
  scaleY?: Keys;
  shear?: Keys;
  shearX?: Keys;
  shearY?: Keys;
}

export interface PieceTrack {
  look?: StepKeys<string | null>;
  /** r, g, b, a. */
  color?: Keys;
  /** Dark tint r, g, b (pieces with `dark`). */
  dark?: Keys;
}

export interface DeformTrack {
  outfit: string;
  piece: number;
  look: string;
  /** Per key: offsets for every vertex value (x,y per vertex, or per weighted influence). */
  keys: Keys;
}

/** Keys of a path: position, spacing, and mixes (rotate, x, y). */
export interface PathTrack {
  position?: Keys;
  spacing?: Keys;
  mix?: Keys;
}

export interface ClipEvent {
  t: number;
  name: string;
  int?: number;
  float?: number;
  string?: string;
  /** Sound beats: loudness 0..1 and left/right -1..1. */
  volume?: number;
  balance?: number;
}

export interface ClipData {
  name: string;
  length: number;
  joints: Map<number, JointTrack>;
  pieces: Map<number, PieceTrack>;
  /** mix, softness, bend (sign). */
  reaches: Map<number, Keys>;
  /** rotate, x, y, scaleX, scaleY, shearY mixes. */
  follows: Map<number, Keys>;
  /** Keyed settings and resets per dangle. */
  dangles: Map<number, DangleTrack>;
  paths?: Map<number, PathTrack>;
  /** Keys for every dangle whose `global` lists the setting; `resets` restart them all. */
  danglesAll?: DangleTrack;
  drawOrder?: StepKeys<number[] | null>;
  deforms: DeformTrack[];
  events: ClipEvent[];
}

export interface RigData {
  name: string;
  /** Authoring frame rate (moves and measures). */
  fps: number;
  joints: JointData[];
  pieces: PieceData[];
  /** `outfits[0]` is always worn (the base). */
  outfits: OutfitData[];
  reaches: ReachData[];
  follows: FollowData[];
  dangles: DangleData[];
  paths?: PathData[];
  /** Clip names in the source order. */
  clipNames: string[];
  /** Clips are built on first use. */
  clip(name: string): ClipData | null;
  /** Physics reference scale (units per metre, roughly). */
  referenceScale: number;
  /** Bounds in the setup pose, if known. */
  bounds?: { x: number; y: number; width: number; height: number };
}

export const WHITE: Rgba = [1, 1, 1, 1];

export function jointIndex(rig: RigData, name: string): number {
  return rig.joints.findIndex((j) => j.name === name);
}

export function emptyClip(name: string, length: number): ClipData {
  return {
    name,
    length,
    joints: new Map(),
    pieces: new Map(),
    reaches: new Map(),
    follows: new Map(),
    dangles: new Map(),
    deforms: [],
    events: [],
  };
}

export function keysOf(n: number, frames: { t: number; v: number[]; c?: Curve }[]): Keys {
  const times = new Float64Array(frames.length);
  const values = new Float64Array(frames.length * n);
  const curves: Curve[] = [];
  frames.forEach((f, i) => {
    times[i] = f.t;
    for (let k = 0; k < n; k++) values[i * n + k] = f.v[k] ?? 0;
    curves.push(f.c ?? LINEAR);
  });
  return { n, times, values, curves };
}
