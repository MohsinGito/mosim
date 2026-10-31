export type Color = [number, number, number, number];
export type Inherit = 'normal' | 'onlyTranslation' | 'noRotationOrReflection' | 'noScale' | 'noScaleOrReflection';
export type BlendMode = 'normal' | 'additive' | 'multiply' | 'screen';
/** File keys this model doesn't edit, written back unchanged. */
export type Extra = Record<string, unknown>;

export interface BoneData {
  name: string;
  parent: number;
  length: number;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  shearY: number;
  inherit: Inherit;
  color?: string;
  skin: boolean;
  extra?: Extra;
}

export interface SlotData {
  name: string;
  bone: number;
  color: Color;
  dark: Color | null;
  attachment: string | null;
  blend: BlendMode;
  extra?: Extra;
}

export interface RegionAttachment {
  type: 'region';
  name: string;
  path: string;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  color: Color;
  extra?: Extra;
}

/** `vertices` keeps the file layout: x,y pairs, or per vertex `count, (bone, x, y, weight) * count` when weighted. */
export interface MeshAttachment {
  type: 'mesh';
  name: string;
  path: string;
  uvs: number[];
  triangles: number[];
  vertices: number[];
  weighted: boolean;
  hull: number;
  edges?: number[];
  width: number;
  height: number;
  color: Color;
  /** Linked meshes share the parent's geometry (and deform keys when `deformFrom` is set). */
  parent?: string;
  parentSkin?: string;
  /** Slot holding the parent, when it isn't this attachment's slot (4.3). */
  parentSlot?: number;
  deformFrom?: string;
  extra?: Extra;
}

export interface ClippingAttachment {
  type: 'clipping';
  name: string;
  end: number;
  vertices: number[];
  weighted: boolean;
  color: Color;
  extra?: Extra;
}

export interface BoundingBoxAttachment {
  type: 'boundingbox';
  name: string;
  vertices: number[];
  weighted: boolean;
  extra?: Extra;
}

export interface PointAttachment {
  type: 'point';
  name: string;
  x: number;
  y: number;
  rotation: number;
  extra?: Extra;
}

/** Kept so files round-trip; not drawn. */
export interface PathAttachment {
  type: 'path';
  name: string;
  raw: Record<string, unknown>;
}

export type Attachment = RegionAttachment | MeshAttachment | ClippingAttachment | BoundingBoxAttachment | PointAttachment | PathAttachment;

export interface Skin {
  name: string;
  /** slot index -> attachment name -> attachment */
  attachments: Map<number, Map<string, Attachment>>;
  bones: number[];
  constraints: string[];
}

export interface IkData {
  name: string;
  order: number;
  bones: number[];
  target: number;
  mix: number;
  softness: number;
  bendPositive: boolean;
  compress: boolean;
  stretch: boolean;
  uniform: boolean;
  skin: boolean;
  extra?: Extra;
}

export interface TransformData {
  name: string;
  order: number;
  bones: number[];
  /** The source bone (4.3 `source`, 4.2 `target`). */
  target: number;
  rotation: number;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  shearY: number;
  mixRotate: number;
  mixX: number;
  mixY: number;
  mixScaleX: number;
  mixScaleY: number;
  mixShearY: number;
  /** 4.3 `localSource` + `localTarget` (4.2 `local`). */
  local: boolean;
  /** 4.3 `additive` (4.2 `relative`). */
  relative: boolean;
  skin: boolean;
  /** 4.3 from/to property map; null = each property drives itself (4.2 behaviour). */
  properties: Extra | null;
  extra?: Extra;
}

export interface PhysicsData {
  name: string;
  order: number;
  bone: number;
  x: number;
  y: number;
  rotate: number;
  scaleX: number;
  shearX: number;
  limit: number;
  step: number;
  inertia: number;
  strength: number;
  damping: number;
  mass: number;
  wind: number;
  gravity: number;
  mix: number;
  skin: boolean;
  extra?: Extra;
}

/** Path constraints and sliders, kept as the file has them. */
export interface RawConstraint {
  type: 'path' | 'slider';
  name: string;
  order: number;
  raw: Extra;
}

export interface EventData {
  name: string;
  int: number;
  float: number;
  string: string;
  audio: string;
  volume: number;
  balance: number;
}

/** 'linear', 'stepped', or bezier control points per value: [cx1, cy1, cx2, cy2] in absolute time/value. */
export type Curve = 'linear' | 'stepped' | number[];

export type CurveKind =
  | 'rotate' | 'translate' | 'translatex' | 'translatey' | 'scale' | 'scalex' | 'scaley'
  | 'shear' | 'shearx' | 'sheary' | 'rgba' | 'rgb' | 'alpha'
  | 'ik' | 'transform'
  | 'inertia' | 'strength' | 'damping' | 'mass' | 'wind' | 'gravity' | 'mix';

export interface CurveTimeline {
  kind: CurveKind;
  /** bone, slot or constraint index; -1 for "every physics constraint" */
  target: number;
  times: number[];
  /** `stride` values per frame */
  values: number[];
  stride: number;
  curves: Curve[];
  /** ik only: per frame bend/compress/stretch */
  flags?: { bendPositive: boolean; compress: boolean; stretch: boolean }[];
}

export interface DeformTimeline {
  kind: 'deform';
  skin: string;
  slot: number;
  attachment: string;
  times: number[];
  /** full-length vertex offsets per frame */
  frames: Float32Array[];
  curves: Curve[];
}

export interface AttachmentTimeline {
  kind: 'attachment';
  slot: number;
  times: number[];
  names: (string | null)[];
}

export interface DrawOrderTimeline {
  kind: 'drawOrder';
  times: number[];
  /** slot indices in draw order, or null for setup order */
  orders: (number[] | null)[];
}

export interface EventKey {
  time: number;
  data: EventData;
  int: number;
  float: number;
  string: string;
  volume: number;
  balance: number;
}

export interface EventTimeline {
  kind: 'event';
  events: EventKey[];
}

export interface PhysicsResetTimeline {
  kind: 'physicsReset';
  target: number;
  times: number[];
}

/** A timeline this model doesn't edit (inherit, sequence, rgba2, path, slider...), written back at `path`. */
export interface RawTimeline {
  kind: 'raw';
  path: string[];
  times: number[];
  frames: Extra[];
}

export type Timeline = RawTimeline | CurveTimeline | DeformTimeline | AttachmentTimeline | DrawOrderTimeline | EventTimeline | PhysicsResetTimeline;

export interface Animation {
  name: string;
  duration: number;
  timelines: Timeline[];
}

export interface SkeletonData {
  name: string;
  version: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fps: number;
  images: string;
  bones: BoneData[];
  slots: SlotData[];
  skins: Skin[];
  ik: IkData[];
  transform: TransformData[];
  physics: PhysicsData[];
  /** Path constraints and sliders. */
  otherConstraints: RawConstraint[];
  events: EventData[];
  animations: Animation[];
  /** Top-level keys this model doesn't know, written back unchanged. */
  extra: Record<string, unknown>;
}

export const WHITE: Color = [1, 1, 1, 1];

export function findBone(data: SkeletonData, name: string): number {
  return data.bones.findIndex((b) => b.name === name);
}

export function findSlot(data: SkeletonData, name: string): number {
  return data.slots.findIndex((s) => s.name === name);
}

export function findAnimation(data: SkeletonData, name: string): Animation | undefined {
  return data.animations.find((a) => a.name === name);
}
