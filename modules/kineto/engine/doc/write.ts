import { colorHex } from './color';
import type {
  Attachment, Color, Extra, IkData, PhysicsData, RawConstraint, SkeletonData, TransformData,
} from './data';
import { writeAnimation } from './write-animation';

type J = Record<string, any>;
export const FORMAT_VERSION = '4.3.0';
/** 8 significant digits: key times must land on the same frame after a round trip. */
export const r = (v: number) => (Math.abs(v) < 1e-7 ? 0 : Number(v.toPrecision(8)));
const isWhite = (c: Color) => c.every((v) => v === 1);
const TRANSFORM_PROPS = ['rotate', 'x', 'y', 'scaleX', 'scaleY', 'shearY'];

/** Kineto 4.3 skeleton JSON: reads back here unchanged. */
export function writeSkeleton(data: SkeletonData): J {
  const bones = data.bones;
  const name = (i: number) => bones[i].name;
  const slotName = (i: number) => data.slots[i].name;
  const out: J = {
    skeleton: {
      ...(data.extra.skeleton as J ?? {}), format: FORMAT_VERSION, x: r(data.x), y: r(data.y), width: r(data.width),
      height: r(data.height), fps: data.fps, images: data.images,
    },
    bones: bones.map((b) => {
      const o: J = { name: b.name };
      if (b.parent >= 0) o.parent = name(b.parent);
      if (b.length) o.length = r(b.length);
      if (b.x) o.x = r(b.x);
      if (b.y) o.y = r(b.y);
      if (b.rotation) o.rotation = r(b.rotation);
      if (b.scaleX !== 1) o.scaleX = r(b.scaleX);
      if (b.scaleY !== 1) o.scaleY = r(b.scaleY);
      if (b.shearX) o.shearX = r(b.shearX);
      if (b.shearY) o.shearY = r(b.shearY);
      if (b.inherit !== 'normal') o.inherit = b.inherit;
      if (b.skin) o.skin = true;
      if (b.color) o.color = b.color;
      return { ...o, ...b.extra };
    }),
    slots: data.slots.map((s) => {
      const o: J = { name: s.name, bone: name(s.bone) };
      if (!isWhite(s.color)) o.color = colorHex(s.color);
      if (s.dark) o.dark = colorHex(s.dark, false);
      if (s.attachment) o.attachment = s.attachment;
      if (s.blend !== 'normal') o.blend = s.blend;
      return { ...o, ...s.extra };
    }),
  };
  const constraints: { order: number; json: J }[] = [
    ...data.ik.map((c) => ({ order: c.order, json: writeIk(c, name) })),
    ...data.transform.map((c) => ({ order: c.order, json: writeTransform(c, name) })),
    ...data.physics.map((c) => ({ order: c.order, json: writePhysics(c, name) })),
    ...data.otherConstraints.map((c) => ({ order: c.order, json: c.raw })),
  ];
  if (constraints.length) out.constraints = constraints.sort((a, b) => a.order - b.order).map((c) => c.json);
  for (const [k, v] of Object.entries(data.extra)) if (k !== 'skeleton') out[k] = v;
  out.skins = data.skins.map((s) => {
    const atts: J = {};
    for (const [slot, m] of s.attachments) {
      const o: J = {};
      for (const [key, a] of m) o[key] = writeAttachment(a, key, slotName);
      atts[slotName(slot)] = o;
    }
    const o: J = { name: s.name, attachments: atts };
    if (s.bones.length) o.bones = s.bones.map(name);
    const byKind = (list: { name: string }[]) => s.constraints.filter((c) => list.some((x) => x.name === c));
    const other = (type: RawConstraint['type']) => data.otherConstraints.filter((c) => c.type === type);
    const lists: [string, { name: string }[]][] = [
      ['ik', data.ik], ['transform', data.transform], ['path', other('path')], ['physics', data.physics],
      ['slider', other('slider')],
    ];
    for (const [key, list] of lists) if (byKind(list).length) o[key] = byKind(list);
    return o;
  });
  if (data.events.length) {
    out.events = Object.fromEntries(data.events.map((e) => [e.name, clean({
      int: e.int || undefined, float: e.float || undefined, string: e.string || undefined, audio: e.audio || undefined,
      volume: e.audio && e.volume !== 1 ? e.volume : undefined, balance: e.audio && e.balance ? e.balance : undefined,
    })]));
  }
  out.animations = Object.fromEntries(data.animations.map((a) => [a.name, writeAnimation(a, data)]));
  return out;
}

