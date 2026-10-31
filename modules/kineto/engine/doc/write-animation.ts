import { colorHex } from './color';
import type { Animation, Color, Curve, CurveTimeline, SkeletonData } from './data';
import { clean, r } from './write';

type J = Record<string, any>;

const BONE_KEYS: Record<string, string[]> = {
  rotate: ['value'], translate: ['x', 'y'], translatex: ['value'], translatey: ['value'],
  scale: ['x', 'y'], scalex: ['value'], scaley: ['value'], shear: ['x', 'y'], shearx: ['value'], sheary: ['value'],
};

function curveJ(c: Curve): J {
  if (c === 'linear') return {};
  if (c === 'stepped') return { curve: 'stepped' };
  return { curve: c.map(r) };
}

function frames(tl: CurveTimeline, read: (vals: number[], i: number) => J): J[] {
  return tl.times.map((t, i) => {
    const o: J = r(t) ? { time: r(t) } : {};
    Object.assign(o, read(tl.values.slice(i * tl.stride, (i + 1) * tl.stride), i));
    if (i < tl.times.length - 1) Object.assign(o, curveJ(tl.curves[i]));
    return o;
  });
}

export function writeAnimation(a: Animation, data: SkeletonData): J {
  const out: J = {};
  const at = (...path: string[]) => {
    let o = out;
    for (const p of path) o = (o[p] ??= {});
    return o;
  };
  for (const tl of a.timelines) {
    switch (tl.kind) {
      case 'raw': {
        const path = tl.path;
        if (path.length === 1) out[path[0]] = tl.frames;
        else at(...path.slice(0, -1))[path[path.length - 1]] = tl.frames;
        break;
      }
      case 'rotate': case 'translate': case 'translatex': case 'translatey': case 'scale': case 'scalex': case 'scaley':
      case 'shear': case 'shearx': case 'sheary': {
        const keys = BONE_KEYS[tl.kind];
        const def = tl.kind.startsWith('scale') ? 1 : 0;
        at('bones', data.bones[tl.target].name)[tl.kind] = frames(tl, (v) => {
          const o: J = {};
          keys.forEach((k, i) => { const x = r(v[i]); if (x !== def) o[k] = x; });
          return o;
        });
        break;
      }
      case 'rgba': case 'rgb':
        at('slots', data.slots[tl.target].name)[tl.kind] = frames(tl, (v) => ({ color: colorHex(v as Color, tl.kind === 'rgba') }));
        break;
      case 'alpha':
        at('slots', data.slots[tl.target].name).alpha = frames(tl, (v) => ({ value: r(v[0]) }));
        break;
      case 'ik':
        at('ik')[data.ik[tl.target].name] = frames(tl, (v, i) => clean({
          mix: v[0] === 1 ? undefined : r(v[0]), softness: v[1] ? r(v[1]) : undefined,
          bendPositive: tl.flags?.[i].bendPositive === false ? false : undefined,
          compress: tl.flags?.[i].compress || undefined, stretch: tl.flags?.[i].stretch || undefined,
        }));
        break;
      case 'transform':
        at('transform')[data.transform[tl.target].name] = frames(tl, (v) => ({
          mixRotate: r(v[0]), mixX: r(v[1]), mixY: r(v[2]), mixScaleX: r(v[3]), mixScaleY: r(v[4]), mixShearY: r(v[5]),
        }));
        break;
      case 'inertia': case 'strength': case 'damping': case 'mass': case 'wind': case 'gravity': case 'mix':
        at('physics', tl.target < 0 ? '' : data.physics[tl.target].name)[tl.kind] = frames(tl, (v) => ({ value: r(v[0]) }));
        break;
      case 'physicsReset':
        at('physics', tl.target < 0 ? '' : data.physics[tl.target].name).reset = tl.times.map((t) => (t ? { time: r(t) } : {}));
        break;
      case 'attachment':
        at('slots', data.slots[tl.slot].name).attachment = tl.times.map((t, i) => clean({ time: t ? r(t) : undefined, name: tl.names[i] ?? undefined }));
        break;
      case 'deform': {
        at('attachments', tl.skin, data.slots[tl.slot].name, tl.attachment).deform = tl.times.map((t, i) => {
          const f = tl.frames[i];
          let s = 0, e = f.length;
          while (s < e && f[s] === 0) s++;
          while (e > s && f[e - 1] === 0) e--;
          const o: J = r(t) ? { time: r(t) } : {};
          if (e > s) { if (s) o.offset = s; o.vertices = Array.from(f.subarray(s, e), r); }
          if (i < tl.times.length - 1) Object.assign(o, curveJ(tl.curves[i]));
          return o;
        });
        break;
      }
      case 'drawOrder':
        out.drawOrder = tl.times.map((t, i) => {
          const o: J = r(t) ? { time: r(t) } : {};
          const order = tl.orders[i];
          if (order) o.offsets = encodeDrawOrder(order).map(([s, offset]) => ({ slot: data.slots[s].name, offset }));
          return o;
        });
        break;
      case 'event':
        out.events = tl.events.map((e) => clean({
          time: e.time ? r(e.time) : undefined, name: e.data.name,
          int: e.int !== e.data.int ? e.int : undefined, float: e.float !== e.data.float ? e.float : undefined,
          string: e.string !== e.data.string ? e.string : undefined,
        }));
        break;
    }
  }
  return out;
}

/** Offsets that decode back to `order` (every moved slot listed with its explicit offset). */
export function encodeDrawOrder(order: number[]): [number, number][] {
  const pos = new Map(order.map((s, i) => [s, i]));
  const out: [number, number][] = [];
  for (let s = 0; s < order.length; s++) out.push([s, pos.get(s)! - s]);
  // Drop zero offsets only while decoding still gives the same order.
  const trimmed = out.filter(([, o]) => o !== 0);
  return sameOrder(trimmed, order) ? trimmed : out;
}

function sameOrder(offsets: [number, number][], order: number[]) {
  const n = order.length, got = new Array<number>(n).fill(-1), unchanged: number[] = [];
  let original = 0;
  for (const [s, o] of offsets) {
    while (original !== s) unchanged.push(original++);
    const at = original + o;
    if (at < 0 || at >= n || got[at] !== -1) return false;
    got[at] = original++;
  }
  while (original < n) unchanged.push(original++);
  for (let i = n - 1; i >= 0; i--) if (got[i] === -1) got[i] = unchanged.pop()!;
  return got.every((v, i) => v === order[i]);
}
