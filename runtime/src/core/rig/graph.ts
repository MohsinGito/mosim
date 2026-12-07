/**
 * Motion graphs (`mosim show move:<char>/<move> --graph`): how every chain of joints turns over
 * time, one small chart per chain, beside the same picture of another move (`--vs`). Agents read
 * charts better than frames: a hold is a flat line, a snap a steep drop, an overshoot a bump past
 * the target, lag down a chain lines shifted later. Chains come from the skeleton's shape (never
 * from joint names), numbered on a key picture of the character so the agent can say which is the
 * ear and pair it (`--pair 2=5`).
 */

import { applyClip } from "./apply";
import type { BuiltBody } from "./body";
import { drawBounds, type ResolveRegion } from "./draw";
import type { Pt } from "./geom";
import { bakeMove, type MoveFile } from "./move";
import { Rig, wrapDeg } from "./pose";
import { type Bitmap, blank, line, paste, rasterize } from "./raster";
import { posePicture } from "./sheet";
import type { Poser } from "./solve";

/** What a graph needs of a loaded character (`tool.ts` `Character`). */
export interface GraphCharacter {
  input: { id: string; moves: MoveFile[] };
  built: BuiltBody;
  poser: Poser;
  resolve: ResolveRegion;
  pages: Map<string, Bitmap>;
}

const DEG = 180 / Math.PI;

/** One move played frame by frame (dangles included, warmed up on loops). */
export interface Motion {
  name: string;
  fps: number;
  frames: number;
  /** Joint names and parents (-1 root), as in the rig. */
  joints: { name: string; parent: number }[];
  /** Per joint, per frame: turn from the setup pose relative to its parent, degrees. */
  turn: Float64Array[];
  /** Per joint, per frame: height change of its origin, rig pixels (y up). */
  lift: Float64Array[];
  /** Joint origins in the setup pose, rig space. */
  origins: Pt[];
}

function worldAngle(rig: Rig, j: number): number {
  const o = j * 6;
  return Math.atan2(rig.world[o + 2] ?? 0, rig.world[o] ?? 1) * DEG;
}

/** Plays a character's move and records every joint's turn and lift per frame. */
export function motionOf(c: GraphCharacter, name: string): Motion {
  const move = c.input.moves.find((m) => m.name === name);
  if (!move) throw new Error(`no move "${name}" in ${c.input.id}`);
  const baked = bakeMove(c.poser, move);
  const rig = new Rig(c.built.rig);
  rig.dangleWeight = baked.dangleWeight;
  const joints = c.built.rig.joints.map((j) => ({ name: j.name, parent: j.parent }));
  const n = joints.length;
  rig.pose();
  rig.update(0, "off");
  const rel = (j: number) => {
    const p = joints[j]?.parent ?? -1;
    return worldAngle(rig, j) - (p >= 0 ? worldAngle(rig, p) : 0);
  };
  const setupTurn = joints.map((_, j) => rel(j));
  const origins: Pt[] = joints.map((_, j) => rig.origin(j));
  const frames = baked.frames;
  const turn = joints.map(() => new Float64Array(frames + 1));
  const lift = joints.map(() => new Float64Array(frames + 1));
  const dt = 1 / baked.fps;
  // A loop plays once to warm the dangles up, then is recorded, so the seam shows as it plays.
  const warm = move.kind === "loop" ? frames : 0;
  const last = new Float64Array(n);
  for (let f = 0; f <= warm + frames; f++) {
    const at = f < warm ? f : f - warm;
    rig.pose();
    applyClip(rig, baked.clip, Math.min(at, frames) / baked.fps, { pieces: true });
    rig.update(f === 0 ? 0 : dt, f === 0 ? "off" : "step");
    if (f < warm) continue;
    for (let j = 0; j < n; j++) {
      const raw = wrapDeg(rel(j) - (setupTurn[j] ?? 0));
      const v = at === 0 ? raw : (last[j] ?? 0) + wrapDeg(raw - (last[j] ?? 0));
      last[j] = v;
      (turn[j] as Float64Array)[at] = v;
      (lift[j] as Float64Array)[at] = rig.origin(j)[1] - (origins[j]?.[1] ?? 0);
    }
  }
  return { name, fps: baked.fps, frames, joints, turn, lift, origins };
}

const range = (a: Float64Array) => {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const v of a) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return a.length ? hi - lo : 0;
};

