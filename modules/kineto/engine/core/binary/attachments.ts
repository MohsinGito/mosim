import type { Attachment } from '../attachments/Attachment';
import type { MeshAttachment } from '../attachments/MeshAttachment';
import { Sequence } from '../attachments/Sequence';
import { SkeletonData } from '../SkeletonData';
import { Skin } from '../Skin';
import { Utils } from '../Utils';
import { Color } from '../Color';
import type { SkeletonBinary } from '../SkeletonBinary';
import type { BinaryInput } from './BinaryInput';

export function readBinarySkin(
  binary: SkeletonBinary,
  input: BinaryInput,
  skeletonData: SkeletonData,
  defaultSkin: boolean,
  nonessential: boolean,
): Skin | null {
  let skin = null;
  let slotCount = 0;

  if (defaultSkin) {
    slotCount = input.readInt(true);
    if (slotCount === 0) return null;
    skin = new Skin('default');
  } else {
    const skinName = input.readString();
    if (!skinName) throw new Error('Skin name must not be null.');
    skin = new Skin(skinName);

    if (nonessential) Color.rgba8888ToColor(skin.color, input.readInt32());

    let n = input.readInt(true);
    let from: object[] = skeletonData.bones,
      to: object[] = skin.bones;
    for (let i = 0; i < n; i++) to[i] = from[input.readInt(true)];

    n = input.readInt(true);
    from = skeletonData.constraints;
    to = skin.constraints;
    for (let i = 0; i < n; i++) to[i] = from[input.readInt(true)];

    slotCount = input.readInt(true);
  }

  for (let i = 0; i < slotCount; i++) {
    const slotIndex = input.readInt(true);
    for (let ii = 0, nn = input.readInt(true); ii < nn; ii++) {
      const placeholder = input.readStringRef();
      if (!placeholder) throw new Error('Attachment name must not be null');
      const attachment = readAttachment(binary, input, skeletonData, skin, slotIndex, placeholder, nonessential);
      if (attachment) skin.setAttachment(slotIndex, placeholder, attachment);
    }
  }
  return skin;
}

