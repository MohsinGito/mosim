import type { ClipData, Keys } from "./model";

/** Timing numbers for a move (doc 19, Measure), also printed by `mosim anim measure`. */
export interface MoveMeasure {
  name: string;
  /** Seconds. */
  length: number;
  frames: number;
  /** Joints with at least one channel that changes. */
  jointsMoved: number;
  /** Channel groups with keys (rotate, translate, scale, …). */
  timelines: number;
  keys: number;
  keysPerSecond: number;
  /** Gaps between neighbouring keys, in frames: 1, 2, 3–5, 6–10, 11–20, 21+. */
  gaps: [number, number, number, number, number, number];
  /** Share of segments by curve. */
  curves: { linear: number; stepped: number; bezier: number };
  /** Median gap in frames. */
  medianGap: number;
}

export const GAP_LABELS = ["1", "2", "3–5", "6–10", "11–20", "21+"] as const;

function gapBucket(frames: number): number {
  if (frames <= 1) return 0;
  if (frames <= 2) return 1;
  if (frames <= 5) return 2;
  if (frames <= 10) return 3;
  if (frames <= 20) return 4;
  return 5;
}

function changes(k: Keys): boolean {
  const { n, values } = k;
  for (let i = n; i < values.length; i++) {
    if (Math.abs((values[i] ?? 0) - (values[i % n] ?? 0)) > 1e-4) return true;
  }
  return false;
}

export function measureClip(clip: ClipData, fps = 30): MoveMeasure {
  const gaps: MoveMeasure["gaps"] = [0, 0, 0, 0, 0, 0];
  const curves = { linear: 0, stepped: 0, bezier: 0 };
  const all: number[] = [];
  let keys = 0;
  let timelines = 0;
  let moved = 0;
  const visit = (k: Keys | undefined) => {
    if (!k || k.times.length === 0) return false;
    timelines++;
    keys += k.times.length;
    for (let i = 0; i + 1 < k.times.length; i++) {
      const g = Math.round(((k.times[i + 1] ?? 0) - (k.times[i] ?? 0)) * fps);
      const b = gapBucket(g);
      gaps[b] = (gaps[b] ?? 0) + 1;
      all.push(g);
      const c = k.curves[i];
      if (c === 1) curves.stepped++;
      else if (Array.isArray(c)) curves.bezier++;
      else curves.linear++;
    }
    return changes(k);
  };
  for (const track of clip.joints.values()) {
    let any = false;
    for (const k of Object.values(track)) any = visit(k) || any;
    if (any) moved++;
  }
  for (const track of clip.pieces.values()) visit(track.color);
  for (const k of clip.reaches.values()) visit(k);
  const segs = curves.linear + curves.stepped + curves.bezier || 1;
  all.sort((a, b) => a - b);
  return {
    name: clip.name,
    length: clip.length,
    frames: Math.round(clip.length * fps),
    jointsMoved: moved,
    timelines,
    keys,
    keysPerSecond: clip.length > 0 ? keys / clip.length : keys,
    gaps,
    curves: {
      linear: curves.linear / segs,
      stepped: curves.stepped / segs,
      bezier: curves.bezier / segs,
    },
    medianGap: all.length ? (all[all.length >> 1] ?? 0) : 0,
  };
}

/** Joints a clip actually moves (x-ray: posed vs left to dangles). */
export function movedJoints(clip: ClipData): Set<number> {
  const out = new Set<number>();
  for (const [joint, track] of clip.joints) {
    if (Object.values(track).some((k) => k && changes(k))) out.add(joint);
  }
  return out;
}

type SegKind = "linear" | "stepped" | "bezier";

const POSE_KEYS = new Set(["at", "role", "spacing", "label", "note"]);

function spacingKind(spacing: unknown): SegKind {
  if (spacing === "hold") return "stepped";
  if (spacing === "linear") return "linear";
  return "bezier";
}

function curveKind(key: readonly unknown[]): SegKind {
  if (key.length === 4) return "bezier";
  if (key[2] === "step") return "stepped";
  if (key[2] === "smooth") return "bezier";
  return "linear";
}

/**
 * The same numbers for one of our moves, read from how it was keyed (the baked clip keys every
 * frame, which says nothing about that): each joint is a timeline with a key on every pose that
 * names it and on every curve key (fine curves and layers); colours and draw order count too.
 */
export function measureMove(move: {
  name: string;
  fps?: number;
  length: number;
  poses: { at: number; spacing?: unknown; [k: string]: unknown }[];
  curves?: Record<string, Partial<Record<string, readonly (readonly unknown[])[]>>>;
  layers?: { curves: Record<string, Partial<Record<string, readonly (readonly unknown[])[]>>> }[];
  colors?: Record<string, readonly (readonly unknown[])[]>;
  order?: { at: number }[];
}): MoveMeasure {
  const fps = move.fps ?? 30;
  const poses = [...move.poses].sort((a, b) => a.at - b.at);
  // Timeline → frame → how the gap after it plays.
  const lines = new Map<string, Map<number, SegKind>>();
  const key = (line: string, frame: number, kind: SegKind, wins: boolean) => {
    let m = lines.get(line);
    if (!m) {
      m = new Map();
      lines.set(line, m);
    }
    const f = Math.round(frame);
    if (wins || !m.has(f)) m.set(f, kind);
  };
  const named = new Set<string>();
  poses.forEach((p, i) => {
    const kind = spacingKind(poses[i + 1]?.spacing);
    const goals = Object.keys(p).filter((k) => !POSE_KEYS.has(k));
    if (goals.length === 0) key("pose", p.at, kind, false);
    for (const g of goals) {
      named.add(g);
      key(g, p.at, kind, false);
    }
  });
  const curveSets = [move.curves, ...(move.layers ?? []).map((l) => l.curves)];
  for (const set of curveSets) {
    for (const [joint, chans] of Object.entries(set ?? {})) {
      for (const keys of Object.values(chans)) {
        if (!keys?.length) continue;
        named.add(joint);
        for (const k of keys) key(joint, Number(k[0]) || 0, curveKind(k), true);
      }
    }
  }
  for (const [piece, keys] of Object.entries(move.colors ?? {})) {
    for (const k of keys) key(`color:${piece}`, Number(k[0]) || 0, curveKind(k), true);
  }
  for (const k of move.order ?? []) key("order", k.at, "stepped", true);

  const gaps: MoveMeasure["gaps"] = [0, 0, 0, 0, 0, 0];
  const curves = { linear: 0, stepped: 0, bezier: 0 };
  const all: number[] = [];
  let keys = 0;
  for (const m of lines.values()) {
    const frames = [...m.keys()].sort((a, b) => a - b);
    keys += frames.length;
    for (let i = 0; i + 1 < frames.length; i++) {
      const g = (frames[i + 1] ?? 0) - (frames[i] ?? 0);
      const b = gapBucket(g);
      gaps[b] = (gaps[b] ?? 0) + 1;
      all.push(g);
      curves[m.get(frames[i] ?? 0) ?? "bezier"]++;
    }
  }
  const segs = curves.linear + curves.stepped + curves.bezier || 1;
  all.sort((a, b) => a - b);
  const length = move.length / fps;
  return {
    name: move.name,
    length,
    frames: move.length,
    jointsMoved: named.size,
    timelines: lines.size,
    keys,
    keysPerSecond: length > 0 ? keys / length : keys,
    gaps,
    curves: {
      linear: curves.linear / segs,
      stepped: curves.stepped / segs,
      bezier: curves.bezier / segs,
    },
    medianGap: all.length ? (all[all.length >> 1] ?? 0) : 0,
  };
}
