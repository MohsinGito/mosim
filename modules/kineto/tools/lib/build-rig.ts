import type { Attachment, IkData, PhysicsData, RawConstraint, SkeletonData, Skin, SlotData, TransformData } from '../../engine/doc/data';
import { FORMAT_VERSION } from '../../engine/doc/write';
import type { RGBA } from './image';
import type { Part } from './parts';
import { Attacher } from './rig-attach';
import { buildBones, round } from './rig-bones';
import { buildClip } from './rig-clip';
import { buildPathAttachment, buildPathConstraint, buildTransform } from './rig-constraints';
import type { RigSpec } from './rigspec';
import { sequenceFrames, skinParts, slotForKey } from './rigspec-advanced';

/** Rig spec + parts -> skeleton data (no animations) and the trimmed images to pack, keyed by region name. */
export function buildRig(spec: RigSpec, parts: Part[]): { data: SkeletonData; images: Map<string, RGBA>; warnings: string[] } {
  const { bones, ctx } = buildBones(spec);
  const att = new Attacher(ctx, parts);
  const partNames = parts.map((p) => p.name);
  const outfits = skinParts(spec, partNames);
  const outfitParts = new Set([...outfits.values()].flatMap((m) => [...m.values()]));
  const sequenced = new Set(spec.slots.flatMap((s) => (s.sequence && s.part ? sequenceFrames(s.part, partNames) : [])));
  const slotName = (s: RigSpec['slots'][number]) => (s.name ?? s.part)!;

  const slots: SlotData[] = [];
  const defaults = new Map<number, Map<string, Attachment>>();
  const put = (into: Map<number, Map<string, Attachment>>, slot: number, key: string, a: Attachment) => {
    let m = into.get(slot);
    if (!m) into.set(slot, (m = new Map()));
    m.set(key, a);
  };

  spec.slots.forEach((s, i) => {
    const name = slotName(s);
    const key = s.clip || s.sequence || !s.part ? name : s.part;
    slots.push({ name, bone: ctx.boneIndex(s.bone), color: [1, 1, 1, 1], dark: null, attachment: s.hidden ? null : key, blend: (s.blend ?? 'normal') as SlotData['blend'] });
    if (s.clip) {
      const end = spec.slots.findIndex((x) => slotName(x) === s.clip!.end);
      put(defaults, i, key, buildClip(ctx, s, end, s.part ? att.img(s.part) : null));
    } else if (s.sequence) {
      put(defaults, i, key, att.sequence(s, sequenceFrames(s.part!, partNames), s.sequence === true ? 0 : s.sequence.setup ?? 0));
    } else if (s.part) put(defaults, i, key, att.attach(i, s, s.part));
  });

  const swaps = [...(spec.swaps ?? [])];
  for (const p of partNames) {
    const base = p.split('--')[0];
    if (p.includes('--') && !outfitParts.has(p) && !sequenced.has(p) && !swaps.some((w) => w.part === p) && slots.some((s) => s.name === base)) {
      swaps.push({ slot: base, part: p });
    }
  }
  for (const w of swaps) {
    const i = slots.findIndex((s) => s.name === w.slot);
    put(defaults, i, w.part, att.attach(i, spec.slots[i], w.part));
  }

  const skins: Skin[] = [{ name: 'default', attachments: defaults, bones: [], constraints: [] }];
  for (const [name, keys] of outfits) {
    const s = spec.skins![name];
    const attachments = new Map<number, Map<string, Attachment>>();
    for (const [key, part] of keys) {
      const slot = slotForKey(spec, key)!;
      const i = spec.slots.indexOf(slot);
      put(attachments, i, key, att.attach(i, slot, part));
    }
    skins.push({ name, attachments, bones: (s.bones ?? []).map(ctx.boneIndex), constraints: s.constraints ?? [] });
  }
  const skinOnly = new Set(skins.flatMap((s) => s.constraints));

  for (const p of spec.paths ?? []) {
    slots.push({ name: p.name, bone: ctx.boneIndex(p.bone ?? 'root'), color: [1, 1, 1, 1], dark: null, attachment: p.name, blend: 'normal' });
    put(defaults, slots.length - 1, p.name, buildPathAttachment(ctx, p));
  }

  let order = 0;
  const ik: IkData[] = (spec.ik ?? []).map((c) => {
    const name = c.name ?? `ik_${c.bones[c.bones.length - 1]}`;
    return {
      name, order: order++, bones: c.bones.map(ctx.boneIndex), target: ctx.boneIndex(c.target),
      mix: c.mix ?? 1, softness: c.softness ?? 0, bendPositive: (c.bend ?? '+') === '+', compress: false, stretch: c.stretch ?? false,
      uniform: false, skin: skinOnly.has(name),
    };
  });
  const transform: TransformData[] = (spec.transform ?? []).map((c) => {
    const name = c.name ?? `transform_${c.bones[0]}`;
    return buildTransform(ctx, { ...c, name }, order++, skinOnly.has(name));
  });
  const otherConstraints: RawConstraint[] = (spec.paths ?? []).map((p) => buildPathConstraint(ctx, p, order++, skinOnly.has(p.name)));
  const physics: PhysicsData[] = (spec.physics ?? []).map((c) => {
    const any = c.x || c.y || c.rotate || c.scaleX || c.shearX;
    const name = c.name ?? `phys_${c.bone}`;
    return {
      name, order: order++, bone: ctx.boneIndex(c.bone), x: c.x ?? 0, y: c.y ?? 0, rotate: any ? c.rotate ?? 0 : 1,
      scaleX: c.scaleX ?? 0, shearX: c.shearX ?? 0, limit: c.limit ?? 5000, step: 1 / (c.fps ?? 60), inertia: c.inertia ?? 0.5,
      strength: c.strength ?? 100, damping: c.damping ?? 0.85, mass: c.mass ?? 1, wind: c.wind ?? 0, gravity: c.gravity ?? 0,
      mix: c.mix ?? 1, skin: skinOnly.has(name),
    };
  });

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of att.boxes.values()) {
    const [x0, y1] = ctx.toWorld([b.x, b.y]), [x1, y0] = ctx.toWorld([b.x + b.w, b.y + b.h]);
    minX = Math.min(minX, x0); maxX = Math.max(maxX, x1); minY = Math.min(minY, y0); maxY = Math.max(maxY, y1);
  }
  const data: SkeletonData = {
    name: spec.name, version: FORMAT_VERSION, x: round(minX), y: round(minY), width: round(maxX - minX), height: round(maxY - minY),
    fps: spec.fps ?? 30, images: './', bones, slots, skins, ik, transform, physics, otherConstraints,
    events: Object.entries(spec.events ?? {}).map(([name, e]) => ({ name, int: e.int ?? 0, float: e.float ?? 0, string: e.string ?? '', audio: e.audio ?? '', volume: 1, balance: 0 })),
    animations: [],
    extra: { skeleton: { kineto: { roles: spec.roles ?? {}, canvas: spec.canvas ?? [parts[0].img.width, parts[0].img.height], origin: spec.origin, scale: ctx.scale } } },
  };
  return { data, images: att.images, warnings: att.warnings };
}