/** A run of joints, each the only child of the one before (an ear, a tail, a leg). */
export interface Chain {
  /** Joint indices, base first. */
  joints: number[];
  /** What the chart plots: turns, or the base's lift when nothing in it turns. */
  channel: "turn" | "lift";
  /** Biggest range in the chain (degrees or pixels). */
  size: number;
}

/** The skeleton cut into chains (by shape only), keeping those that move in this motion. */
export function chainsOf(m: Motion): Chain[] {
  const kids = m.joints.map(() => [] as number[]);
  m.joints.forEach((j, i) => {
    if (j.parent >= 0) kids[j.parent]?.push(i);
  });
  const out: Chain[] = [];
  m.joints.forEach((j, i) => {
    if (j.parent >= 0 && kids[j.parent]?.length === 1) return; // not a chain's start
    const run = [i];
    let cur = i;
    while (kids[cur]?.length === 1) {
      cur = kids[cur]?.[0] ?? cur;
      run.push(cur);
    }
    const turns = Math.max(...run.map((k) => range(m.turn[k] as Float64Array)));
    const lifts = range(m.lift[i] as Float64Array);
    if (turns >= 0.5) out.push({ joints: run, channel: "turn", size: turns });
    else if (lifts >= 0.5) out.push({ joints: run, channel: "lift", size: lifts });
  });
  return out;
}

/**
 * Frames where the motion turns around (the extremes): the turning points of the joints that move
 * most, the busiest few, in order. For moves with few or no poses (keyed or imported ones).
 */
export function extremeFrames(m: Motion, most = 8): number[] {
  const votes = new Float64Array(m.frames + 1);
  const ranked = m.turn
    .map((t, j) => ({ j, size: range(t) }))
    .filter((x) => x.size >= 0.5)
    .sort((a, b) => b.size - a.size)
    .slice(0, 12);
  for (const { j, size } of ranked) {
    const t = m.turn[j] as Float64Array;
    for (let f = 1; f < m.frames; f++) {
      const a = (t[f] ?? 0) - (t[f - 1] ?? 0);
      const b = (t[f + 1] ?? 0) - (t[f] ?? 0);
      if (a * b < 0 || (a !== 0 && b === 0)) votes[f] = (votes[f] ?? 0) + size;
    }
  }
  const picked: number[] = [];
  const order = [...votes.keys()].filter((f) => (votes[f] ?? 0) > 0);
  order.sort((a, b) => (votes[b] ?? 0) - (votes[a] ?? 0));
  for (const f of order) {
    if (picked.length >= most - 1) break;
    if (picked.every((p) => Math.abs(p - f) > 2)) picked.push(f);
  }
  return [0, ...picked].sort((a, b) => a - b);
}

// ── drawing ───────────────────────────────────────────────────────────────

type Rgba = [number, number, number, number];
const PALETTE: Rgba[] = [
  [0.98, 0.42, 0.38, 1],
  [0.36, 0.7, 1, 1],
  [0.98, 0.78, 0.3, 1],
  [0.45, 0.88, 0.5, 1],
  [0.85, 0.5, 1, 1],
  [0.3, 0.9, 0.88, 1],
  [1, 0.55, 0.8, 1],
  [0.75, 0.85, 0.4, 1],
];
const colorOf = (n: number): Rgba => PALETTE[(n - 1) % PALETTE.length] as Rgba;
/** Deeper joints of a chain go lighter, so lag reads as lines shifting. */
const shade = (c: Rgba, k: number): Rgba => [
  c[0] + (1 - c[0]) * k,
  c[1] + (1 - c[1]) * k,
  c[2] + (1 - c[2]) * k,
  1,
];

const DIGITS = [
  "111101101101111",
  "010110010010111",
  "111001111100111",
  "111001111001111",
  "101101111001001",
  "111100111001111",
  "111100111101111",
  "111001001001001",
  "111101111101111",
  "111101111001111",
];

/** A number in a 3×5 pixel font, `px` pixels per dot. */
function digits(target: Bitmap, text: string, x: number, y: number, color: Rgba, px = 3): void {
  [...text].forEach((ch, i) => {
    const bits = DIGITS[Number(ch)];
    if (!bits) return;
    for (let k = 0; k < 15; k++) {
      if (bits[k] !== "1") continue;
      const dx = x + i * 4 * px + (k % 3) * px;
      const dy = y + Math.floor(k / 3) * px;
      for (let r = 0; r < px; r++) line(target, dx, dy + r + 0.5, dx + px, dy + r + 0.5, color, 1);
    }
  });
}

