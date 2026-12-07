/**
 * Motion from video (doc 20, C5): 2D keypoints tracked in a generated take become a blocked,
 * pose-to-pose move for the goal solver. Key poses are picked where the body slows (extremes) and
 * around the fastest moment (the strike), so the result reads like an animator's blocking, not a
 * mocap curve. Timing then snaps to the reference numbers; Claude polishes from the contact sheet.
 *
 * Keypoints are COCO-17 names (`left_wrist`…) in video pixels, y down, plus an optional
 * `weapon_tip`. Video is a source only: no pixels from it reach the game.
 */

import type { Pt } from "./geom";
import type { MoveFile, MoveKind, PoseFile, PoseRole, Spacing } from "./move";
import type { Goal, Poser } from "./solve";

export interface KeypointFrame {
  /** Seconds; frames are evenly spaced at `fps` when absent. */
  t?: number;
  /** name → [x, y, score]. */
  points: Record<string, [number, number, number]>;
}

export interface KeypointTrack {
  fps: number;
  width?: number;
  height?: number;
  frames: KeypointFrame[];
  source?: string;
}

export interface TrackOptions {
  name: string;
  kind?: MoveKind;
  /** Flip x (the subject faces the other way from the rig). */
  mirror?: boolean;
  /** Swap left and right (the video's right arm drives `hand.l`). */
  swap?: boolean;
  /** Move frame rate (default 30). */
  fps?: number;
  /** Most key poses to keep (default: one per ~4 frames, at most 12). */
  maxPoses?: number;
  /** Snap anticipation → contact to 2–5 frames and hold the contact ≥ 2 (combat timing). */
  snap?: boolean;
  /** Keypoints under this score are ignored (default 0.3). */
  minScore?: number;
}

export interface TrackResult {
  move: MoveFile;
  /** Frames (move fps) the key poses came from, and why. */
  keys: { frame: number; role: PoseRole; why: string }[];
  notes: string[];
}

type Side = "left" | "right";
const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round1 = (v: number) => Math.round(v * 10) / 10;

/** One keypoint per frame, gaps (low score) filled from neighbours, then a 3-frame median. */
function series(track: KeypointTrack, name: string, minScore: number): (Pt | null)[] {
  const raw: (Pt | null)[] = track.frames.map((f) => {
    const p = f.points[name];
    return p && p[2] >= minScore ? [p[0], p[1]] : null;
  });
  if (raw.every((p) => p === null)) return raw;
  const filled = [...raw];
  for (let i = 0; i < filled.length; i++) {
    if (filled[i]) continue;
    let a = i - 1;
    while (a >= 0 && !raw[a]) a--;
    let b = i + 1;
    while (b < raw.length && !raw[b]) b++;
    const pa = a >= 0 ? raw[a] : null;
    const pb = b < raw.length ? raw[b] : null;
    if (pa && pb) {
      const u = (i - a) / (b - a);
      filled[i] = [pa[0] + (pb[0] - pa[0]) * u, pa[1] + (pb[1] - pa[1]) * u];
    } else filled[i] = pa ?? pb ?? null;
  }
  return filled.map((p, i) => {
    const w = [filled[i - 1], p, filled[i + 1]].filter((q): q is Pt => Boolean(q));
    if (w.length < 3 || !p) return p;
    const xs = w.map((q) => q[0]).sort((m, n) => m - n);
    const ys = w.map((q) => q[1]).sort((m, n) => m - n);
    return [xs[1] ?? p[0], ys[1] ?? p[1]];
  });
}

function median(values: number[]): number {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? (v[Math.floor(v.length / 2)] ?? 0) : 0;
}

/** Resamples a per-video-frame series to move frames. */
function resample<T>(list: T[], times: number[], fps: number, frames: number): T[] {
  const out: T[] = [];
  let j = 0;
  for (let f = 0; f <= frames; f++) {
    const t = f / fps;
    while (j + 1 < times.length && (times[j + 1] ?? 0) <= t + 1e-9) j++;
    const a = times[j] ?? 0;
    const b = times[j + 1];
    const pick = b !== undefined && t - a > b - t ? j + 1 : j;
    out.push(list[pick] as T);
  }
  return out;
}

