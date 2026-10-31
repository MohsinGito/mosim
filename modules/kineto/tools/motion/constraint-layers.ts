import type { Curve, SkeletonData, Timeline } from '../../engine/doc/data';
import { r } from '../../engine/doc/write';
import type { Layer } from './spec';

export type ConstraintLayer = Extract<Layer, { type: 'sequence' | 'path' | 'transform' }>;

export const SEQUENCE_MODES = ['hold', 'once', 'loop', 'pingpong', 'onceReverse', 'loopReverse', 'pingpongReverse'];
const TRANSFORM_MIXES = ['mixRotate', 'mixX', 'mixY', 'mixScaleX', 'mixScaleY', 'mixShearY'] as const;

type J = Record<string, unknown>;

/** Timelines for flipbook, path and transform constraint keys. */
export function constraintLayer(data: SkeletonData, l: ConstraintLayer, fps: number): Timeline[] {
  switch (l.type) {
    case 'sequence': return [sequence(data, l, fps)];
    case 'path': return path(data, l, fps);
    case 'transform': return [transform(data, l, fps)];
  }
}

function sequence(data: SkeletonData, l: Extract<Layer, { type: 'sequence' }>, fps: number): Timeline {
  const slot = data.slots.findIndex((s) => s.name === l.slot);
  if (slot < 0) throw new Error(`sequence: unknown slot ${l.slot}`);
  const att = l.attachment ?? data.slots[slot].name;
  const skin = l.skin ?? 'default';
  const found = data.skins.find((s) => s.name === skin)?.attachments.get(slot)?.get(att);
  if (!found || found.type !== 'region' || !found.extra?.sequence) throw new Error(`sequence: ${l.slot}/${att} in skin ${skin} isn't a sequence`);
  const frames = l.keys.map((k) => {
    if (k.mode && !SEQUENCE_MODES.includes(k.mode)) throw new Error(`sequence ${l.slot}: mode ${k.mode} (${SEQUENCE_MODES.join(', ')})`);
    const o: J = { time: r(k.frame / fps) };
    if (k.mode && k.mode !== 'hold') o.mode = k.mode;
    if (k.index) o.index = k.index;
    if (k.delay) o.delay = r(k.delay / fps);
    return o;
  });
  return { kind: 'raw', path: ['attachments', skin, l.slot, att, 'sequence'], times: frames.map((f) => f.time as number), frames };
}

/** Fixed positions and length/fixed spacings are canvas px, like rig.json. */
function path(data: SkeletonData, l: Extract<Layer, { type: 'path' }>, fps: number): Timeline[] {
  const c = data.otherConstraints.find((x) => x.type === 'path' && x.name === l.name);
  if (!c) throw new Error(`path: unknown constraint ${l.name}`);
  const scale = ((data.extra.skeleton as J | undefined)?.kineto as J | undefined)?.scale as number ?? 1;
  const unit = {
    position: c.raw.positionMode === 'fixed' ? scale : 1,
    spacing: c.raw.spacingMode === 'length' || c.raw.spacingMode === 'fixed' || c.raw.spacingMode === undefined ? scale : 1,
  };
  const out: Timeline[] = [];
  for (const prop of ['position', 'spacing'] as const) {
    const ks = l.keys.filter((k) => k[prop] !== undefined);
    if (ks.length) out.push(raw(['path', l.name, prop], ks, fps, (k) => ({ value: r(k[prop]! * unit[prop]) })));
  }
  const mixes = l.keys.filter((k) => k.mixRotate !== undefined || k.mixX !== undefined || k.mixY !== undefined);
  if (mixes.length) {
    out.push(raw(['path', l.name, 'mix'], mixes, fps, (k) => ({
      mixRotate: k.mixRotate ?? 1, mixX: k.mixX ?? 1, mixY: k.mixY ?? k.mixX ?? 1,
    })));
  }
  return out;
}

function transform(data: SkeletonData, l: Extract<Layer, { type: 'transform' }>, fps: number): Timeline {
  const c = data.transform.findIndex((x) => x.name === l.name);
  if (c < 0) throw new Error(`transform: unknown constraint ${l.name}`);
  const setup = data.transform[c];
  const values = l.keys.flatMap((k) => TRANSFORM_MIXES.map((m) => k[m] ?? k.mix ?? setup[m]));
  return { kind: 'transform', target: c, stride: 6, times: l.keys.map((k) => k.frame / fps), values, curves: curves(l.keys) };
}

/** A key's ease is how motion arrives at it, so segment i takes key i + 1's. */
const curves = (keys: { ease?: 'linear' | 'stepped' }[]): Curve[] => keys.map((_, i) => keys[i + 1]?.ease ?? 'linear');

function raw<K extends { frame: number; ease?: 'linear' | 'stepped' }>(path: string[], keys: K[], fps: number, value: (k: K) => J): Timeline {
  const frames = keys.map((k, i) => {
    const o: J = { time: r(k.frame / fps), ...value(k) };
    if (keys[i + 1]?.ease === 'stepped') o.curve = 'stepped';
    return o;
  });
  return { kind: 'raw', path, times: frames.map((f) => f.time as number), frames };
}
