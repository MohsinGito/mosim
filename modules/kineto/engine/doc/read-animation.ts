import { parseColor } from './color';
import type {
  Animation, Curve, CurveKind, CurveTimeline, DrawOrderTimeline, SkeletonData, Timeline,
} from './data';
import { need } from './read';

type J = Record<string, any>;
interface Ctx { boneIndex: Map<string, number>; slotIndex: Map<string, number>; data: SkeletonData }

const BONE_KINDS: Record<string, { kind: CurveKind; keys: string[]; def: number }> = {
  rotate: { kind: 'rotate', keys: ['value'], def: 0 },
  translate: { kind: 'translate', keys: ['x', 'y'], def: 0 },
  translatex: { kind: 'translatex', keys: ['value'], def: 0 },
  translatey: { kind: 'translatey', keys: ['value'], def: 0 },
  scale: { kind: 'scale', keys: ['x', 'y'], def: 1 },
  scalex: { kind: 'scalex', keys: ['value'], def: 1 },
  scaley: { kind: 'scaley', keys: ['value'], def: 1 },
  shear: { kind: 'shear', keys: ['x', 'y'], def: 0 },
  shearx: { kind: 'shearx', keys: ['value'], def: 0 },
  sheary: { kind: 'sheary', keys: ['value'], def: 0 },
};
const PHYSICS_PARAMS: CurveKind[] = ['inertia', 'strength', 'damping', 'mass', 'wind', 'gravity', 'mix'];
const ANIMATION_KEYS = new Set(['bones', 'slots', 'ik', 'transform', 'physics', 'attachments', 'deform', 'drawOrder',
  'draworder', 'events']);

function curveOf(f: J): Curve {
  if (f.curve === 'stepped') return 'stepped';
  if (Array.isArray(f.curve)) return f.curve;
  // 3.8 style: curve number + c2..c4, relative to the key span.
  if (typeof f.curve === 'number') return [f.curve, f.c2 ?? 0, f.c3 ?? 1, f.c4 ?? 1, 'relative' as any];
  return 'linear';
}

function curveTimeline(kind: CurveKind, target: number, frames: J[], stride: number, read: (f: J) => number[]): CurveTimeline {
  const t: CurveTimeline = { kind, target, times: [], values: [], stride, curves: [] };
  for (const f of frames) {
    t.times.push(f.time ?? 0);
    t.values.push(...read(f));
    t.curves.push(curveOf(f));
  }
  fixRelativeCurves(t);
  return t;
}

/** 3.8 curves are relative (0..1); convert to the 4.x absolute form. */
function fixRelativeCurves(t: CurveTimeline) {
  t.curves = t.curves.map((c, i) => {
    if (!Array.isArray(c) || c[4] !== ('relative' as any)) return c;
    if (i + 1 >= t.times.length) return 'linear';
    const t0 = t.times[i], t1 = t.times[i + 1], out: number[] = [];
    for (let v = 0; v < t.stride; v++) {
      const a = t.values[i * t.stride + v], b = t.values[(i + 1) * t.stride + v];
      out.push(t0 + c[0] * (t1 - t0), a + c[1] * (b - a), t0 + c[2] * (t1 - t0), a + c[3] * (b - a));
    }
    return out;
  });
}

function raw(path: string[], frames: J[]): Timeline {
  return { kind: 'raw', path, frames, times: frames.map((f) => f.time ?? 0) };
}