export function moveFromKeypoints(
  poser: Poser,
  track: KeypointTrack,
  options: TrackOptions,
): TrackResult {
  const notes: string[] = [];
  const minScore = options.minScore ?? 0.3;
  const fps = options.fps ?? 30;
  const side = (s: Side): Side => (options.swap ? (s === "left" ? "right" : "left") : s);
  const get = (n: string) => series(track, n, minScore);
  const kp = {
    hipL: get("left_hip"),
    hipR: get("right_hip"),
    shL: get("left_shoulder"),
    shR: get("right_shoulder"),
    nose: get("nose"),
    wrist: { left: get(`${side("left")}_wrist`), right: get(`${side("right")}_wrist`) },
    ankle: { left: get(`${side("left")}_ankle`), right: get(`${side("right")}_ankle`) },
    knee: { left: get(`${side("left")}_knee`), right: get(`${side("right")}_knee`) },
    tip: get("weapon_tip"),
  };
  const n = track.frames.length;
  if (n < 2) throw new Error("the track has fewer than 2 frames");
  const hipMid = kp.hipL.map((a, i) => {
    const b = kp.hipR[i];
    return a && b ? mid(a, b) : (a ?? b ?? null);
  });
  const shMid = kp.shL.map((a, i) => {
    const b = kp.shR[i];
    return a && b ? mid(a, b) : (a ?? b ?? null);
  });
  if (hipMid.every((p) => !p))
    throw new Error("no hips in the track (is the whole body in frame?)");

  // Scale: the rig's leg (hip → foot in stance) over the video's (hip → ankle), median.
  const stance = poser.stance();
  poser.apply(stance);
  const rig = poser.rig;
  const j = (name: string) => poser.built.joint(name);
  const hipJ = j("hip");
  const rootJ = 0;
  const rigHip = rig.origin(hipJ);
  const rigFoot = stance.at.get("foot.r") ?? stance.at.get("foot.l") ?? [rigHip[0], 0];
  const rigLeg = dist(rigHip, rigFoot);
  const videoLeg = median(
    hipMid.flatMap((h, i) =>
      (["left", "right"] as Side[]).flatMap((s) => {
        const a = kp.ankle[s][i];
        return h && a ? [dist(h, a)] : [];
      }),
    ),
  );
  const rigTorso = dist(rigHip, rig.origin(j("neck") >= 0 ? j("neck") : j("chest")));
  const videoTorso = median(
    shMid.map((s, i) => (s && hipMid[i] ? dist(s, hipMid[i]) : Number.NaN)),
  );
  const scale = videoLeg > 1 ? rigLeg / videoLeg : videoTorso > 1 ? rigTorso / videoTorso : 1;
  if (videoLeg <= 1) notes.push("no ankles: scaled by the torso instead");

  // Video → rig world: the first frame's hip lands on the rig's hip; y flips; mirror flips x.
  const hip0 = hipMid.find((p) => p) ?? [0, 0];
  const flip = options.mirror ? -1 : 1;
  const toRig = (p: Pt): Pt => [
    rigHip[0] + (p[0] - hip0[0]) * scale * flip,
    rigHip[1] - (p[1] - hip0[1]) * scale,
  ];
  const ground = Math.min(rigFoot[1], rigHip[1] - rigLeg);
  // Angles (degrees, counter-clockwise, rig space) of the trunk and the head.
  const trunk = (i: number) => {
    const h = hipMid[i];
    const s = shMid[i];
    if (!h || !s) return null;
    const a = toRig(h);
    const b = toRig(s);
    return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  };
  const headAngle = (i: number) => {
    const s = shMid[i];
    const no = kp.nose[i];
    if (!s || !no) return null;
    const a = toRig(s);
    const b = toRig(no);
    return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  };
  const trunk0 = trunk(0) ?? 90;
  const head0 = headAngle(0) ?? 90;

  // Per video frame: rig-space goals.
  const times = track.frames.map((f, i) => f.t ?? i / track.fps);
  const length = Math.max(2, Math.round((times[n - 1] ?? 0) * fps));
  const frameGoals = track.frames.map((_, i) => {
    const g: Record<string, Goal> = {};
    const h = hipMid[i];
    if (h) {
      const p = toRig(h);
      g.hip = { x: round1(p[0] - rigHip[0]), y: round1(p[1] - rigHip[1]) };
    }
    const tr = trunk(i);
    if (tr !== null) g.chest = { turn: round1(Math.max(-60, Math.min(60, tr - trunk0))) };
    const hd = headAngle(i);
    if (hd !== null && tr !== null) {
      g.head = { turn: round1(Math.max(-30, Math.min(30, (hd - head0 - (tr - trunk0)) * 0.6))) };
    }
    for (const s of ["left", "right"] as Side[]) {
      const rs = s === "right" ? "r" : "l";
      const w = kp.wrist[s][i];
      if (w && j(`hand.${rs}`) >= 0) g[`hand.${rs}`] = { to: space(toRig(w)), in: "root" };
      const a = kp.ankle[s][i];
      if (a && j(`foot.${rs}`) >= 0) {
        const p = toRig(a);
        g[`foot.${rs}`] = { to: space([p[0], Math.max(ground, p[1])]), in: "root" };
      }
    }
    const tip = kp.tip[i];
    if (tip && poser.handle("weapon.r.tip"))
      g["weapon.r.tip"] = { to: space(toRig(tip)), in: "root" };
    return g;
  });
  function space(p: Pt): Pt {
    return poser.toSpace(p, rootJ);
  }
  const goals = resample(frameGoals, times, fps, length);

  // Speed per move frame: hands, feet and hip, rig px per frame.
  const handlePos = (g: Record<string, Goal>, k: string): Pt | null => {
    const v = g[k];
    if (!v) return null;
    if (v.to) return v.to;
    if (v.x !== undefined || v.y !== undefined) return [v.x ?? 0, v.y ?? 0];
    return null;
  };
  const tracked = ["hand.r", "hand.l", "foot.r", "foot.l", "hip", "weapon.r.tip"];
  const speed = goals.map((g, f) => {
    const prev = goals[Math.max(0, f - 1)] ?? g;
    const next = goals[Math.min(length, f + 1)] ?? g;
    let s = 0;
    for (const k of tracked) {
      const a = handlePos(prev, k);
      const b = handlePos(next, k);
      if (a && b) s += dist(a, b) / 2;
    }
    return s;
  });

  // Planted feet: slow and near the ground → pinned.
  const footSpeed = (k: string, f: number) => {
    const a = handlePos(goals[Math.max(0, f - 1)] ?? {}, k);
    const b = handlePos(goals[Math.min(length, f + 1)] ?? {}, k);
    return a && b ? dist(a, b) / 2 : 0;
  };

  // Key frames: ends, speed minima (extremes), and the frames around the peak.
  const peak = speed.reduce((best, v, f) => (v > (speed[best] ?? 0) ? f : best), 0);
  const want = options.maxPoses ?? Math.max(3, Math.min(12, Math.round(length / 4)));
  const minima: number[] = [];
  for (let f = 1; f < length; f++) {
    const v = speed[f] ?? 0;
    if (v <= (speed[f - 1] ?? 0) && v <= (speed[f + 1] ?? 0)) minima.push(f);
  }
  const chosen = new Set<number>([0, length]);
  const before = minima.filter((f) => f < peak).pop();
  const after = minima.find((f) => f > peak);
  if (before !== undefined) chosen.add(before);
  if (after !== undefined) chosen.add(after);
  // Then the slowest minima, spaced ≥ 3 frames, until there are enough.
  for (const f of [...minima].sort((a, b) => (speed[a] ?? 0) - (speed[b] ?? 0))) {
    if (chosen.size >= want) break;
    if ([...chosen].some((c) => Math.abs(c - f) < 3)) continue;
    chosen.add(f);
  }
  let frames = [...chosen].sort((a, b) => a - b);

  const roleOf = (f: number): { role: PoseRole; spacing: Spacing; why: string } => {
    if (f === 0) return { role: "ready", spacing: "smooth", why: "first frame" };
    if (f === length && options.kind !== "loop")
      return { role: "settle", spacing: "smooth", why: "last frame" };
    if (f === before)
      return { role: "anticipation", spacing: "smooth", why: "slowest before the fastest moment" };
    if (f === after)
      return {
        role: "contact",
        spacing: "snap",
        why: `stops after the fastest moment (frame ${peak})`,
      };
    return {
      role: f < peak ? "breakdown" : "settle",
      spacing: "smooth",
      why: "the body slows here",
    };
  };

  // Combat timing: anticipation → contact 2–5 frames; the contact holds ≥ 2 frames.
  const at = new Map<number, number>(frames.map((f) => [f, f]));
  if (options.snap && before !== undefined && after !== undefined) {
    const gap = after - before;
    const target = Math.max(2, Math.min(5, gap));
    const shift = gap - target;
    if (shift !== 0) {
      for (const f of frames) if (f >= after) at.set(f, (at.get(f) ?? f) - shift);
      notes.push(`strike snapped from ${gap} to ${target} frames`);
    }
    const next = frames.find((f) => f > after);
    if (next !== undefined && (at.get(next) ?? 0) - (at.get(after) ?? 0) < 2) {
      at.set(next, (at.get(after) ?? 0) + 2);
    }
  }
  if (options.kind === "loop") frames = frames.filter((f) => f !== length);

  const poses: PoseFile[] = frames.map((f) => {
    const { role, spacing } = roleOf(f);
    const g = goals[f] ?? {};
    const pose: PoseFile = { at: at.get(f) ?? f, role, ...(f > 0 ? { spacing } : {}) };
    for (const [k, v] of Object.entries(g)) {
      if ((k === "foot.r" || k === "foot.l") && v.to) {
        pose[k] = footSpeed(k, f) < 0.6 ? { ...v, pin: true } : { ...v, pin: false };
      } else pose[k] = v;
    }
    return pose;
  });
  const end = Math.max(...poses.map((p) => p.at), 1);
  const move: MoveFile = {
    name: options.name,
    kind: options.kind ?? "action",
    fps,
    length: options.kind === "loop" ? length : end,
    poses,
    notes: `Blocked from video${track.source ? ` (${track.source})` : ""}: ${poses.length} key poses. Polish arcs, overshoot, looks and beats.`,
  };
  return {
    move,
    keys: frames.map((f) => ({ frame: at.get(f) ?? f, role: roleOf(f).role, why: roleOf(f).why })),
    notes,
  };
}