const BG: Rgba = [0.11, 0.12, 0.14, 1];
const PANEL: Rgba = [0.15, 0.16, 0.19, 1];
const GRID: Rgba = [1, 1, 1, 0.1];
const CHART_W = 300;
const CHART_H = 110;
const GAP = 8;

/** The character in its setup pose, dimmed, each moving chain drawn in its colour and numbered. */
function keyPicture(c: GraphCharacter, m: Motion, chains: Chain[], side: number): Bitmap {
  const pic = posePicture(c.poser, c.poser.stance(), c.resolve);
  const b = drawBounds(pic.list) ?? { x: -50, y: 0, width: 100, height: 100 };
  const zoom = (side * 0.86) / Math.max(b.width, b.height, 1);
  const w = Math.ceil(b.width * zoom + side * 0.14);
  const h = Math.ceil(b.height * zoom + side * 0.14);
  const view = { x: b.x + b.width / 2, y: b.y + b.height / 2, zoom };
  const out = blank(w, h, PANEL);
  rasterize(out, pic.list, view, { pages: c.pages, alpha: 0.45 });
  const at = (p: Pt): Pt => [(p[0] - view.x) * zoom + w / 2, h / 2 - (p[1] - view.y) * zoom];
  chains.forEach((ch, i) => {
    const color = colorOf(i + 1);
    const pts = ch.joints.map((j) => at(m.origins[j] ?? [0, 0]));
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k - 1] as Pt;
      const q = pts[k] as Pt;
      line(out, p[0], p[1], q[0], q[1], color, 3);
    }
    for (const p of pts) line(out, p[0] - 2, p[1], p[0] + 2, p[1], color, 5);
    const mid = pts[Math.floor((pts.length - 1) / 2)] as Pt;
    digits(out, String(i + 1), Math.round(mid[0] + 5), Math.round(mid[1] - 18), color);
  });
  return out;
}

/** The biggest value a chain's chart plots, either way from 0. */
function reach(m: Motion, ch: Chain): number {
  const series =
    ch.channel === "turn" ? ch.joints.map((j) => m.turn[j]) : [m.lift[ch.joints[0] ?? 0]];
  let most = 0;
  for (const s of series) for (const v of s ?? []) most = Math.max(most, Math.abs(v));
  return most || 1;
}

/** One chain's chart over `seconds`, values scaled to ±`scale`. */
function chart(m: Motion, ch: Chain, n: number, seconds: number, scale: number): Bitmap {
  const out = blank(CHART_W, CHART_H, PANEL);
  const pad = 6;
  const plotW = CHART_W - pad * 2;
  const mid = CHART_H / 2 + 6;
  const half = CHART_H / 2 - 14;
  line(out, pad, mid, CHART_W - pad, mid, GRID, 1);
  for (let s = 0; s <= seconds + 1e-6; s += 0.5) {
    const x = pad + (s / seconds) * plotW;
    line(out, x, mid - half, x, mid + half, s % 1 === 0 ? GRID : [1, 1, 1, 0.05], 1);
  }
  const end = pad + (m.frames / m.fps / seconds) * plotW;
  line(out, end, mid - half, end, mid + half, [1, 1, 1, 0.35], 1);
  const color = colorOf(n);
  const series =
    ch.channel === "turn" ? ch.joints.map((j) => m.turn[j]) : [m.lift[ch.joints[0] ?? 0]];
  series.forEach((s, k) => {
    if (!s) return;
    const c = shade(color, series.length > 1 ? (k / (series.length - 1)) * 0.65 : 0);
    for (let f = 1; f <= m.frames; f++) {
      const x0 = pad + ((f - 1) / m.fps / seconds) * plotW;
      const x1 = pad + (f / m.fps / seconds) * plotW;
      const y0 = mid - ((s[f - 1] ?? 0) / scale) * half;
      const y1 = mid - ((s[f] ?? 0) / scale) * half;
      line(out, x0, y0, x1, y1, c, 2);
    }
  });
  digits(out, String(n), 6, 5, color, 2);
  // How far the chart reaches either way from 0 (degrees, or pixels for a lift), top right.
  const size = String(Math.round(scale));
  digits(out, size, CHART_W - 6 - size.length * 8, 5, [1, 1, 1, 0.55], 2);
  return out;
}

/** Charts in a grid of `columns`. */
function grid(charts: Bitmap[], columns: number): Bitmap {
  const rows = Math.max(1, Math.ceil(charts.length / columns));
  const out = blank(columns * (CHART_W + GAP) - GAP, rows * (CHART_H + GAP) - GAP, BG);
  charts.forEach((c, i) => {
    paste(out, c, (i % columns) * (CHART_W + GAP), Math.floor(i / columns) * (CHART_H + GAP));
  });
  return out;
}

