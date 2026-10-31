import { curveValue, frameAt } from '../../engine/doc/curves';
import type { Animation, Curve, CurveTimeline, SkeletonData, Timeline } from '../../engine/doc/data';
import { findBone } from '../../engine/doc/data';
import { Physics } from '../../engine/core/Physics';
import { runtimeData, setupSkeleton } from './runtime';
import { rolesOf } from '../motion/resolve';

export type How = 'manual' | 'name' | 'similar name' | 'role';
export type BoneMap = Map<number, { target: number; how: How }>;
type M2 = [number, number, number, number];

const BONE = new Set(['rotate', 'translate', 'translatex', 'translatey', 'scale', 'scalex', 'scaley', 'shear', 'shearx', 'sheary']);
const SLOT = new Set(['rgba', 'rgb', 'alpha']);
const PHYS = new Set(['inertia', 'strength', 'damping', 'mass', 'wind', 'gravity', 'mix']);
const norm = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Manual pairs, then same name, similar name, then the same role slot (`@arm_f[1]` to `@arm_f[1]`). */
export function mapBones(src: SkeletonData, tgt: SkeletonData, manual: Record<string, string>): BoneMap {
  const out: BoneMap = new Map(), used = new Set<number>();
  const take = (s: number, t: number, how: How) => {
    if (s < 0 || t < 0 || used.has(t) || out.has(s)) return;
    out.set(s, { target: t, how });
    used.add(t);
  };
  for (const [a, b] of Object.entries(manual)) {
    if (findBone(src, a) < 0) throw new Error(`--map: the source has no bone ${a}`);
    if (findBone(tgt, b) < 0) throw new Error(`--map: the target has no bone ${b}`);
    take(findBone(src, a), findBone(tgt, b), 'manual');
  }
  src.bones.forEach((b, s) => take(s, findBone(tgt, b.name), 'name'));
  src.bones.forEach((b, s) => take(s, tgt.bones.findIndex((x) => norm(x.name) === norm(b.name)), 'similar name'));
  const rt = rolesOf(tgt);
  for (const [role, v] of Object.entries(rolesOf(src))) {
    if (rt[role] === undefined) continue;
    const a = [v].flat(), b = [rt[role]].flat();
    for (let i = 0; i < Math.min(a.length, b.length); i++) take(findBone(src, a[i]), findBone(tgt, b[i]), 'role');
  }
  return out;
}

function setupBones(data: SkeletonData) {
  return setupSkeleton(runtimeData(data), Physics.none).bones.map((b) => b.appliedPose);
}

/** Setup-pose height, lowest to highest bone end. */
export function height(data: SkeletonData): number {
  let lo = Infinity, hi = -Infinity;
  for (const b of setupBones(data)) for (const y of [b.worldY, b.worldY + b.c * b.bone.data.length]) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
  return hi - lo;
}

const toBezier = (c: Curve, v: number, t0: number, a: number, t1: number, b: number): number[] =>
  Array.isArray(c) ? c.slice(v * 4, v * 4 + 4) : [t0 + (t1 - t0) / 3, a + (b - a) / 3, t0 + ((t1 - t0) * 2) / 3, a + ((b - a) * 2) / 3];

function sample(tl: CurveTimeline, v: number, t: number): number {
  const i = frameAt(tl.times, t);
  if (i < 0) return tl.values[v];
  if (i >= tl.times.length - 1) return tl.values[i * tl.stride + v];
  return curveValue(tl.curves[i], v, tl.times[i], tl.values[i * tl.stride + v], tl.times[i + 1], tl.values[(i + 1) * tl.stride + v], t);
}

/** value -> k * value + o on every key and handle (exact for beziers with absolute handles). */
function affine(tl: CurveTimeline, k: number, o: number): CurveTimeline {
  return { ...tl, values: tl.values.map((x) => x * k + o), curves: tl.curves.map((c) => (Array.isArray(c) ? c.map((x, j) => (j % 2 ? x * k + o : x)) : c)) };
}

