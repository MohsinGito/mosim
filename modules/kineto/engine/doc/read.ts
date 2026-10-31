import { parseColor } from './color';
import type {
  Attachment, BoneData, EventData, Extra, IkData, MeshAttachment, PhysicsData, RawConstraint, SkeletonData, Skin, SlotData,
  TransformData,
} from './data';
import { readAnimation } from './read-animation';

type J = Record<string, any>;
const KNOWN = new Set([
  'skeleton', 'bones', 'slots', 'skins', 'constraints', 'ik', 'transform', 'path', 'physics', 'events', 'animations',
]);
const BONE_KEYS = ['name', 'parent', 'length', 'x', 'y', 'rotation', 'scaleX', 'scaleY', 'shearX', 'shearY', 'inherit',
  'transform', 'color', 'skin'];
const SLOT_KEYS = ['name', 'bone', 'color', 'dark', 'attachment', 'blend'];
const IK_KEYS = ['type', 'name', 'order', 'bones', 'target', 'mix', 'softness', 'bendPositive', 'compress', 'stretch',
  'uniform', 'skin'];
const TRANSFORM_KEYS = ['type', 'name', 'order', 'bones', 'target', 'source', 'rotation', 'x', 'y', 'scaleX', 'scaleY',
  'shearY', 'mixRotate', 'mixX', 'mixY', 'mixScaleX', 'mixScaleY', 'mixShearY', 'rotateMix', 'translateMix',
  'scaleMix', 'shearMix', 'local', 'relative', 'localSource', 'localTarget', 'additive', 'skin', 'properties'];
const PHYSICS_KEYS = ['type', 'name', 'order', 'bone', 'x', 'y', 'rotate', 'scaleX', 'shearX', 'limit', 'fps',
  'inertia', 'strength', 'damping', 'mass', 'wind', 'gravity', 'mix', 'skin'];
const REGION_KEYS = ['type', 'name', 'path', 'color', 'x', 'y', 'rotation', 'scaleX', 'scaleY', 'width', 'height'];
const SHAPE_KEYS = ['type', 'name', 'color', 'end', 'vertexCount', 'vertices'];
const POINT_KEYS = ['type', 'name', 'x', 'y', 'rotation'];
const MESH_KEYS = ['type', 'name', 'path', 'color', 'uvs', 'triangles', 'vertices', 'hull', 'edges', 'width', 'height',
  'skin', 'parent', 'source', 'slot', 'timelines', 'deform'];

/** Reads Kineto skeleton JSON (format 3.8 / 4.x, including 4.3). */
export function readSkeleton(json: J, name = 'skeleton'): SkeletonData {
  const sk = json.skeleton ?? {};
  const version: string = sk.format ?? '4.2';
  const bones: BoneData[] = (json.bones ?? []).map((b: J) => ({
    name: b.name,
    parent: -1,
    length: b.length ?? 0,
    x: b.x ?? 0,
    y: b.y ?? 0,
    rotation: b.rotation ?? 0,
    scaleX: b.scaleX ?? 1,
    scaleY: b.scaleY ?? 1,
    shearX: b.shearX ?? 0,
    shearY: b.shearY ?? 0,
    inherit: b.inherit ?? b.transform ?? 'normal',
    color: b.color,
    skin: b.skin ?? false,
    extra: rest(b, BONE_KEYS),
  }));
  const boneIndex = new Map(bones.map((b, i) => [b.name, i]));
  (json.bones ?? []).forEach((b: J, i: number) => { if (b.parent) bones[i].parent = need(boneIndex, b.parent, 'bone'); });

  const slots: SlotData[] = (json.slots ?? []).map((s: J) => ({
    name: s.name,
    bone: need(boneIndex, s.bone, 'bone'),
    color: parseColor(s.color),
    dark: s.dark ? parseColor(s.dark) : null,
    attachment: s.attachment ?? null,
    blend: s.blend ?? 'normal',
    extra: rest(s, SLOT_KEYS),
  }));
  const slotIndex = new Map(slots.map((s, i) => [s.name, i]));

  const extra: J = {};
  for (const k of Object.keys(json)) if (!KNOWN.has(k)) extra[k] = json[k];
  const skelExtra: J = { ...sk };
  for (const k of ['format', 'x', 'y', 'width', 'height', 'fps', 'images']) delete skelExtra[k];
  extra.skeleton = skelExtra;

  const ik: IkData[] = [], transform: TransformData[] = [], physics: PhysicsData[] = [];
  const otherConstraints: RawConstraint[] = [];
  const physicsDefaults = isV43(version) ? { inertia: 0.5, damping: 0.85 } : { inertia: 1, damping: 1 };
  for (const [order, c] of constraintList(json).entries()) {
    switch (c.type) {
      case 'ik': ik.push(readIk(c, order, boneIndex)); break;
      case 'transform': transform.push(readTransform(c, order, boneIndex)); break;
      case 'physics': physics.push(readPhysics(c, order, boneIndex, physicsDefaults)); break;
      case 'path': case 'slider': otherConstraints.push({ type: c.type, name: c.name, order, raw: stripOrder(c) }); break;
    }
  }

  const events: EventData[] = Object.entries(json.events ?? {}).map(([n, e]: [string, any]) => ({
    name: n,
    int: e.int ?? 0,
    float: e.float ?? 0,
    string: e.string ?? '',
    audio: e.audio ?? '',
    volume: e.volume ?? 1,
    balance: e.balance ?? 0,
  }));

  const skins = readSkins(json.skins, slotIndex, boneIndex);
  resolveLinkedMeshes(skins);

  const data: SkeletonData = {
    name,
    version,
    x: sk.x ?? 0,
    y: sk.y ?? 0,
    width: sk.width ?? 0,
    height: sk.height ?? 0,
    fps: sk.fps ?? 30,
    images: sk.images ?? '',
    bones, slots, skins, ik, transform, physics, otherConstraints, events,
    animations: [],
    extra,
  };
  data.animations = Object.entries(json.animations ?? {}).map(([n, a]) =>
    readAnimation(n, a as J, { boneIndex, slotIndex, data }));
  return data;
}

