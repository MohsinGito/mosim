import type { Attachment, VertexAttachment } from '../attachments/Attachment';
import type { MeshAttachment } from '../attachments/MeshAttachment';
import { Sequence } from '../attachments/Sequence';
import { SkeletonData } from '../SkeletonData';
import { Skin } from '../Skin';
import { Utils } from '../Utils';
import type { SkeletonJson } from '../SkeletonJson';
import { getValue } from './timelines';

export function readJsonAttachment(
  json: SkeletonJson,
  map: any,
  skin: Skin,
  slotIndex: number,
  placeholder: string,
  skeletonData: SkeletonData,
): Attachment | null {
  const scale = json.scale;
  const name = getValue(map, 'name', placeholder);

  switch (getValue(map, 'type', 'region')) {
    case 'region': {
      const path = getValue(map, 'path', name);
      const sequence = readJsonSequence(getValue(map, 'sequence', null));
      const region = json.attachmentLoader.newRegionAttachment(skin, placeholder, name, path, sequence);
      if (!region) return null;
      region.path = path;
      region.x = getValue(map, 'x', 0) * scale;
      region.y = getValue(map, 'y', 0) * scale;
      region.scaleX = getValue(map, 'scaleX', 1);
      region.scaleY = getValue(map, 'scaleY', 1);
      region.rotation = getValue(map, 'rotation', 0);
      region.width = map.width * scale;
      region.height = map.height * scale;

      const color: string = getValue(map, 'color', null);
      if (color) region.color.setFromString(color);

      region.updateSequence();
      return region;
    }
    case 'boundingbox': {
      const box = json.attachmentLoader.newBoundingBoxAttachment(skin, placeholder, name);
      if (!box) return null;
      readJsonVertices(json, map, box, map.vertexCount << 1);
      const color: string = getValue(map, 'color', null);
      if (color) box.color.setFromString(color);
      return box;
    }
    case 'mesh':
    case 'linkedmesh': {
      const path = getValue(map, 'path', name);
      const sequence = readJsonSequence(getValue(map, 'sequence', null));
      const mesh = json.attachmentLoader.newMeshAttachment(skin, placeholder, name, path, sequence);
      if (!mesh) return null;
      mesh.path = path;

      const color = getValue(map, 'color', null);
      if (color) mesh.color.setFromString(color);

      mesh.width = getValue(map, 'width', 0) * scale;
      mesh.height = getValue(map, 'height', 0) * scale;

      const source: string = getValue(map, 'source', null);
      if (source) {
        let sourceIndex = slotIndex;
        const slot = getValue(map, 'slot', null);
        if (slot) {
          const sourceSlot = skeletonData.findSlot(slot);
          if (!sourceSlot) throw new Error(`Source mesh slot not found: ${slot}`);
          sourceIndex = sourceSlot.index;
        }
        json.linkedMeshes.push(
          new LinkedMesh(
            mesh,
            getValue(map, 'skin', null),
            slotIndex,
            sourceIndex,
            source,
            getValue(map, 'timelines', true),
          ),
        );
        return mesh;
      }

      const uvs: Array<number> = map.uvs;
      readJsonVertices(json, map, mesh, uvs.length);
      mesh.triangles = map.triangles;
      mesh.regionUVs = uvs;

      mesh.edges = getValue(map, 'edges', null);
      mesh.hullLength = getValue(map, 'hull', 0) * 2;
      mesh.updateSequence();
      return mesh;
    }
    case 'path': {
      const path = json.attachmentLoader.newPathAttachment(skin, placeholder, name);
      if (!path) return null;
      path.closed = getValue(map, 'closed', false);
      path.constantSpeed = getValue(map, 'constantSpeed', true);

      const vertexCount = map.vertexCount;
      readJsonVertices(json, map, path, vertexCount << 1);

      const lengths: Array<number> = Utils.newArray(vertexCount / 3, 0);
      for (let i = 0; i < map.lengths.length; i++) lengths[i] = map.lengths[i] * scale;
      path.lengths = lengths;

      const color: string = getValue(map, 'color', null);
      if (color) path.color.setFromString(color);
      return path;
    }
    case 'point': {
      const point = json.attachmentLoader.newPointAttachment(skin, placeholder, name);
      if (!point) return null;
      point.x = getValue(map, 'x', 0) * scale;
      point.y = getValue(map, 'y', 0) * scale;
      point.rotation = getValue(map, 'rotation', 0);

      const color = getValue(map, 'color', null);
      if (color) point.color.setFromString(color);
      return point;
    }
    case 'clipping': {
      const clip = json.attachmentLoader.newClippingAttachment(skin, placeholder, name);
      if (!clip) return null;

      const end = getValue(map, 'end', null);
      if (end) clip.endSlot = skeletonData.findSlot(end);

      clip.convex = getValue(map, 'convex', false);
      clip.inverse = getValue(map, 'inverse', false);

      const vertexCount = map.vertexCount;
      readJsonVertices(json, map, clip, vertexCount << 1);

      const color: string = getValue(map, 'color', null);
      if (color) clip.color.setFromString(color);
      return clip;
    }
  }
  return null;
}

export function readJsonSequence(map: object) {
  if (map == null) return new Sequence(1, false);
  const sequence = new Sequence(getValue(map, 'count', 0), true);
  sequence.start = getValue(map, 'start', 1);
  sequence.digits = getValue(map, 'digits', 0);
  sequence.setupIndex = getValue(map, 'setup', 0);
  return sequence;
}

export function readJsonVertices(json: SkeletonJson, map: any, attachment: VertexAttachment, verticesLength: number) {
  const scale = json.scale;
  attachment.worldVerticesLength = verticesLength;
  const vertices: Array<number> = map.vertices;
  if (verticesLength === vertices.length) {
    const scaledVertices = Utils.toFloatArray(vertices);
    if (scale !== 1) {
      for (let i = 0, n = vertices.length; i < n; i++) scaledVertices[i] *= scale;
    }
    attachment.vertices = scaledVertices;
    return;
  }
  const weights: number[] = [];
  const bones: number[] = [];
  for (let i = 0, n = vertices.length; i < n;) {
    const boneCount = vertices[i++];
    bones.push(boneCount);
    for (let nn = i + boneCount * 4; i < nn; i += 4) {
      bones.push(vertices[i]);
      weights.push(vertices[i + 1] * scale);
      weights.push(vertices[i + 2] * scale);
      weights.push(vertices[i + 3]);
    }
  }
  attachment.bones = bones;
  attachment.vertices = Utils.toFloatArray(weights);
}

export class LinkedMesh {
  source: string;
  skin: string;
  slotIndex: number;
  sourceIndex: number;
  mesh: MeshAttachment;
  inheritTimelines: boolean;

  constructor(
    mesh: MeshAttachment,
    skin: string,
    slotIndex: number,
    sourceIndex: number,
    source: string,
    inheritTimelines: boolean,
  ) {
    this.mesh = mesh;
    this.skin = skin;
    this.slotIndex = slotIndex;
    this.sourceIndex = sourceIndex;
    this.source = source;
    this.inheritTimelines = inheritTimelines;
  }
}