/** Pictures stacked top to bottom (or side by side). */
function stack(parts: Bitmap[], across = false): Bitmap {
  const w = across
    ? parts.reduce((s, p) => s + p.width, 0) + GAP * (parts.length - 1)
    : Math.max(...parts.map((p) => p.width));
  const h = across
    ? Math.max(...parts.map((p) => p.height))
    : parts.reduce((s, p) => s + p.height, 0) + GAP * (parts.length - 1);
  const out = blank(w, h, BG);
  let at = 0;
  for (const p of parts) {
    paste(out, p, across ? at : 0, across ? 0 : at);
    at += (across ? p.width : p.height) + GAP;
  }
  return out;
}

function pad(img: Bitmap, by: number): Bitmap {
  const out = blank(img.width + by * 2, img.height + by * 2, BG);
  paste(out, img, by, by);
  return out;
}

export interface GraphSide {
  character: GraphCharacter;
  move: string;
}

export interface GraphResult {
  image: Bitmap;
  /** One line per chart: number, joints, what it plots and how big. */
  lines: string[];
}

/** Finds a chain by its number or by a joint in it. */
function pick(chains: Chain[], m: Motion, key: string): number {
  const n = Number(key);
  if (Number.isInteger(n) && n >= 1 && n <= chains.length) return n - 1;
  const j = m.joints.findIndex((x) => x.name === key);
  const i = chains.findIndex((c) => c.joints.includes(j));
  if (i < 0) throw new Error(`--pair: no moving chain ${JSON.stringify(key)} in ${m.name}`);
  return i;
}

function describe(side: string, m: Motion, chains: Chain[]): string[] {
  return chains.map((c, i) => {
    const names = c.joints.map((j) => m.joints[j]?.name).join(" > ");
    const what =
      c.channel === "turn" ? `turns ${c.size.toFixed(1)}°` : `lifts ${c.size.toFixed(1)} px`;
    return `${side} ${i + 1}: ${names} · ${what}`;
  });
}

/**
 * Ours (and theirs with `vs`): a key picture with the moving chains numbered, then one chart per
 * chain on one time scale. `pairs` ("2=5": our chain 2 beside their chain 5, numbers or joint
 * names) puts those charts side by side first, on one value scale.
 */
export function renderGraph(
  ours: GraphSide,
  vs?: GraphSide,
  pairs: [string, string][] = [],
): GraphResult {
  const a = motionOf(ours.character, ours.move);
  const ac = chainsOf(a);
  const b = vs ? motionOf(vs.character, vs.move) : null;
  const bc = b ? chainsOf(b) : [];
  const seconds = Math.max(a.frames / a.fps, b ? b.frames / b.fps : 0, 0.1);
  const lines: string[] = [
    `time: ${seconds.toFixed(2)} s across each chart, a line every 0.5 s; top left the chain, top right how far the chart reaches either way (degrees, px for a lift); deeper joints lighter`,
  ];
  const parts: Bitmap[] = [];
  if (b && pairs.length) {
    const rows: Bitmap[] = [];
    for (const [x, y] of pairs) {
      const i = pick(ac, a, x);
      const k = pick(bc, b, y);
      const ci = ac[i] as Chain;
      const ck = bc[k] as Chain;
      const scale = Math.max(reach(a, ci), reach(b, ck));
      rows.push(
        stack([chart(a, ci, i + 1, seconds, scale), chart(b, ck, k + 1, seconds, scale)], true),
      );
      lines.push(`pair: ours ${i + 1} beside theirs ${k + 1}, same scale (±${scale.toFixed(1)})`);
    }
    parts.push(stack(rows));
  }
  const section = (side: GraphSide, m: Motion, chains: Chain[], label: string) => {
    const key = keyPicture(side.character, m, chains, 300);
    const charts = chains.map((c, i) => chart(m, c, i + 1, seconds, reach(m, c)));
    parts.push(stack(charts.length ? [key, grid(charts, 3)] : [key], true));
    lines.push(`${label}: ${side.character.input.id}/${side.move}, ${chains.length} moving chains`);
    lines.push(...describe(label, m, chains));
  };
  section(ours, a, ac, "ours");
  if (vs && b) section(vs, b, bc, "theirs");
  return { image: pad(stack(parts), GAP), lines };
}
