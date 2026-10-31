import { get, need, rgb888, rgba8888, enumIndex, type Ctx, type J } from './binary/context';
import { writeAnimation } from './binary/animations';
import { writeConstraints } from './binary/constraints';
import { BinaryOutput } from './binary/output';
import { writeSkins } from './binary/skins';
import type { SkeletonData } from './data';
import { writeSkeleton } from './write';

const INHERIT = ['Normal', 'OnlyTranslation', 'NoRotationOrReflection', 'NoScale', 'NoScaleOrReflection'];
const BLEND = ['Normal', 'Additive', 'Multiply', 'Screen'];

export interface BinaryOptions {
  /** Editor-only data (bone colors and icons, mesh edges, fps, images path). Off for games. */
  nonessential?: boolean;
}

/** Kineto 4.3 `.skel` bytes: what core SkeletonBinary reads back as the same skeleton core SkeletonJson reads from writeSkeleton. */
export function writeSkeletonBinary(data: SkeletonData, options: BinaryOptions = {}): Uint8Array {
  return jsonToBinary(writeSkeleton(data), options);
}

/** Kineto 4.3 skeleton JSON to `.skel` bytes. */
export function jsonToBinary(root: J, { nonessential = false }: BinaryOptions = {}): Uint8Array {
  const ctx = context(root, nonessential);
  const body = new BinaryOutput(ctx.strings);
  const bones: J[] = root.bones ?? [];
  body.int(bones.length);
  bones.forEach((b, i) => {
    body.string(b.name);
    if (i > 0) body.int(need(ctx.bones, b.parent, 'bone'));
    for (const v of [get(b, 'rotation', 0), get(b, 'x', 0), get(b, 'y', 0), get(b, 'scaleX', 1), get(b, 'scaleY', 1), get(b, 'shearX', 0),
      get(b, 'shearY', 0)]) body.float(v);
    body.byte(enumIndex(INHERIT, get(b, 'inherit', 'normal')));
    body.float(get(b, 'length', 0));
    body.bool(get(b, 'skin', false));
    if (nonessential) {
      body.int32(rgba8888(b.color, 0));
      body.string(b.icon ?? null);
      body.float(get(b, 'iconSize', 1));
      body.float(get(b, 'iconRotation', 0));
      body.bool(false);
    }
  });
  const slots: J[] = root.slots ?? [];
  body.int(slots.length);
  for (const s of slots) {
    body.string(s.name);
    body.int(need(ctx.bones, s.bone, 'bone'));
    body.int32(rgba8888(s.color));
    body.int32(s.dark ? rgb888(s.dark) : -1);
    body.stringRef(get<string | null>(s, 'attachment', null));
    body.int(enumIndex(BLEND, get(s, 'blend', 'normal')));
    if (nonessential) body.bool(get(s, 'visible', true));
  }
  writeConstraints(body, ctx);
  writeSkins(body, ctx);
  const events = Object.entries(root.events ?? {}) as [string, J][];
  body.int(events.length);
  for (const [name, e] of events) {
    body.string(name);
    body.int(get(e, 'int', 0), false);
    body.float(get(e, 'float', 0));
    body.string(get(e, 'string', ''));
    body.string(e.audio || null);
    if (e.audio) {
      body.float(get(e, 'volume', 1));
      body.float(get(e, 'balance', 0));
    }
  }
  const animations = Object.entries(root.animations ?? {}) as [string, J][];
  body.int(animations.length);
  for (const [name, a] of animations) {
    body.string(name);
    writeAnimation(body, a, ctx);
  }
  for (const c of (root.constraints ?? []) as J[]) {
    if (c.type === 'slider') body.int(need(ctx.animations, c.animation, 'slider animation'));
  }

  const out = new BinaryOutput();
  const sk: J = root.skeleton ?? {};
  out.int32(0);
  out.int32(0);
  out.string(sk.format ?? '4.3.0');
  for (const v of [sk.x ?? 0, sk.y ?? 0, sk.width ?? 0, sk.height ?? 0, get(sk, 'referenceScale', 100)]) out.float(v);
  out.bool(nonessential);
  if (nonessential) {
    out.float(sk.fps ?? 30);
    out.string(sk.images ?? null);
    out.string(sk.audio ?? null);
  }
  out.int(ctx.strings.size);
  for (const s of ctx.strings.keys()) out.string(s);
  out.append(body);
  return out.toBytes();
}

function context(root: J, nonessential: boolean): Ctx & { strings: Map<string, number> } {
  const index = (list: J[] | undefined) => new Map((list ?? []).map((x, i) => [x.name as string, i]));
  const skins: J[] = root.skins ?? [];
  const def = skins.find((s) => s.name === 'default');
  const ordered = [...(def && Object.keys(def.attachments ?? {}).length ? [def] : []), ...skins.filter((s) => s !== def)];
  return {
    root, nonessential,
    bones: index(root.bones),
    slots: index(root.slots),
    constraints: new Map(((root.constraints ?? []) as J[]).map((c, i) => [`${c.type}:${c.name}`, i])),
    skins: index(ordered),
    events: new Map((Object.entries(root.events ?? {}) as [string, J][]).map(([n, json], i) => [n, { index: i, json }])),
    animations: new Map(Object.keys(root.animations ?? {}).map((n, i) => [n, i])),
    strings: new Map(),
  };
}
