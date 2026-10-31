import { parseColor } from '../../engine/doc/color';
import { curveValue } from '../../engine/doc/curves';
import type { Animation, Curve, CurveKind, CurveTimeline, SkeletonData, Timeline } from '../../engine/doc/data';
import type { Skeleton } from '../../engine/core/Skeleton';
import { runtimeData, setupSkeleton } from '../lib/runtime';
import { constraintLayer } from './constraint-layers';
import { curvesFor, type Key, smoothCurves } from './ease';
import { type Additive, driftFn, settleFn, shakeFn, squashFns, waveFn } from './layers';
import { reduceKeys } from './reduce-keys';
import { boneRef, chainRef, mirrorName, rolesOf } from './resolve';
import { type Channel, CHANNELS, checkSpec, type Ease, type MotionSpec, type Pose, type Swaps, swapsOf } from './spec';

const KIND: Record<Channel, CurveKind> = { rotate: 'rotate', x: 'translatex', y: 'translatey', sx: 'scalex', sy: 'scaley', shx: 'shearx', shy: 'sheary' };
const isScale = (c: Channel) => c === 'sx' || c === 'sy';
const TOL: Record<Channel, number> = { rotate: 0.05, x: 0.05, y: 0.05, sx: 0.0005, sy: 0.0005, shx: 0.05, shy: 0.05 };

interface Track { keys: Key[]; adds: Additive[]; shift: number; gain: number }

/** Turns a motion spec into an animation on `data` (replacing one of the same name). `library` is the character's poses.json. */
export function compileMotion(data: SkeletonData, spec: MotionSpec, library: Record<string, Pose> = {}): Animation {
  return reduceKeys(buildMotion(data, spec, library));
}

