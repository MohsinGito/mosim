import type { TextureRegion } from '../Texture';
import { TextureAtlasRegion } from '../TextureAtlas';
import { type NumberArrayLike, Utils } from '../Utils';
import { Color } from '../Color';
import { VertexAttachment } from './Attachment';
import type { HasSequence } from './HasSequence';
import type { Sequence } from './Sequence';

export class MeshAttachment extends VertexAttachment implements HasSequence {
  readonly sequence: Sequence;
  regionUVs: NumberArrayLike = [];
  triangles: Array<number> = [];
  hullLength: number = 0;
  path?: string;
  color = new Color(1, 1, 1, 1);
  private sourceMesh: MeshAttachment | null = null;
  edges: Array<number> = [];
  width: number = 0;
  height: number = 0;
  tempColor = new Color(0, 0, 0, 0);

  constructor(name: string, sequence: Sequence) {
    super(name);
    this.sequence = sequence;
  }

  copy(): MeshAttachment {
    if (this.sourceMesh) return this.newLinkedMesh();

    const copy = new MeshAttachment(this.name, this.sequence.copy());
    copy.path = this.path;
    copy.color.setFromColor(this.color);

    this.copyTo(copy);
    copy.regionUVs = [];
    Utils.arrayCopy(this.regionUVs, 0, copy.regionUVs, 0, this.regionUVs.length);
    copy.triangles = [];
    Utils.arrayCopy(this.triangles, 0, copy.triangles, 0, this.triangles.length);
    copy.hullLength = this.hullLength;

    if (this.edges) {
      copy.edges = [];
      Utils.arrayCopy(this.edges, 0, copy.edges, 0, this.edges.length);
    }
    copy.width = this.width;
    copy.height = this.height;

    return copy;
  }

  updateSequence() {
    this.sequence.update(this);
  }

  getSourceMesh() {
    return this.sourceMesh;
  }

  setSourceMesh(sourceMesh: MeshAttachment | null) {
    this.sourceMesh = sourceMesh;
    if (sourceMesh) {
      this.bones = sourceMesh.bones;
      this.vertices = sourceMesh.vertices;
      this.worldVerticesLength = sourceMesh.worldVerticesLength;
      this.regionUVs = sourceMesh.regionUVs;
      this.triangles = sourceMesh.triangles;
      this.hullLength = sourceMesh.hullLength;
      this.worldVerticesLength = sourceMesh.worldVerticesLength;
      this.edges = sourceMesh.edges;
      this.width = sourceMesh.width;
      this.height = sourceMesh.height;
    }
  }

  newLinkedMesh(): MeshAttachment {
    const copy = new MeshAttachment(this.name, this.sequence.copy());
    copy.timelineAttachment = this.timelineAttachment;
    copy.path = this.path;
    copy.color.setFromColor(this.color);
    copy.setSourceMesh(this.sourceMesh ? this.sourceMesh : this);
    copy.updateSequence();
    return copy;
  }

  static computeUVs(region: TextureRegion | null, regionUVs: NumberArrayLike, uvs: NumberArrayLike): void {
    if (!region) throw new Error('Region not set.');
    const n = uvs.length;
    let u = region.u,
      v = region.v,
      width = 0,
      height = 0;
    if (region instanceof TextureAtlasRegion) {
      const page = region.page;
      const textureWidth = page.width,
        textureHeight = page.height;
      switch (region.degrees) {
        case 90:
          u -= (region.originalHeight - region.offsetY - region.height) / textureWidth;
          v -= (region.originalWidth - region.offsetX - region.width) / textureHeight;
          width = region.originalHeight / textureWidth;
          height = region.originalWidth / textureHeight;
          for (let i = 0; i < n; i += 2) {
            uvs[i] = u + regionUVs[i + 1] * width;
            uvs[i + 1] = v + (1 - regionUVs[i]) * height;
          }
          return;
        case 180:
          u -= (region.originalWidth - region.offsetX - region.width) / textureWidth;
          v -= region.offsetY / textureHeight;
          width = region.originalWidth / textureWidth;
          height = region.originalHeight / textureHeight;
          for (let i = 0; i < n; i += 2) {
            uvs[i] = u + (1 - regionUVs[i]) * width;
            uvs[i + 1] = v + (1 - regionUVs[i + 1]) * height;
          }
          return;
        case 270:
          u -= region.offsetY / textureWidth;
          v -= region.offsetX / textureHeight;
          width = region.originalHeight / textureWidth;
          height = region.originalWidth / textureHeight;
          for (let i = 0; i < n; i += 2) {
            uvs[i] = u + (1 - regionUVs[i + 1]) * width;
            uvs[i + 1] = v + regionUVs[i] * height;
          }
          return;
        default:
          u -= region.offsetX / textureWidth;
          v -= (region.originalHeight - region.offsetY - region.height) / textureHeight;
          width = region.originalWidth / textureWidth;
          height = region.originalHeight / textureHeight;
      }
    } else if (!region) {
      u = v = 0;
      width = height = 1;
    } else {
      width = region.u2 - u;
      height = region.v2 - v;
    }

    for (let i = 0; i < n; i += 2) {
      uvs[i] = u + regionUVs[i] * width;
      uvs[i + 1] = v + regionUVs[i + 1] * height;
    }
  }
}