function readAttachment(
  binary: SkeletonBinary,
  input: BinaryInput,
  skeletonData: SkeletonData,
  skin: Skin,
  slotIndex: number,
  placeholder: string,
  nonessential: boolean,
): Attachment | null {
  const scale = binary.scale;

  const flags = input.readByte();
  const name = (flags & 8) !== 0 ? input.readStringRef() : placeholder;
  if (!name) throw new Error('Attachment name must not be null');
  switch ((flags & 0b111) as AttachmentType) {
    case AttachmentType.Region: {
      let path = (flags & 16) !== 0 ? input.readStringRef() : null;
      const color = (flags & 32) !== 0 ? input.readInt32() : 0xffffffff;
      const sequence = readSequence(input, (flags & 64) !== 0);
      const rotation = (flags & 128) !== 0 ? input.readFloat() : 0;
      const x = input.readFloat();
      const y = input.readFloat();
      const scaleX = input.readFloat();
      const scaleY = input.readFloat();
      const width = input.readFloat();
      const height = input.readFloat();

      if (!path) path = name;
      const region = binary.attachmentLoader.newRegionAttachment(skin, placeholder, name, path, sequence);
      if (!region) return null;
      region.path = path;
      region.x = x * scale;
      region.y = y * scale;
      region.scaleX = scaleX;
      region.scaleY = scaleY;
      region.rotation = rotation;
      region.width = width * scale;
      region.height = height * scale;
      Color.rgba8888ToColor(region.color, color);
      region.updateSequence();
      return region;
    }
    case AttachmentType.BoundingBox: {
      const vertices = readVertices(binary, input, (flags & 16) !== 0);
      const color = nonessential ? input.readInt32() : 0;

      const box = binary.attachmentLoader.newBoundingBoxAttachment(skin, placeholder, name);
      if (!box) return null;
      box.worldVerticesLength = vertices.length;
      box.vertices = vertices.vertices;
      box.bones = vertices.bones;
      if (nonessential) Color.rgba8888ToColor(box.color, color);
      return box;
    }
    case AttachmentType.Mesh: {
      let path = (flags & 16) !== 0 ? input.readStringRef() : name;
      const color = (flags & 32) !== 0 ? input.readInt32() : 0xffffffff;
      const sequence = readSequence(input, (flags & 64) !== 0);
      const hullLength = input.readInt(true);
      const vertices = readVertices(binary, input, (flags & 128) !== 0);
      const uvs = readFloatArray(input, vertices.length, 1);
      const triangles = readShortArray(input, (vertices.length - hullLength - 2) * 3);

      const slotCount = input.readInt(true);
      let timelineSlots = null;
      if (slotCount > 0) {
        timelineSlots = [];
        for (let i = 0; i < slotCount; i++) timelineSlots[i] = input.readInt(true);
      }

      let edges: number[] = [];
      let width = 0,
        height = 0;
      if (nonessential) {
        edges = readShortArray(input, input.readInt(true));
        width = input.readFloat();
        height = input.readFloat();
      }

      if (!path) path = name;
      const mesh = binary.attachmentLoader.newMeshAttachment(skin, placeholder, name, path, sequence);
      if (!mesh) return null;
      mesh.path = path;
      Color.rgba8888ToColor(mesh.color, color);
      mesh.hullLength = hullLength << 1;
      mesh.bones = vertices.bones;
      mesh.vertices = vertices.vertices;
      mesh.worldVerticesLength = vertices.length;
      mesh.regionUVs = uvs;
      mesh.triangles = triangles;
      if (timelineSlots) mesh.timelineSlots = timelineSlots;
      if (nonessential) {
        mesh.edges = edges;
        mesh.width = width * scale;
        mesh.height = height * scale;
      }
      mesh.updateSequence();
      return mesh;
    }
    case AttachmentType.LinkedMesh: {
      const path = (flags & 16) !== 0 ? input.readStringRef() : name;
      if (path == null) throw new Error('Path of linked mesh must not be null');
      const color = (flags & 32) !== 0 ? input.readInt32() : 0xffffffff;
      const sequence = readSequence(input, (flags & 64) !== 0);
      const inheritTimelines = (flags & 128) !== 0;
      const sourceIndex = input.readInt(true);
      const skinIndex = input.readInt(true);
      const source = input.readStringRef();
      let width = 0,
        height = 0;
      if (nonessential) {
        width = input.readFloat();
        height = input.readFloat();
      }

      const mesh = binary.attachmentLoader.newMeshAttachment(skin, placeholder, name, path, sequence);
      if (!mesh) return null;
      mesh.path = path;
      Color.rgba8888ToColor(mesh.color, color);
      if (nonessential) {
        mesh.width = width * scale;
        mesh.height = height * scale;
      }
      binary.linkedMeshes.push(new LinkedMesh(mesh, skinIndex, slotIndex, sourceIndex, source, inheritTimelines));
      return mesh;
    }
    case AttachmentType.Path: {
      const closed = (flags & 16) !== 0;
      const constantSpeed = (flags & 32) !== 0;
      const vertices = readVertices(binary, input, (flags & 64) !== 0);

      const lengths = readFloatArray(input, vertices.length / 6, scale);
      const color = nonessential ? input.readInt32() : 0;

      const path = binary.attachmentLoader.newPathAttachment(skin, placeholder, name);
      if (!path) return null;
      path.closed = closed;
      path.constantSpeed = constantSpeed;
      path.worldVerticesLength = vertices.length;
      path.vertices = vertices.vertices;
      path.bones = vertices.bones;
      path.lengths = lengths;
      if (nonessential) Color.rgba8888ToColor(path.color, color);
      return path;
    }
    case AttachmentType.Point: {
      const rotation = input.readFloat();
      const x = input.readFloat();
      const y = input.readFloat();
      const color = nonessential ? input.readInt32() : 0;

      const point = binary.attachmentLoader.newPointAttachment(skin, placeholder, name);
      if (!point) return null;
      point.x = x * scale;
      point.y = y * scale;
      point.rotation = rotation;
      if (nonessential) Color.rgba8888ToColor(point.color, color);
      return point;
    }
    case AttachmentType.Clipping: {
      const endSlotIndex = input.readInt(true);
      const vertices = readVertices(binary, input, (flags & 16) !== 0);
      const color = nonessential ? input.readInt32() : 0;

      const clip = binary.attachmentLoader.newClippingAttachment(skin, placeholder, name);
      if (!clip) return null;
      clip.endSlot = skeletonData.slots[endSlotIndex];
      clip.convex = (flags & 32) !== 0;
      clip.inverse = (flags & 64) !== 0;
      clip.worldVerticesLength = vertices.length;
      clip.vertices = vertices.vertices;
      clip.bones = vertices.bones;
      if (nonessential) Color.rgba8888ToColor(clip.color, color);
      return clip;
    }
  }
}