function writeIk(c: IkData, name: (i: number) => string): J {
  return clean({
    type: 'ik', name: c.name, skin: c.skin || undefined, bones: c.bones.map(name), target: name(c.target),
    mix: c.mix === 1 ? undefined : c.mix, softness: c.softness || undefined, bendPositive: c.bendPositive ? undefined : false,
    compress: c.compress || undefined, stretch: c.stretch || undefined, uniform: c.uniform || undefined, ...c.extra,
  });
}

/** 4.2 transform constraints (no `properties`) drive each property from the same property. */
function writeTransform(c: TransformData, name: (i: number) => string): J {
  const properties = c.properties ?? Object.fromEntries(TRANSFORM_PROPS.map((p) => [p, { to: { [p]: {} } }]));
  return clean({
    type: 'transform', name: c.name, skin: c.skin || undefined, source: name(c.target), bones: c.bones.map(name),
    localSource: c.local || undefined, localTarget: c.local || undefined, additive: c.relative || undefined,
    rotation: c.rotation || undefined, x: c.x || undefined, y: c.y || undefined, scaleX: c.scaleX || undefined,
    scaleY: c.scaleY || undefined, shearY: c.shearY || undefined, properties,
    mixRotate: c.mixRotate, mixX: c.mixX, mixY: c.mixY, mixScaleX: c.mixScaleX, mixScaleY: c.mixScaleY,
    mixShearY: c.mixShearY, ...c.extra,
  });
}

/** Every value written: 4.2 and 4.3 have different defaults. */
function writePhysics(c: PhysicsData, name: (i: number) => string): J {
  return clean({
    type: 'physics', name: c.name, skin: c.skin || undefined, bone: name(c.bone), x: c.x || undefined,
    y: c.y || undefined, rotate: c.rotate || undefined, scaleX: c.scaleX || undefined, shearX: c.shearX || undefined,
    limit: c.limit, fps: Math.round(1 / c.step), inertia: c.inertia, strength: c.strength, damping: c.damping,
    mass: c.mass, wind: c.wind, gravity: c.gravity, mix: c.mix, ...c.extra,
  });
}

export function clean(o: J): J {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function withExtra(o: J, extra: Extra | undefined): J {
  return extra ? { ...o, ...extra } : o;
}

function writeAttachment(a: Attachment, key: string, slotName: (i: number) => string): J {
  const base: J = a.name !== key ? { name: a.name } : {};
  switch (a.type) {
    case 'region':
      return withExtra(clean({
        ...base, path: a.path !== a.name ? a.path : undefined, color: isWhite(a.color) ? undefined : colorHex(a.color),
        x: r(a.x) || undefined, y: r(a.y) || undefined, rotation: r(a.rotation) || undefined,
        scaleX: a.scaleX !== 1 ? r(a.scaleX) : undefined, scaleY: a.scaleY !== 1 ? r(a.scaleY) : undefined,
        width: r(a.width), height: r(a.height),
      }), a.extra);
    case 'mesh':
      if (a.parent) {
        return withExtra(clean({
          ...base, type: 'linkedmesh', path: a.path !== a.name ? a.path : undefined,
          color: isWhite(a.color) ? undefined : colorHex(a.color),
          skin: a.parentSkin === 'default' ? undefined : a.parentSkin, source: a.parent,
          slot: a.parentSlot === undefined ? undefined : slotName(a.parentSlot),
          timelines: a.deformFrom ? undefined : false, width: a.width, height: a.height,
        }), a.extra);
      }
      return withExtra(clean({
        ...base, type: 'mesh', path: a.path !== a.name ? a.path : undefined, color: isWhite(a.color) ? undefined : colorHex(a.color),
        uvs: a.uvs.map(r), triangles: a.triangles, vertices: a.vertices.map(r), hull: a.hull, edges: a.edges,
        width: r(a.width), height: r(a.height),
      }), a.extra);
    case 'clipping': {
      const count = a.weighted ? countWeighted(a.vertices) : a.vertices.length / 2;
      return withExtra(clean({
        ...base, type: 'clipping', end: a.end >= 0 ? slotName(a.end) : undefined, vertexCount: count,
        vertices: a.vertices.map(r), color: isWhite(a.color) ? undefined : colorHex(a.color),
      }), a.extra);
    }
    case 'boundingbox': {
      const count = a.weighted ? countWeighted(a.vertices) : a.vertices.length / 2;
      return withExtra({ ...base, type: 'boundingbox', vertexCount: count, vertices: a.vertices.map(r) }, a.extra);
    }
    case 'point':
      return withExtra(clean({
        ...base, type: 'point', x: r(a.x) || undefined, y: r(a.y) || undefined, rotation: r(a.rotation) || undefined,
      }), a.extra);
    case 'path':
      return a.raw;
  }
}

function countWeighted(v: number[]) {
  let n = 0;
  for (let i = 0; i < v.length; n++) i += 1 + v[i] * 4;
  return n;
}