/** `compileMotion` before redundant keys are dropped. */
export function buildMotion(data: SkeletonData, spec: MotionSpec, library: Record<string, Pose> = {}): Animation {
  const errors = checkSpec(spec, library);
  if (errors.length) throw new Error(`${spec.name}: ${errors.join('; ')}`);
  const fps = spec.fps ?? data.fps ?? 30;
  const frames = spec.frames, loop = spec.loop ?? false, duration = frames / fps;
  const roles = rolesOf(data);
  const tracks = new Map<string, Track>();
  const track = (bone: number, ch: Channel) => {
    const id = `${bone}:${ch}`;
    let t = tracks.get(id);
    if (!t) tracks.set(id, (t = { keys: [], adds: [], shift: 0, gain: 1 }));
    return t;
  };

  // wx/wy: screen moves. Bones translate in their parent's axes, so undo the parent's setup world matrix.
  let setup: Skeleton | null = null;
  const toLocal = (bone: number, vals: Pose[string]): Pose[string] => {
    if (vals.wx === undefined && vals.wy === undefined) return vals;
    const num = (r: Pose[string][keyof Pose[string]]) => (Array.isArray(r) ? r[0] : r ?? 0);
    const ease = (...rs: Pose[string][keyof Pose[string]][]) => rs.map((r) => (Array.isArray(r) ? r[1] : undefined)).find((e) => e !== undefined);
    setup ??= setupSkeleton(runtimeData(data));
    const p = setup.bones[bone].parent?.appliedPose;
    const [a, b, c, d] = p ? [p.a, p.b, p.c, p.d] : [1, 0, 0, 1];
    const det = a * d - b * c || 1;
    const wx = num(vals.wx), wy = num(vals.wy);
    const lx = (d * wx - b * wy) / det, ly = (-c * wx + a * wy) / det;
    const e = ease(vals.wx, vals.wy, vals.x, vals.y);
    const out: Pose[string] = { ...vals };
    delete out.wx;
    delete out.wy;
    out.x = e ? [num(vals.x) + lx, e] : num(vals.x) + lx;
    out.y = e ? [num(vals.y) + ly, e] : num(vals.y) + ly;
    return out;
  };

  const keys = [...spec.keys].sort((a, b) => a.frame - b.frame);
  if (loop && keys[keys.length - 1].frame < frames) keys.push({ ...keys[0], frame: frames, ease: keys[0].ease });
  const keySwaps: { frame: number; swaps: Swaps; amount: number; only: Set<number> | null }[] = [];
  for (const k of keys) {
    const only = k.only ? new Set(k.only.map((r) => boneRef(data, roles, r))) : null;
    const pose: Pose = {}, swaps: Swaps = {};
    for (const n of [k.pose].flat()) {
      const p = spec.poses?.[n] ?? library[n];
      Object.assign(swaps, swapsOf(p));
      for (const [ref, vals] of Object.entries(p)) if (ref !== '$swap') pose[ref] = { ...pose[ref], ...vals };
    }
    keySwaps.push({ frame: k.frame, swaps, amount: k.amount ?? 1, only });
    for (const [ref, vals] of Object.entries(pose)) {
      let bone = boneRef(data, roles, ref);
      if (k.mirror) {
        const m = data.bones.findIndex((b) => b.name === mirrorName(data.bones[bone].name));
        if (m >= 0) bone = m;
      }
      if (only && !only.has(bone)) continue;
      const local = toLocal(bone, vals);
      for (const ch of CHANNELS) {
        const raw = local[ch];
        if (raw === undefined) continue;
        const v = Array.isArray(raw) ? raw[0] : raw;
        const ease = (Array.isArray(raw) ? raw[1] : undefined) ?? k.ease ?? 'auto';
        const t = track(bone, ch);
        const prev = t.keys[t.keys.length - 1]?.v ?? (isScale(ch) ? 1 : 0);
        const value = k.amount !== undefined ? prev + (v - prev) * k.amount : v;
        const time = k.frame / fps;
        if (t.keys.length && Math.abs(t.keys[t.keys.length - 1].t - time) < 1e-9) t.keys[t.keys.length - 1] = { t: time, v: value, ease };
        else t.keys.push({ t: time, v: value, ease });
      }
    }
  }

  const extra: Timeline[] = [];
  for (const l of spec.layers ?? []) {
    switch (l.type) {
      case 'overlap': {
        const chain = chainRef(data, roles, l.chain);
        chain.forEach((b, i) => {
          if (i === 0) return;
          for (const ch of l.channels ?? ['rotate']) {
            const t = track(b, ch as Channel);
            t.shift = (l.delay ?? 2) * i;
            t.gain = Math.pow(l.gain ?? 1, i);
            if (!t.keys.length) inheritKeys(t, tracks.get(`${chain[0]}:${ch}`));
          }
        });
        break;
      }
      case 'wave': {
        chainRef(data, roles, l.chain).forEach((b, i) => track(b, l.channel ?? 'rotate').adds.push(waveFn(l, i)));
        break;
      }
      case 'squash': {
        const b = boneRef(data, roles, l.bone), f = squashFns(l);
        track(b, 'sx').adds.push(f.sx);
        track(b, 'sy').adds.push(f.sy);
        break;
      }
      case 'settle':
        track(boneRef(data, roles, l.bone), l.channel ?? 'rotate').adds.push(settleFn(l, fps));
        break;
      case 'shake': {
        const b = boneRef(data, roles, l.bone);
        for (const ch of l.channels ?? (['x', 'y'] as Channel[])) track(b, ch).adds.push(shakeFn(l, ch, fps));
        break;
      }
      case 'drift':
        l.bones.forEach((r, i) => {
          const b = boneRef(data, roles, r);
          track(b, 'rotate').adds.push(driftFn(l, i, 'rotate', frames));
        });
        break;
      case 'swap': {
        const slot = data.slots.findIndex((s) => s.name === l.slot);
        if (slot < 0) throw new Error(`swap: unknown slot ${l.slot}`);
        extra.push({ kind: 'attachment', slot, times: l.keys.map((k) => k.frame / fps), names: l.keys.map((k) => k.part) });
        break;
      }
      case 'color': {
        const slot = data.slots.findIndex((s) => s.name === l.slot);
        if (slot < 0) throw new Error(`color: unknown slot ${l.slot}`);
        const cols = l.keys.map((k) => parseColor(k.color));
        const times = l.keys.map((k) => k.frame / fps);
        const curves: Curve[] = l.keys.map((k, i) => (i + 1 < l.keys.length && l.keys[i + 1].ease === 'stepped' ? 'stepped' : 'linear'));
        extra.push({ kind: 'rgba', target: slot, times, values: cols.flat(), stride: 4, curves });
        break;
      }
      case 'event': {
        let ev = data.events.find((e) => e.name === l.name);
        if (!ev) data.events.push((ev = { name: l.name, int: 0, float: 0, string: '', audio: '', volume: 1, balance: 0 }));
        const tl = extra.find((t) => t.kind === 'event');
        const key = { time: l.frame / fps, data: ev, int: l.int ?? ev.int, float: l.float ?? ev.float, string: l.string ?? ev.string, volume: 1, balance: 0 };
        if (tl && tl.kind === 'event') tl.events.push(key);
        else extra.push({ kind: 'event', events: [key] });
        break;
      }
      case 'ik': {
        const c = data.ik.findIndex((x) => x.name === l.name);
        if (c < 0) throw new Error(`ik: unknown constraint ${l.name}`);
        extra.push({
          kind: 'ik', target: c, stride: 2, times: l.keys.map((k) => k.frame / fps),
          values: l.keys.flatMap((k) => [k.mix, 0]), curves: l.keys.map(() => 'linear'),
          flags: l.keys.map((k) => ({ bendPositive: k.bend ? k.bend === '+' : data.ik[c].bendPositive, compress: false, stretch: false })),
        });
        break;
      }
      case 'physics': {
        const c = l.name ? data.physics.findIndex((x) => x.name === l.name) : -1;
        if (l.name && c < 0) throw new Error(`physics: unknown constraint ${l.name}`);
        const resets = l.keys.filter((k) => k.reset).map((k) => k.frame / fps);
        if (resets.length) extra.push({ kind: 'physicsReset', target: c, times: resets });
        for (const p of ['mix', 'inertia', 'strength', 'damping', 'wind', 'gravity'] as const) {
          const ks = l.keys.filter((k) => k[p] !== undefined);
          if (ks.length) extra.push({ kind: p, target: c, stride: 1, times: ks.map((k) => k.frame / fps), values: ks.map((k) => k[p]!), curves: ks.map(() => 'linear') });
        }
        break;
      }
      case 'sequence': case 'path': case 'transform':
        extra.push(...constraintLayer(data, l, fps));
        break;
    }
  }

  // Pose swaps: a key whose poses don't name a swapped slot puts it back to setup. A swap layer on the slot wins.
  const layered = new Set((spec.layers ?? []).flatMap((l) => (l.type === 'swap' ? [l.slot] : [])));
  for (const name of new Set(keySwaps.flatMap((k) => Object.keys(k.swaps)))) {
    if (layered.has(name)) continue;
    const slot = data.slots.findIndex((s) => s.name === name);
    if (slot < 0) throw new Error(`$swap: unknown slot ${name}`);
    const times: number[] = [], names: (string | null)[] = [];
    for (const k of keySwaps) {
      if (k.amount < 0.5 || (k.only && !k.only.has(data.slots[slot].bone))) continue;
      const part = name in k.swaps ? k.swaps[name] : data.slots[slot].attachment;
      if (names.length && names[names.length - 1] === part) continue;
      times.push(k.frame / fps);
      names.push(part);
    }
    extra.push({ kind: 'attachment', slot, times, names });
  }

  const timelines: Timeline[] = [];
  for (const [id, t] of tracks) {
    const [boneS, ch] = id.split(':') as [string, Channel];
    const tl = t.adds.length || t.shift || t.gain !== 1 ? bake(t, ch, frames, fps, loop) : fromKeys(t.keys, ch, loop, duration);
    if (!tl) continue;
    timelines.push({ ...tl, target: Number(boneS) });
  }
  // Event layers may be listed in any order; the runtime finds events by time.
  for (const t of extra) if (t.kind === 'event') t.events.sort((a, b) => a.time - b.time);
  timelines.push(...extra);
  return { name: spec.name, duration, timelines };
}

