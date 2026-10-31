import { enumIndex, get, need, PROPERTY, type Ctx, type J } from './context';
import type { BinaryOutput } from './output';

const SCALE_Y_MODE = ['None', 'Uniform', 'Volume'];
const POSITION_MODE = ['Fixed', 'Percent'];
const SPACING_MODE = ['Length', 'Fixed', 'Percent', 'Proportional'];
const ROTATE_MODE = ['Tangent', 'Chain', 'ChainScale'];
const TYPE = { ik: 0, path: 1, transform: 2, physics: 3, slider: 4 } as Record<string, number>;

/** Mirrors core binary/constraints.ts field for field; values are what core json/constraints.ts would set. */
export function writeConstraints(out: BinaryOutput, ctx: Ctx) {
  const list: J[] = ctx.root.constraints ?? [];
  out.int(list.length);
  for (const c of list) {
    out.string(c.name);
    const type = TYPE[c.type];
    if (type === undefined) throw new Error(`Binary export: unknown constraint type ${c.type}`);
    out.byte(type);
    const bones = (names: string[]) => {
      out.int(names.length);
      for (const b of names) out.int(need(ctx.bones, b, 'bone'));
    };
    const skin = get(c, 'skin', false) ? 1 : 0;
    switch (c.type) {
      case 'ik': {
        bones(c.bones);
        out.int(need(ctx.bones, c.target, 'bone'));
        const mix = get(c, 'mix', 1), softness = get(c, 'softness', 0), scaleY = get<string | null>(c, 'scaleY', null);
        out.byte(skin | (scaleY != null ? 2 : 0) | (get(c, 'bendPositive', true) ? 0 : 4) | (get(c, 'compress', false) ? 8 : 0)
          | (get(c, 'stretch', false) ? 16 : 0) | (mix !== 0 ? 32 : 0) | (mix !== 0 && mix !== 1 ? 64 : 0) | (softness ? 128 : 0));
        if (scaleY != null) out.byte(enumIndex(SCALE_Y_MODE, scaleY));
        if (mix !== 0 && mix !== 1) out.float(mix);
        if (softness) out.float(softness);
        break;
      }
      case 'transform':
        writeTransform(out, c, skin, bones, ctx);
        break;
      case 'path': {
        bones(c.bones);
        out.int(need(ctx.slots, c.slot, 'slot'));
        const rotation = get(c, 'rotation', 0);
        out.byte(skin | (enumIndex(POSITION_MODE, get(c, 'positionMode', 'percent')) << 1)
          | (enumIndex(SPACING_MODE, get(c, 'spacingMode', 'length')) << 2)
          | (enumIndex(ROTATE_MODE, get(c, 'rotateMode', 'tangent')) << 4) | (rotation ? 128 : 0));
        if (rotation) out.float(rotation);
        const mixX = get(c, 'mixX', 1);
        for (const v of [get(c, 'position', 0), get(c, 'spacing', 0), get(c, 'mixRotate', 1), mixX, get(c, 'mixY', mixX)]) out.float(v);
        break;
      }
      case 'physics':
        writePhysics(out, c, skin, ctx);
        break;
      case 'slider':
        writeSlider(out, c, skin, ctx);
        break;
    }
  }
}

function writeTransform(out: BinaryOutput, c: J, skin: number, bones: (n: string[]) => void, ctx: Ctx) {
  bones(c.bones);
  out.int(need(ctx.bones, c.source, 'bone'));
  const froms = Object.entries(get<J>(c, 'properties', {})).filter(([, f]) => Object.keys(get<J>(f, 'to', {})).length > 0);
  if (froms.length > 7) throw new Error(`Binary export: transform ${c.name} has more than 7 source properties`);
  out.byte(skin | (get(c, 'localSource', false) ? 2 : 0) | (get(c, 'localTarget', false) ? 4 : 0) | (get(c, 'additive', false) ? 8 : 0)
    | (get(c, 'clamp', false) ? 16 : 0) | (froms.length << 5));
  const driven = new Set<string>();
  for (const [name, from] of froms) {
    out.byte(propertyIndex(name, c.name));
    out.float(get(from, 'offset', 0));
    const tos = Object.entries(get<J>(from, 'to', {}));
    out.byte(tos.length);
    for (const [toName, to] of tos) {
      out.byte(propertyIndex(toName, c.name));
      driven.add(toName);
      out.float(get(to, 'offset', 0));
      out.float(get(to, 'max', 1));
      out.float(get(to, 'scale', 1));
    }
  }
  writeFlagged(out, ['rotation', 'x', 'y', 'scaleX', 'scaleY', 'shearY'].map((k) => get(c, k, 0)));
  const mixX = driven.has('x') ? get(c, 'mixX', 1) : 0;
  const mixScaleX = driven.has('scaleX') ? get(c, 'mixScaleX', 1) : 0;
  writeFlagged(out, [
    driven.has('rotate') ? get(c, 'mixRotate', 1) : 0, mixX, driven.has('y') ? get(c, 'mixY', mixX) : 0,
    mixScaleX, driven.has('scaleY') ? get(c, 'mixScaleY', mixScaleX) : 0, driven.has('shearY') ? get(c, 'mixShearY', 1) : 0,
  ]);
}