export function readAnimation(name: string, a: J, ctx: Ctx): Animation {
  const timelines: Timeline[] = [];
  const { boneIndex, slotIndex, data } = ctx;

  for (const [boneName, tls] of Object.entries(a.bones ?? {})) {
    const bone = need(boneIndex, boneName, 'bone');
    for (const [key, frames] of Object.entries(tls as J)) {
      const spec = BONE_KINDS[key];
      if (!spec) { timelines.push(raw(['bones', boneName, key], frames as J[])); continue; }
      timelines.push(curveTimeline(spec.kind, bone, frames as J[], spec.keys.length, (f) =>
        spec.keys.map((k) => f[k] ?? spec.def)));
    }
  }

  for (const [slotName, tls] of Object.entries(a.slots ?? {})) {
    const slot = need(slotIndex, slotName, 'slot');
    for (const [key, frames] of Object.entries(tls as J)) {
      const fr = frames as J[];
      if (key === 'attachment') {
        timelines.push({ kind: 'attachment', slot, times: fr.map((f) => f.time ?? 0), names: fr.map((f) => f.name ?? null) });
      } else if (key === 'rgba' || key === 'color') {
        timelines.push(curveTimeline('rgba', slot, fr, 4, (f) => parseColor(f.color)));
      } else if (key === 'rgb') {
        timelines.push(curveTimeline('rgb', slot, fr, 3, (f) => parseColor(f.color).slice(0, 3)));
      } else if (key === 'alpha') {
        timelines.push(curveTimeline('alpha', slot, fr, 1, (f) => [f.value ?? 1]));
      } else {
        timelines.push(raw(['slots', slotName, key], fr));
      }
    }
  }

  for (const [cName, frames] of Object.entries(a.ik ?? {})) {
    const target = data.ik.findIndex((c) => c.name === cName);
    const fr = frames as J[];
    const t = curveTimeline('ik', target, fr, 2, (f) => [f.mix ?? 1, f.softness ?? 0]);
    t.flags = fr.map((f) => ({ bendPositive: f.bendPositive ?? true, compress: f.compress ?? false, stretch: f.stretch ?? false }));
    timelines.push(t);
  }

  for (const [cName, frames] of Object.entries(a.transform ?? {})) {
    const target = data.transform.findIndex((c) => c.name === cName);
    timelines.push(curveTimeline('transform', target, frames as J[], 6, (f) => {
      const mixX = f.mixX ?? 1, mixScaleX = f.mixScaleX ?? 1;
      return [f.mixRotate ?? 1, mixX, f.mixY ?? mixX, mixScaleX, f.mixScaleY ?? mixScaleX, f.mixShearY ?? 1];
    }));
  }

  for (const [cName, tls] of Object.entries(a.physics ?? {})) {
    const target = cName === '' ? -1 : data.physics.findIndex((c) => c.name === cName);
    for (const [key, frames] of Object.entries(tls as J)) {
      const fr = frames as J[];
      if (key === 'reset') timelines.push({ kind: 'physicsReset', target, times: fr.map((f) => f.time ?? 0) });
      else if ((PHYSICS_PARAMS as string[]).includes(key)) {
        timelines.push(curveTimeline(key as CurveKind, target, fr, 1, (f) => [f.value ?? 0]));
      } else timelines.push(raw(['physics', cName, key], fr));
    }
  }

  readDeforms(a, ctx, timelines);
  readDrawOrder(a, ctx, timelines);

  if (a.events) {
    timelines.push({
      kind: 'event',
      events: (a.events as J[]).map((e) => {
        const d = data.events.find((x) => x.name === e.name);
        if (!d) throw new Error(`Unknown event: ${e.name}`);
        return {
          time: e.time ?? 0, data: d, int: e.int ?? d.int, float: e.float ?? d.float,
          string: e.string ?? d.string, volume: e.volume ?? d.volume, balance: e.balance ?? d.balance,
        };
      }),
    });
  }

  // Path constraints, sliders and anything newer: keep the frames as written.
  for (const [key, section] of Object.entries(a)) {
    if (ANIMATION_KEYS.has(key)) continue;
    if (Array.isArray(section)) { timelines.push(raw([key], section)); continue; }
    for (const [target, tls] of Object.entries(section as J)) {
      if (Array.isArray(tls)) { timelines.push(raw([key, target], tls)); continue; }
      for (const [prop, frames] of Object.entries(tls as J)) timelines.push(raw([key, target, prop], frames as J[]));
    }
  }

  let duration = 0;
  for (const t of timelines) {
    const times = t.kind === 'event' ? t.events.map((e) => e.time) : t.times;
    for (const x of times) duration = Math.max(duration, x);
  }
  return { name, duration, timelines };
}

