import type { Animation, Curve, CurveKind, CurveTimeline, Timeline } from '../../../engine/doc/data';
import type { KeyRef } from './app';

const EPS = 1e-4;

export function timesOf(tl: Timeline): number[] {
  return tl.kind === 'event' ? tl.events.map((e) => e.time) : tl.times;
}

interface Frame { time: number; data: any; rel: number[] | 'linear' | 'stepped' }

export const isCurve = (tl: Timeline): tl is CurveTimeline => 'stride' in tl;

/** Curve control points relative to the segment (0..1), so keys can move without bending the curve. */
function toRel(tl: CurveTimeline | (Timeline & { kind: 'deform' }), i: number): Frame['rel'] {
  const c: Curve = tl.curves[i];
  if (c === 'linear' || c === 'stepped') return c;
  if (i + 1 >= tl.times.length) return 'linear';
  const t0 = tl.times[i], t1 = tl.times[i + 1], span = t1 - t0 || 1;
  if (tl.kind === 'deform') return [(c[0] - t0) / span, c[1], (c[2] - t0) / span, c[3]];
  const out: number[] = [];
  for (let v = 0; v < tl.stride; v++) {
    const a = tl.values[i * tl.stride + v], b = tl.values[(i + 1) * tl.stride + v], dv = b - a;
    const o = v * 4;
    const y = (cy: number, fallback: number) => (Math.abs(dv) > 1e-9 ? (cy - a) / dv : fallback);
    const x1 = (c[o] - t0) / span, x2 = (c[o + 2] - t0) / span;
    out.push(x1, y(c[o + 1], x1), x2, y(c[o + 3], x2));
  }
  return out;
}

function toFrames(tl: Timeline): Frame[] {
  switch (tl.kind) {
    case 'event': return tl.events.map((e) => ({ time: e.time, data: e, rel: 'linear' }));
    case 'attachment': return tl.times.map((t, i) => ({ time: t, data: tl.names[i], rel: 'linear' }));
    case 'drawOrder': return tl.orders.map((o, i) => ({ time: tl.times[i], data: o, rel: 'linear' }));
    case 'physicsReset': return tl.times.map((t) => ({ time: t, data: null, rel: 'linear' }));
    case 'raw': return tl.frames.map((f, i) => ({ time: tl.times[i], data: f, rel: 'linear' }));
    case 'deform': return tl.times.map((t, i) => ({ time: t, data: tl.frames[i], rel: toRel(tl, i) }));
    default:
      return tl.times.map((t, i) => ({
        time: t,
        data: { values: tl.values.slice(i * tl.stride, (i + 1) * tl.stride), flag: tl.flags?.[i] },
        rel: toRel(tl, i),
      }));
  }
}

function setFrames(tl: Timeline, frames: Frame[]) {
  frames.sort((a, b) => a.time - b.time);
  switch (tl.kind) {
    case 'event': tl.events = frames.map((f) => { f.data.time = f.time; return f.data; }); return;
    case 'attachment': tl.times = frames.map((f) => f.time); tl.names = frames.map((f) => f.data); return;
    case 'drawOrder': tl.times = frames.map((f) => f.time); tl.orders = frames.map((f) => f.data); return;
    case 'physicsReset': tl.times = frames.map((f) => f.time); return;
    case 'raw':
      tl.times = frames.map((f) => f.time);
      tl.frames = frames.map((f) => ({ ...f.data, time: f.time }));
      return;
    case 'deform':
      tl.times = frames.map((f) => f.time);
      tl.frames = frames.map((f) => f.data);
      tl.curves = frames.map((f, i) => {
        if (f.rel === 'linear' || f.rel === 'stepped' || i + 1 >= frames.length) return f.rel === 'stepped' ? 'stepped' : 'linear';
        const t0 = f.time, span = frames[i + 1].time - t0;
        return [t0 + f.rel[0] * span, f.rel[1], t0 + f.rel[2] * span, f.rel[3]];
      });
      return;
    default: {
      tl.times = frames.map((f) => f.time);
      tl.values = frames.flatMap((f) => f.data.values);
      if (tl.flags) tl.flags = frames.map((f) => f.data.flag ?? { bendPositive: true, compress: false, stretch: false });
      tl.curves = frames.map((f, i) => {
        if (f.rel === 'stepped') return 'stepped';
        if (f.rel === 'linear' || i + 1 >= frames.length) return 'linear';
        const t0 = f.time, span = frames[i + 1].time - t0, out: number[] = [];
        for (let v = 0; v < tl.stride; v++) {
          const a = f.data.values[v], b = frames[i + 1].data.values[v], o = v * 4, rel = f.rel as number[];
          out.push(t0 + rel[o] * span, a + rel[o + 1] * (b - a), t0 + rel[o + 2] * span, a + rel[o + 3] * (b - a));
        }
        return out;
      });
    }
  }
}