/** One flag byte (bit per value), then the nonzero values. */
function writeFlagged(out: BinaryOutput, values: number[]) {
  out.byte(values.reduce((f, v, i) => (v ? f | (1 << i) : f), 0));
  for (const v of values) if (v) out.float(v);
}

function writePhysics(out: BinaryOutput, c: J, skin: number, ctx: Ctx) {
  out.int(need(ctx.bones, c.bone, 'bone'));
  const x = get(c, 'x', 0), y = get(c, 'y', 0), rotate = get(c, 'rotate', 0), shearX = get(c, 'shearX', 0);
  const limit = get(c, 'limit', 5000), mass = get(c, 'mass', 1), mix = get(c, 'mix', 1);
  const mode = enumIndex(SCALE_Y_MODE, get(c, 'scaleY', 'none'));
  let scaleX = get(c, 'scaleX', 0);
  if (mode === 1) scaleX = -1 - scaleX;
  else if (mode === 2) scaleX = -2 - scaleX;
  out.byte(skin | (x ? 2 : 0) | (y ? 4 : 0) | (rotate ? 8 : 0) | (scaleX ? 16 : 0) | (shearX ? 32 : 0) | (limit !== 5000 ? 64 : 0)
    | (mass !== 1 ? 128 : 0));
  for (const v of [x, y, rotate, scaleX, shearX]) if (v) out.float(v);
  if (limit !== 5000) out.float(limit);
  const fps = get(c, 'fps', 60);
  if (!Number.isInteger(fps) || fps < 1 || fps > 255) throw new Error(`Binary export: physics ${c.name} fps ${fps} must be a whole number 1-255`);
  out.byte(fps);
  out.float(get(c, 'inertia', 0.5));
  out.float(get(c, 'strength', 100));
  out.float(get(c, 'damping', 0.85));
  if (mass !== 1) out.float(1 / mass);
  out.float(get(c, 'wind', 0));
  out.float(get(c, 'gravity', 0));
  const globals = ['inertia', 'strength', 'damping', 'mass', 'wind', 'gravity', 'mix'];
  out.byte(globals.reduce((f, g, i) => (get(c, `${g}Global`, false) ? f | (1 << i) : f), 0) | (mix !== 1 ? 128 : 0));
  if (mix !== 1) out.float(mix);
}

function writeSlider(out: BinaryOutput, c: J, skin: number, ctx: Ctx) {
  const bone: string | undefined = c.bone;
  const mix = get(c, 'mix', 1);
  // A bone slider's `max` is nonessential; its setup time is never read from JSON.
  const value = bone ? (ctx.nonessential ? get(c, 'max', 0) : 0) : get(c, 'time', 0);
  out.byte(skin | (get(c, 'loop', false) ? 2 : 0) | (get(c, 'additive', false) ? 4 : 0) | (value ? 8 : 0) | (mix !== 0 ? 16 : 0)
    | (mix !== 0 && mix !== 1 ? 32 : 0) | (bone ? 64 : 0) | (bone && get(c, 'local', false) ? 128 : 0));
  if (value) out.float(value);
  if (mix !== 0 && mix !== 1) out.float(mix);
  if (!bone) return;
  out.int(need(ctx.bones, bone, 'bone'));
  out.float(get(c, 'from', 0));
  out.byte(propertyIndex(c.property, c.name));
  out.float(get(c, 'to', 0));
  out.float(get(c, 'scale', 1));
}

function propertyIndex(name: string, owner: string) {
  const i = PROPERTY.indexOf(name);
  if (i < 0) throw new Error(`Binary export: ${owner} has unknown property ${name}`);
  return i;
}