/** 4.x `attachments` (deform, sequence) and 3.8 `deform`. */
function readDeforms(a: J, { slotIndex, data }: Ctx, timelines: Timeline[]) {
  const deform: J = {};
  for (const [skin, slotsJ] of Object.entries(a.attachments ?? {})) {
    for (const [slotName, attsJ] of Object.entries(slotsJ as J)) {
      for (const [attName, tl] of Object.entries(attsJ as J)) {
        for (const [key, frames] of Object.entries(tl as J)) {
          if (key === 'deform') ((deform[skin] ??= {})[slotName] ??= {})[attName] = frames;
          else timelines.push(raw(['attachments', skin, slotName, attName, key], frames as J[]));
        }
      }
    }
  }
  for (const [skin, slotsJ] of Object.entries(a.deform ?? {})) Object.assign((deform[skin] ??= {}), slotsJ);
  for (const [skinName, slotsJ] of Object.entries(deform)) {
    const skin = data.skins.find((s) => s.name === skinName);
    for (const [slotName, attsJ] of Object.entries(slotsJ as J)) {
      const slot = need(slotIndex, slotName, 'slot');
      for (const [attName, frames] of Object.entries(attsJ as J)) {
        const att = skin?.attachments.get(slot)?.get(attName);
        if (!att || att.type !== 'mesh') { timelines.push(raw(['attachments', skinName, slotName, attName, 'deform'], frames as J[])); continue; }
        const length = deformLength(att);
        const fr = frames as J[];
        timelines.push({
          kind: 'deform', skin: skinName, slot, attachment: attName,
          times: fr.map((f) => f.time ?? 0),
          frames: fr.map((f) => {
            const out = new Float32Array(length);
            const v: number[] = f.vertices ?? [];
            out.set(v, f.offset ?? 0);
            return out;
          }),
          curves: fr.map((f) => {
            const c = curveOf(f);
            if (Array.isArray(c) && c[4] === ('relative' as any)) return [c[0], c[1], c[2], c[3]];
            return c;
          }),
        });
      }
    }
  }
}

function readDrawOrder(a: J, { slotIndex, data }: Ctx, timelines: Timeline[]) {
  const fr: J[] | undefined = a.drawOrder ?? a.draworder;
  if (!fr) return;
  const t: DrawOrderTimeline = { kind: 'drawOrder', times: [], orders: [] };
  for (const f of fr) {
    t.times.push(f.time ?? 0);
    t.orders.push(f.offsets ? decodeDrawOrder(f.offsets, slotIndex, data.slots.length) : null);
  }
  timelines.push(t);
}

/** Deform vertex count: x,y per vertex, or per bone influence when weighted. */
export function deformLength(att: { vertices: number[]; weighted: boolean; uvs?: number[] }): number {
  if (!att.weighted) return att.vertices.length;
  let n = 0;
  for (let i = 0; i < att.vertices.length;) {
    const count = att.vertices[i];
    n += count * 2;
    i += 1 + count * 4;
  }
  return n;
}

export function decodeDrawOrder(offsets: J[], slotIndex: Map<string, number>, slotCount: number): number[] {
  const order = new Array<number>(slotCount).fill(-1);
  const unchanged: number[] = [];
  let original = 0;
  for (const o of offsets) {
    const s = need(slotIndex, o.slot, 'slot');
    while (original !== s) unchanged.push(original++);
    order[original + o.offset] = original++;
  }
  while (original < slotCount) unchanged.push(original++);
  for (let i = slotCount - 1; i >= 0; i--) if (order[i] === -1) order[i] = unchanged.pop()!;
  return order;
}