/** Separate x/y translate keys into one 2-value timeline. Exact when both share key times; else baked per frame. */
function combine(bone: number, x: CurveTimeline | undefined, y: CurveTimeline | undefined, fps: number): { tl: CurveTimeline; baked: boolean } {
  const parts = [x, y].filter((p): p is CurveTimeline => !!p);
  const same = parts.length === 1 || (x!.times.length === y!.times.length && x!.times.every((t, i) => Math.abs(t - y!.times[i]) < 1e-6));
  let times = parts[0].times;
  if (!same) {
    const end = Math.max(...parts.map((p) => p.times[p.times.length - 1]));
    const set = new Set([...x!.times, ...y!.times].map((t) => Math.round(t * 1e5) / 1e5));
    for (let t = 0; t < end; t += 1 / fps) set.add(Math.round(t * 1e5) / 1e5);
    times = [...set].sort((p, q) => p - q);
  }
  const comp = (p: CurveTimeline | undefined, i: number) => (p ? (same ? p.values[i] : sample(p, 0, times[i])) : 0);
  const values = times.flatMap((_, i) => [comp(x, i), comp(y, i)]);
  const curves: Curve[] = times.map((t0, i) => {
    if (!same || i === times.length - 1) return 'linear';
    const src = parts.map((p) => p.curves[i]);
    if (src.includes('stepped')) return 'stepped';
    if (src.every((c) => c === 'linear')) return 'linear';
    const t1 = times[i + 1];
    const h = [x, y].map((p, v) => (p ? toBezier(p.curves[i], 0, t0, values[i * 2 + v], t1, values[i * 2 + 2 + v]) : null));
    // A missing component is flat 0; give it the other's time handles so mixing stays exact.
    const ref = (h[0] ?? h[1])!;
    return h.flatMap((c) => c ?? [ref[0], 0, ref[2], 0]);
  });
  return { tl: { kind: 'translate', target: bone, times, values, stride: 2, curves }, baked: !same };
}

/** Applies a 2x2 map to a 2-value translate timeline, keys and handles. */
function mix(tl: CurveTimeline, m: M2): CurveTimeline {
  const f = (x: number, y: number): [number, number] => [m[0] * x + m[1] * y, m[2] * x + m[3] * y];
  const values: number[] = [];
  for (let i = 0; i < tl.values.length; i += 2) values.push(...f(tl.values[i], tl.values[i + 1]));
  const curves = tl.curves.map((c) => {
    if (!Array.isArray(c)) return c;
    const [hx1, hy1] = f(c[1], c[5]), [hx2, hy2] = f(c[3], c[7]);
    return [c[0], hx1, c[2], hx2, c[4], hy1, c[6], hy2];
  });
  return { ...tl, values, curves };
}

export interface RetargetOptions { scale: number; mode: 'relative' | 'world'; fps: number }