function readSequence(input: BinaryInput, hasPathSuffix: boolean) {
  if (!hasPathSuffix) return new Sequence(1, false);
  const sequence = new Sequence(input.readInt(true), true);
  sequence.start = input.readInt(true);
  sequence.digits = input.readInt(true);
  sequence.setupIndex = input.readInt(true);
  return sequence;
}

function readVertices(binary: SkeletonBinary, input: BinaryInput, weighted: boolean): Vertices {
  const scale = binary.scale;
  const vertexCount = input.readInt(true);
  const length = vertexCount << 1;

  if (!weighted) return new Vertices(null, readFloatArray(input, length, scale), length);

  const n = input.readInt(true);
  const bones: number[] = [];
  const weights: number[] = [];
  for (let b = 0, w = 0; b < n;) {
    const boneCount = input.readInt(true);
    bones[b++] = boneCount;
    for (let ii = 0; ii < boneCount; ii++, w += 3) {
      bones[b++] = input.readInt(true);
      weights[w] = input.readFloat() * scale;
      weights[w + 1] = input.readFloat() * scale;
      weights[w + 2] = input.readFloat();
    }
  }
  return new Vertices(bones, Utils.toFloatArray(weights), length);
}

function readFloatArray(input: BinaryInput, n: number, scale: number): number[] {
  const array: number[] = [];
  if (scale === 1) {
    for (let i = 0; i < n; i++) array[i] = input.readFloat();
  } else {
    for (let i = 0; i < n; i++) array[i] = input.readFloat() * scale;
  }
  return array;
}

function readShortArray(input: BinaryInput, n: number): number[] {
  const array: number[] = [];
  for (let i = 0; i < n; i++) array[i] = input.readInt(true);
  return array;
}

export class LinkedMesh {
  source: string | null;
  skinIndex: number;
  slotIndex: number;
  sourceIndex: number;
  mesh: MeshAttachment;
  inheritTimelines: boolean;

  constructor(
    mesh: MeshAttachment,
    skinIndex: number,
    slotIndex: number,
    sourceIndex: number,
    source: string | null,
    inheritTimelines: boolean,
  ) {
    this.mesh = mesh;
    this.skinIndex = skinIndex;
    this.slotIndex = slotIndex;
    this.sourceIndex = sourceIndex;
    this.source = source;
    this.inheritTimelines = inheritTimelines;
  }
}

class Vertices {
  constructor(
    public bones: Array<number> | null = null,
    public vertices: Array<number> | Float32Array,
    public length: number = 0,
  ) {}
}

enum AttachmentType {
  Region,
  BoundingBox,
  Mesh,
  LinkedMesh,
  Path,
  Point,
  Clipping,
}