function isV43(version: string): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major > 4 || (major === 4 && minor >= 3);
}

/** 4.3 lists every constraint in update order; 4.2 has one list per type, each with an `order`. */
function constraintList(json: J): J[] {
  if (json.constraints) return json.constraints;
  const typed = (list: J[] | undefined, type: string): J[] => (list ?? []).map((c) => ({ ...c, type }));
  return [...typed(json.ik, 'ik'), ...typed(json.transform, 'transform'), ...typed(json.path, 'path'),
    ...typed(json.physics, 'physics')].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

function stripOrder(c: J): J {
  const { order: _order, ...out } = c;
  return out;
}

function readIk(c: J, order: number, boneIndex: Map<string, number>): IkData {
  return {
    name: c.name,
    order,
    bones: c.bones.map((b: string) => need(boneIndex, b, 'bone')),
    target: need(boneIndex, c.target, 'bone'),
    mix: c.mix ?? 1,
    softness: c.softness ?? 0,
    bendPositive: c.bendPositive ?? true,
    compress: c.compress ?? false,
    stretch: c.stretch ?? false,
    uniform: c.uniform ?? false,
    skin: c.skin ?? false,
    extra: rest(c, IK_KEYS),
  };
}

function readTransform(c: J, order: number, boneIndex: Map<string, number>): TransformData {
  const props: J | null = c.properties ?? null;
  const drives = (p: string) => !props || Object.values(props).some((from: any) => from?.to?.[p]);
  const mix = (key: string, legacy: string | undefined, fallback: number, p: string) =>
    c[key] ?? (legacy ? c[legacy] : undefined) ?? (drives(p) ? fallback : 0);
  const mixX = mix('mixX', 'translateMix', 1, 'x');
  const mixScaleX = mix('mixScaleX', 'scaleMix', 1, 'scaleX');
  return {
    name: c.name,
    order,
    bones: c.bones.map((b: string) => need(boneIndex, b, 'bone')),
    target: need(boneIndex, c.source ?? c.target, 'bone'),
    rotation: c.rotation ?? 0,
    x: c.x ?? 0,
    y: c.y ?? 0,
    scaleX: c.scaleX ?? 0,
    scaleY: c.scaleY ?? 0,
    shearY: c.shearY ?? 0,
    mixRotate: mix('mixRotate', 'rotateMix', 1, 'rotate'),
    mixX,
    mixY: mix('mixY', 'translateMix', mixX, 'y'),
    mixScaleX,
    mixScaleY: mix('mixScaleY', 'scaleMix', mixScaleX, 'scaleY'),
    mixShearY: mix('mixShearY', 'shearMix', 1, 'shearY'),
    local: c.localSource ?? c.local ?? false,
    relative: c.additive ?? c.relative ?? false,
    skin: c.skin ?? false,
    properties: props,
    extra: rest(c, TRANSFORM_KEYS),
  };
}

function readPhysics(c: J, order: number, boneIndex: Map<string, number>, def: { inertia: number; damping: number }): PhysicsData {
  return {
    name: c.name,
    order,
    bone: need(boneIndex, c.bone, 'bone'),
    x: c.x ?? 0,
    y: c.y ?? 0,
    rotate: c.rotate ?? 0,
    scaleX: c.scaleX ?? 0,
    shearX: c.shearX ?? 0,
    limit: c.limit ?? 5000,
    step: 1 / (c.fps ?? 60),
    inertia: c.inertia ?? def.inertia,
    strength: c.strength ?? 100,
    damping: c.damping ?? def.damping,
    mass: c.mass ?? 1,
    wind: c.wind ?? 0,
    gravity: c.gravity ?? 0,
    mix: c.mix ?? 1,
    skin: c.skin ?? false,
    extra: rest(c, PHYSICS_KEYS),
  };
}

/** Keys of `o` not in `known`, or undefined when there are none. */
function rest(o: J, known: string[]): Extra | undefined {
  let out: Extra | undefined;
  for (const k of Object.keys(o)) if (!known.includes(k)) (out ??= {})[k] = o[k];
  return out;
}

export function need(map: Map<string, number>, name: string, what: string): number {
  const i = map.get(name);
  if (i === undefined) throw new Error(`Unknown ${what}: ${name}`);
  return i;
}

function readSkins(raw: any, slotIndex: Map<string, number>, boneIndex: Map<string, number>): Skin[] {
  if (!raw) return [];
  const list: J[] = Array.isArray(raw) ? raw : Object.entries(raw).map(([name, attachments]) => ({ name, attachments }));
  return list.map((s) => {
    const attachments = new Map<number, Map<string, Attachment>>();
    for (const [slotName, atts] of Object.entries(s.attachments ?? {})) {
      const slot = need(slotIndex, slotName, 'slot');
      const m = new Map<string, Attachment>();
      for (const [attName, a] of Object.entries(atts as J)) m.set(attName, readAttachment(attName, a as J, slotIndex));
      attachments.set(slot, m);
    }
    return {
      name: s.name,
      attachments,
      bones: (s.bones ?? []).map((b: string) => need(boneIndex, b, 'bone')),
      constraints: [...(s.ik ?? []), ...(s.transform ?? []), ...(s.physics ?? []), ...(s.path ?? []), ...(s.slider ?? [])],
    };
  });
}

function readAttachment(key: string, a: J, slotIndex: Map<string, number>): Attachment {
  const name = a.name ?? key;
  const type = a.type ?? 'region';
  const color = parseColor(a.color);
  switch (type) {
    case 'region':
      return {
        type, name, path: a.path ?? name, color,
        x: a.x ?? 0, y: a.y ?? 0, rotation: a.rotation ?? 0,
        scaleX: a.scaleX ?? 1, scaleY: a.scaleY ?? 1, width: a.width ?? 32, height: a.height ?? 32,
        extra: rest(a, REGION_KEYS),
      };
    case 'mesh':
      return {
        type, name, path: a.path ?? name, color,
        uvs: a.uvs, triangles: a.triangles, vertices: a.vertices,
        weighted: a.vertices.length > a.uvs.length,
        hull: a.hull ?? 0, edges: a.edges, width: a.width ?? 0, height: a.height ?? 0,
        extra: rest(a, MESH_KEYS),
      };
    case 'linkedmesh':
      return {
        type: 'mesh', name, path: a.path ?? name, color, uvs: [], triangles: [], vertices: [], weighted: false,
        hull: 0, width: a.width ?? 0, height: a.height ?? 0,
        parent: a.source ?? a.parent,
        parentSkin: a.skin ?? 'default',
        parentSlot: a.slot ? need(slotIndex, a.slot, 'slot') : undefined,
        deformFrom: (a.timelines ?? a.deform ?? true) ? a.source ?? a.parent : undefined,
        extra: rest(a, MESH_KEYS),
      };
    case 'clipping':
      return {
        type, name, color, end: a.end ? need(slotIndex, a.end, 'slot') : -1,
        vertices: a.vertices, weighted: a.vertices.length > (a.vertexCount ?? 0) * 2,
        extra: rest(a, SHAPE_KEYS),
      };
    case 'boundingbox':
      return {
        type, name, vertices: a.vertices, weighted: a.vertices.length > (a.vertexCount ?? 0) * 2,
        extra: rest(a, SHAPE_KEYS.filter((k) => k !== 'color')),
      };
    case 'point':
      return { type, name, x: a.x ?? 0, y: a.y ?? 0, rotation: a.rotation ?? 0, extra: rest(a, POINT_KEYS) };
    default:
      return { type: 'path', name, raw: a };
  }
}

/** Linked meshes copy their parent's geometry. Parents may be linked too, so resolve until nothing changes. */
function resolveLinkedMeshes(skins: Skin[]) {
  const bySkin = new Map(skins.map((s) => [s.name, s]));
  const pending: { slot: number; att: MeshAttachment }[] = [];
  for (const skin of skins) {
    for (const [slot, atts] of skin.attachments) {
      for (const att of atts.values()) if (att.type === 'mesh' && att.parent) pending.push({ slot, att });
    }
  }
  const done = new Set<MeshAttachment>();
  while (pending.length) {
    const before = pending.length;
    for (let i = pending.length - 1; i >= 0; i--) {
      const { slot, att } = pending[i];
      const parent = bySkin.get(att.parentSkin!)?.attachments.get(att.parentSlot ?? slot)?.get(att.parent!);
      if (!parent || parent.type !== 'mesh') {
        throw new Error(`Linked mesh ${att.name}: parent ${att.parentSkin}/${att.parent} missing`);
      }
      if (parent.parent && !done.has(parent)) continue;
      Object.assign(att, {
        uvs: parent.uvs, triangles: parent.triangles, vertices: parent.vertices, weighted: parent.weighted,
        hull: parent.hull, edges: parent.edges,
      });
      done.add(att);
      pending.splice(i, 1);
    }
    if (pending.length === before) throw new Error(`Linked mesh cycle: ${pending.map((p) => p.att.name).join(', ')}`);
  }
}