/** Edits a timeline's frames as plain objects, keeping curve shapes. */
export function editFrames(tl: Timeline, fn: (frames: Frame[]) => void) {
  const frames = toFrames(tl);
  fn(frames);
  setFrames(tl, frames);
}

export function removeEmpty(anim: Animation) {
  anim.timelines = anim.timelines.filter((t) => timesOf(t).length > 0);
}

/** Inserts or replaces a curve key. Returns the timeline. */
export function setCurveKey(anim: Animation, kind: CurveKind, target: number, values: number[], time: number): CurveTimeline {
  let tl = anim.timelines.find((t): t is CurveTimeline => isCurve(t) && t.kind === kind && t.target === target);
  if (!tl) {
    tl = { kind, target, times: [], values: [], stride: values.length, curves: [] };
    if (kind === 'ik') tl.flags = [];
    anim.timelines.push(tl);
  }
  editFrames(tl, (frames) => {
    const f = frames.find((x) => Math.abs(x.time - time) < EPS);
    if (f) f.data.values = values;
    else frames.push({ time, data: { values, flag: kind === 'ik' ? { bendPositive: true, compress: false, stretch: false } : undefined }, rel: 'linear' });
  });
  return tl;
}

export function setAttachmentKey(anim: Animation, slot: number, name: string | null, time: number) {
  let tl = anim.timelines.find((t) => t.kind === 'attachment' && t.slot === slot) as Extract<Timeline, { kind: 'attachment' }> | undefined;
  if (!tl) { tl = { kind: 'attachment', slot, times: [], names: [] }; anim.timelines.push(tl); }
  editFrames(tl, (frames) => {
    const f = frames.find((x) => Math.abs(x.time - time) < EPS);
    if (f) f.data = name;
    else frames.push({ time, data: name, rel: 'linear' });
  });
}

export function deleteKeys(anim: Animation, refs: KeyRef[]) {
  const byTl = new Map<Timeline, Set<number>>();
  for (const r of refs) (byTl.get(r.tl) ?? byTl.set(r.tl, new Set()).get(r.tl)!).add(r.i);
  for (const [tl, idx] of byTl) editFrames(tl, (frames) => {
    const keep = frames.filter((_, i) => !idx.has(i));
    frames.length = 0;
    frames.push(...keep);
  });
  removeEmpty(anim);
}

/** Moves keys by dt (already snapped); refs are updated to the new indices. */
export function moveKeys(refs: KeyRef[], dt: number): KeyRef[] {
  const byTl = new Map<Timeline, Set<number>>();
  for (const r of refs) (byTl.get(r.tl) ?? byTl.set(r.tl, new Set()).get(r.tl)!).add(r.i);
  const out: KeyRef[] = [];
  for (const [tl, idx] of byTl) {
    const frames = toFrames(tl);
    const moved = new Set<Frame>();
    frames.forEach((f, i) => { if (idx.has(i)) { f.time = Math.max(0, f.time + dt); moved.add(f); } });
    // Moved keys replace unmoved keys they land on.
    const kept = frames.filter((f) => moved.has(f) || ![...moved].some((m) => Math.abs(m.time - f.time) < EPS));
    setFrames(tl, kept);
    const sorted = toFrames(tl);
    sorted.forEach((f, i) => { if ([...moved].some((m) => Math.abs(m.time - f.time) < EPS)) out.push({ tl, i }); });
  }
  return out;
}

export interface Clip { tl: Timeline; frames: Frame[] }

export function copyKeys(refs: KeyRef[]): { base: number; clips: Clip[] } | null {
  if (!refs.length) return null;
  const base = Math.min(...refs.map((r) => timesOf(r.tl)[r.i]));
  const byTl = new Map<Timeline, Frame[]>();
  for (const r of refs) {
    const f = toFrames(r.tl)[r.i];
    (byTl.get(r.tl) ?? byTl.set(r.tl, []).get(r.tl)!).push({ ...f, time: f.time - base });
  }
  return { base, clips: [...byTl].map(([tl, frames]) => ({ tl, frames })) };
}

export function pasteKeys(anim: Animation, clip: { clips: Clip[] }, at: number, snap: (t: number) => number) {
  for (const c of clip.clips) {
    if (!anim.timelines.includes(c.tl)) anim.timelines.push(c.tl);
    editFrames(c.tl, (frames) => {
      for (const f of c.frames) {
        const time = snap(at + f.time);
        const i = frames.findIndex((x) => Math.abs(x.time - time) < EPS);
        const copy = { ...f, time, data: c.tl.kind === 'event' ? { ...f.data } : f.data && typeof f.data === 'object' && 'values' in f.data ? { ...f.data, values: [...f.data.values] } : f.data };
        if (i >= 0) frames[i] = copy;
        else frames.push(copy);
      }
    });
  }
}

export function keyIndexAt(tl: Timeline, time: number) {
  return timesOf(tl).findIndex((t) => Math.abs(t - time) < EPS);
}