function inheritKeys(t: Track, from: Track | undefined) {
  if (from) t.keys = from.keys.map((k) => ({ ...k }));
}

function fromKeys(keys: Key[], ch: Channel, loop: boolean, duration: number): Omit<CurveTimeline, 'target'> | null {
  if (!keys.length) return null;
  return { kind: KIND[ch], times: keys.map((k) => k.t), values: keys.map((k) => k.v), stride: 1, curves: curvesFor(keys, loop, duration) };
}

function sampleKeys(keys: Key[], curves: Curve[], t: number, def: number): number {
  if (!keys.length) return def;
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 0; i < keys.length - 1; i++) {
    if (t < keys[i + 1].t) return curveValue(curves[i], 0, keys[i].t, keys[i].v, keys[i + 1].t, keys[i + 1].v, t);
  }
  return keys[keys.length - 1].v;
}

/** Channel with procedural layers: sampled every frame, smoothed, then thinned. */
function bake(t: Track, ch: Channel, frames: number, fps: number, loop: boolean): Omit<CurveTimeline, 'target'> {
  const def = isScale(ch) ? 1 : 0;
  const duration = frames / fps;
  const curves = curvesFor(t.keys, loop, duration);
  const times: number[] = [], values: number[] = [];
  for (let f = 0; f <= frames; f++) {
    let src = f - t.shift;
    if (loop) src = ((src % frames) + frames) % frames;
    else src = Math.max(0, src);
    const base = sampleKeys(t.keys, curves, src / fps, def);
    let v = def + (base - def) * t.gain;
    for (const add of t.adds) v += add(f);
    times.push(f / fps);
    values.push(v);
  }
  return reduce(times, values, TOL[ch], KIND[ch]);
}

function reduce(times: number[], values: number[], tol: number, kind: CurveKind): Omit<CurveTimeline, 'target'> {
  const keep = times.map(() => true);
  const err = () => {
    const ts = times.filter((_, i) => keep[i]), vs = values.filter((_, i) => keep[i]);
    const cs = smoothCurves(ts, vs);
    let worst = 0;
    for (let i = 0; i < times.length; i++) {
      const v = sampleKeys(ts.map((t, k) => ({ t, v: vs[k], ease: 'auto' as Ease })), cs, times[i], vs[0]);
      worst = Math.max(worst, Math.abs(v - values[i]));
    }
    return worst;
  };
  for (let i = 1; i < times.length - 1; i++) {
    keep[i] = false;
    if (err() > tol) keep[i] = true;
  }
  const ts = times.filter((_, i) => keep[i]), vs = values.filter((_, i) => keep[i]);
  return { kind, times: ts, values: vs, stride: 1, curves: smoothCurves(ts, vs) };
}
