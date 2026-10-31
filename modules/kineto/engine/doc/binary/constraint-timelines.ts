import { get, need, type Ctx, type J } from './context';
import { bezierCount, floats, writeKeys } from './curves';
import type { BinaryOutput } from './output';

const PATH = { position: 0, spacing: 1, mix: 2 } as Record<string, number>;
const PHYSICS = { inertia: 0, strength: 1, damping: 2, mass: 4, wind: 5, gravity: 6, mix: 7, reset: 8 } as Record<string, number>;
const SLIDER = { time: 0, mix: 1 } as Record<string, number>;

const nonEmpty = (map: J | undefined) => Object.entries(map ?? {}).filter(([, keys]) => (keys as J[])?.length) as [string, J[]][];

/** Mirrors core binary/constraint-timelines.ts; returns how many timelines it wrote. */
export function writeConstraintTimelines(out: BinaryOutput, anim: J, ctx: Ctx): number {
  let count = 0;
  const ik = nonEmpty(anim.ik);
  out.int(ik.length);
  for (const [name, keys] of ik) {
    out.int(need(ctx.constraints, `ik:${name}`, 'ik constraint'));
    out.int(keys.length);
    out.int(bezierCount(keys, 2));
    keys.forEach((key, i) => {
      const mix = get(key, 'mix', 1), softness = get(key, 'softness', 0), curve = i > 0 ? keys[i - 1].curve : undefined;
      out.byte((mix !== 0 ? 1 : 0) | (mix !== 0 && mix !== 1 ? 2 : 0) | (softness ? 4 : 0) | (get(key, 'bendPositive', true) ? 8 : 0)
        | (get(key, 'compress', false) ? 16 : 0) | (get(key, 'stretch', false) ? 32 : 0) | (curve === 'stepped' ? 64 : 0)
        | (Array.isArray(curve) ? 128 : 0));
      out.float(key.time ?? 0);
      if (mix !== 0 && mix !== 1) out.float(mix);
      if (softness) out.float(softness);
      if (Array.isArray(curve)) for (let k = 0; k < 8; k++) out.float(curve[k]);
    });
    count++;
  }
  const transform = nonEmpty(anim.transform);
  out.int(transform.length);
  for (const [name, keys] of transform) {
    out.int(need(ctx.constraints, `transform:${name}`, 'transform constraint'));
    writeKeys(out, keys, 6, (key) => {
      const mixX = get(key, 'mixX', 1);
      for (const v of [get(key, 'mixRotate', 1), mixX, get(key, 'mixY', mixX), get(key, 'mixScaleX', 1), get(key, 'mixScaleY', 1),
        get(key, 'mixShearY', 1)]) out.float(v);
    });
    count++;
  }
  const path = Object.entries(anim.path ?? {}) as [string, J][];
  out.int(path.length);
  for (const [name, timelines] of path) {
    out.int(need(ctx.constraints, `path:${name}`, 'path constraint'));
    const list = nonEmpty(timelines).filter(([t]) => PATH[t] !== undefined);
    out.int(list.length);
    for (const [type, keys] of list) {
      out.byte(PATH[type]);
      if (type === 'mix') {
        writeKeys(out, keys, 3, (key) => {
          const mixX = get(key, 'mixX', 1);
          for (const v of [get(key, 'mixRotate', 1), mixX, get(key, 'mixY', mixX)]) out.float(v);
        });
      } else writeKeys(out, keys, 1, floats(out, ['value'], [0]));
      count++;
    }
  }
  const physics = Object.entries(anim.physics ?? {}) as [string, J][];
  out.int(physics.length);
  for (const [name, timelines] of physics) {
    out.int(name ? need(ctx.constraints, `physics:${name}`, 'physics constraint') + 1 : 0);
    const list = nonEmpty(timelines).filter(([t]) => PHYSICS[t] !== undefined);
    out.int(list.length);
    for (const [type, keys] of list) {
      out.byte(PHYSICS[type]);
      if (type === 'reset') {
        out.int(keys.length);
        for (const key of keys) out.float(key.time ?? 0);
      } else writeKeys(out, keys, 1, floats(out, ['value'], [type === 'mix' ? 1 : 0]));
      count++;
    }
  }
  const slider = Object.entries(anim.slider ?? {}) as [string, J][];
  out.int(slider.length);
  for (const [name, timelines] of slider) {
    out.int(need(ctx.constraints, `slider:${name}`, 'slider'));
    const list = nonEmpty(timelines).filter(([t]) => SLIDER[t] !== undefined);
    out.int(list.length);
    for (const [type, keys] of list) {
      out.byte(SLIDER[type]);
      writeKeys(out, keys, 1, floats(out, ['value'], [1]));
      count++;
    }
  }
  return count;
}