/** One animation from `src` re-keyed for `tgt`. `notes` lists what was dropped or approximated. */
export function retarget(src: SkeletonData, tgt: SkeletonData, anim: Animation, bones: BoneMap, o: RetargetOptions) {
  const notes = new Set<string>();
  const out: Timeline[] = [];
  const sb = setupBones(src), tb = setupBones(tgt);
  const angle = (b: { a: number; c: number } | undefined) => (b ? (Math.atan2(b.c, b.a) * 180) / Math.PI : 0);
  const lin = (b: { a: number; b: number; c: number; d: number } | undefined): M2 => (b ? [b.a, b.b, b.c, b.d] : [1, 0, 0, 1]);
  const tgtOf = (s: number) => bones.get(s)?.target;
  const rotated = new Set(anim.timelines.filter((t) => t.kind === 'rotate').map((t) => tgtOf((t as CurveTimeline).target)));
  const moves = new Map<number, { x?: CurveTimeline; y?: CurveTimeline; xy?: CurveTimeline }>();
  const slotOf = (i: number) => tgt.slots.findIndex((s) => norm(s.name) === norm(src.slots[i].name));
  const byName = <T extends { name: string }>(list: T[], name: string | undefined) => list.findIndex((c) => c.name === name);

  for (const tl of anim.timelines) {
    if (tl.kind === 'deform') { notes.add('mesh deform keys dropped (meshes differ)'); continue; }
    if (tl.kind === 'drawOrder') { notes.add('draw order keys dropped'); continue; }
    if (tl.kind === 'event') {
      out.push({ kind: 'event', events: tl.events.map((e) => {
        let d = tgt.events.find((x) => x.name === e.data.name);
        if (!d) tgt.events.push((d = structuredClone(e.data)));
        return { ...e, data: d };
      }) });
      continue;
    }
    if (tl.kind === 'attachment') {
      const s = slotOf(tl.slot);
      if (s < 0) { notes.add(`slot ${src.slots[tl.slot].name} isn't in the target`); continue; }
      const has = (n: string | null) => n === null || tgt.skins.some((k) => k.attachments.get(s)?.has(n));
      const keep = tl.names.map((n, i) => (has(n) ? i : -1)).filter((i) => i >= 0);
      if (keep.length < tl.names.length) notes.add(`swap keys on ${tgt.slots[s].name} for images the target doesn't have dropped`);
      if (keep.length) out.push({ ...tl, slot: s, times: keep.map((i) => tl.times[i]), names: keep.map((i) => tl.names[i]) });
      continue;
    }
    if (tl.kind === 'raw') { notes.add(`${tl.path.join('.')} keys dropped`); continue; }
    if (tl.kind === 'physicsReset' || PHYS.has(tl.kind)) {
      const t = tl.target < 0 ? -1 : byName(tgt.physics, src.physics[tl.target].name) >= 0 ? byName(tgt.physics, src.physics[tl.target].name) : tgt.physics.findIndex((c) => c.bone === tgtOf(src.physics[tl.target].bone));
      if (t < 0 && tl.target >= 0) { notes.add(`physics ${src.physics[tl.target].name} has no match`); continue; }
      out.push({ ...tl, target: t } as Timeline);
      continue;
    }
    const c = tl as CurveTimeline;
    if (c.kind === 'ik') {
      const sc = src.ik[c.target];
      const t = byName(tgt.ik, sc.name) >= 0 ? byName(tgt.ik, sc.name) : tgt.ik.findIndex((k) => k.target === tgtOf(sc.target));
      if (t < 0) { notes.add(`ik ${sc.name} has no match`); continue; }
      out.push({ ...c, target: t });
      continue;
    }
    if (c.kind === 'transform') {
      const t = byName(tgt.transform, src.transform[c.target].name);
      if (t < 0) { notes.add(`transform ${src.transform[c.target].name} has no match`); continue; }
      out.push({ ...c, target: t });
      continue;
    }
    if (SLOT.has(c.kind)) {
      const s = slotOf(c.target);
      if (s < 0) { notes.add(`slot ${src.slots[c.target].name} isn't in the target`); continue; }
      out.push({ ...c, target: s });
      continue;
    }
    if (!BONE.has(c.kind)) { notes.add(`${c.kind} keys dropped`); continue; }
    const t = tgtOf(c.target);
    if (t === undefined) { notes.add(`keys on ${src.bones[c.target].name} dropped (no matching bone)`); continue; }
    if (c.kind === 'rotate') {
      let d = 0;
      if (o.mode === 'world') {
        // Point the way the source bone points. Under a parent that already matches, only the local difference counts.
        const sp = src.bones[c.target].parent, tp = tgt.bones[t].parent;
        const parentMatched = tp >= 0 && rotated.has(tp) && tgtOf(sp) === tp;
        d = wrap(parentMatched ? angle(sb[c.target]) - angle(sb[sp]) - (angle(tb[t]) - angle(tb[tp])) : angle(sb[c.target]) - angle(tb[t]));
      }
      out.push(affine({ ...c, target: t }, 1, d));
    } else if (c.kind.startsWith('translate')) {
      const m = moves.get(c.target) ?? {};
      if (c.kind === 'translatex') m.x = c; else if (c.kind === 'translatey') m.y = c; else m.xy = c;
      moves.set(c.target, m);
    } else out.push({ ...c, target: t });
  }

  // Offsets live in the parent's frame: source parent -> world -> scaled -> target parent.
  for (const [s, m] of moves) {
    const t = tgtOf(s)!;
    const ps = lin(sb[src.bones[s].parent]), pt = lin(tb[tgt.bones[t].parent]);
    const det = pt[0] * pt[3] - pt[1] * pt[2];
    const inv: M2 = [pt[3] / det, -pt[1] / det, -pt[2] / det, pt[0] / det];
    const k = o.scale;
    const map: M2 = [
      k * (inv[0] * ps[0] + inv[1] * ps[2]), k * (inv[0] * ps[1] + inv[1] * ps[3]),
      k * (inv[2] * ps[0] + inv[3] * ps[2]), k * (inv[2] * ps[1] + inv[3] * ps[3]),
    ];
    const turns = Math.abs(map[1]) > 1e-3 * k || Math.abs(map[2]) > 1e-3 * k;
    if (m.xy) out.push(mix({ ...m.xy, target: t }, map));
    if (!turns) {
      if (m.x) out.push(affine({ ...m.x, target: t }, map[0], 0));
      if (m.y) out.push(affine({ ...m.y, target: t }, map[3], 0));
    } else if (m.x || m.y) {
      const { tl, baked } = combine(t, m.x, m.y, o.fps);
      if (baked) notes.add(`translate on ${tgt.bones[t].name} baked per frame (x and y keys at different times, parent frames differ)`);
      out.push(mix(tl, map));
    }
  }
  return { anim: { name: anim.name, duration: anim.duration, timelines: out } as Animation, notes: [...notes] };
}
