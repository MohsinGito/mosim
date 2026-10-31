import type { BoneData, Inherit } from '../../engine/doc/data';
import type { RigSpec, XY } from './rigspec';
import type { BoneSeg } from './weights';

export interface WorldBone { index: number; x: number; y: number; angle: number; at: XY; tip: XY }

/** Shared by the rig builders: canvas px <-> world, bones by name. */
export interface RigCtx {
  spec: RigSpec;
  scale: number;
  world: Map<string, WorldBone>;
  toWorld(p: XY): XY;
  /** World point into a bone's setup space. */
  toLocal(wb: WorldBone, p: XY): XY;
  boneIndex(name: string): number;
  /** Bone as a canvas px segment, for weights. */
  seg(name: string): BoneSeg;
  byIndex(index: number): WorldBone;
}

const DEG = Math.PI / 180;

export const round = (v: number) => Math.round(v * 100) / 100;

/** Bones in parent-first order, with their setup world placement. */
export function buildBones(spec: RigSpec): { bones: BoneData[]; ctx: RigCtx } {
  const scale = spec.scale ?? 1;
  const [ox, oy] = spec.origin;
  const toWorld = (p: XY): XY => [(p[0] - ox) * scale, (oy - p[1]) * scale];
  const skinBones = new Set(Object.values(spec.skins ?? {}).flatMap((s) => s.bones ?? []));

  const specBones = [{ name: 'root', at: spec.origin } as RigSpec['bones'][number], ...spec.bones.filter((b) => b.name !== 'root')];
  const ordered: RigSpec['bones'] = [];
  const placed = new Set<string>();
  while (ordered.length < specBones.length) {
    const before = ordered.length;
    for (const b of specBones) {
      if (placed.has(b.name)) continue;
      const parent = b.name === 'root' ? null : b.parent ?? 'root';
      if (parent === null || placed.has(parent)) { ordered.push(b); placed.add(b.name); }
    }
    if (ordered.length === before) throw new Error('bone parents form a loop');
  }

  const bones: BoneData[] = [];
  const world = new Map<string, WorldBone>();
  for (const b of ordered) {
    const parent = b.name === 'root' ? null : world.get(b.parent ?? 'root')!;
    const [wx, wy] = toWorld(b.at);
    let angle = 0, length = 0;
    if (b.to) {
      const [tx, ty] = toWorld(b.to);
      angle = Math.atan2(ty - wy, tx - wx) / DEG;
      length = Math.hypot(tx - wx, ty - wy);
    }
    // `setup` moves where the bone stands in the setup pose; meshes stay bound to the art at `at`.
    const [sx, sy] = b.setup ? toWorld(b.setup) : [wx, wy];
    let x = sx, y = sy, rotation = angle;
    if (parent) {
      const dx = sx - parent.x, dy = sy - parent.y, r = -parent.angle * DEG;
      x = dx * Math.cos(r) - dy * Math.sin(r);
      y = dx * Math.sin(r) + dy * Math.cos(r);
      rotation = angle - parent.angle;
    }
    bones.push({
      name: b.name, parent: parent ? parent.index : -1, length: round(length), x: round(x), y: round(y), rotation: round(rotation),
      scaleX: 1, scaleY: 1, shearX: 0, shearY: 0, inherit: (b.inherit ?? 'normal') as Inherit, color: b.color,
      skin: skinBones.has(b.name),
    });
    world.set(b.name, { index: bones.length - 1, x: wx, y: wy, angle, at: b.at, tip: b.to ?? b.at });
  }
  const byIndex = new Map([...world.values()].map((w) => [w.index, w]));
  const ctx: RigCtx = {
    spec, scale, world, toWorld,
    toLocal: (wb, p) => {
      const dx = p[0] - wb.x, dy = p[1] - wb.y, r = -wb.angle * DEG;
      return [round(dx * Math.cos(r) - dy * Math.sin(r)), round(dx * Math.sin(r) + dy * Math.cos(r))];
    },
    boneIndex: (n) => world.get(n)!.index,
    seg: (n) => ({ index: world.get(n)!.index, a: world.get(n)!.at, b: world.get(n)!.tip }),
    byIndex: (i) => byIndex.get(i)!,
  };
  return { bones, ctx };
}
