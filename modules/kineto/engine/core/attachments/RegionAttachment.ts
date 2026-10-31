import type { SlotPose } from '../SlotPose';
import type { Slot } from '../Slot';
import type { TextureRegion } from '../Texture';
import { type NumberArrayLike } from '../Utils';
import { Color } from '../Color';
import { MathUtils } from '../MathUtils';
import { Attachment } from './Attachment';
import type { HasSequence } from './HasSequence';
import type { Sequence } from './Sequence';

export class RegionAttachment extends Attachment implements HasSequence {
  readonly sequence: Sequence;
  x = 0;
  y = 0;
  scaleX = 1;
  scaleY = 1;
  rotation = 0;
  width = 0;
  height = 0;
  path?: string;
  color = new Color(1, 1, 1, 1);
  tempColor = new Color(1, 1, 1, 1);

  constructor(name: string, sequence: Sequence) {
    super(name);
    this.sequence = sequence;
  }

  copy(): Attachment {
    const copy = new RegionAttachment(this.name, this.sequence.copy());
    copy.path = this.path;
    copy.x = this.x;
    copy.y = this.y;
    copy.scaleX = this.scaleX;
    copy.scaleY = this.scaleY;
    copy.rotation = this.rotation;
    copy.width = this.width;
    copy.height = this.height;
    copy.color.setFromColor(this.color);
    return copy;
  }

  computeWorldVertices(
    slot: Slot,
    vertexOffsets: NumberArrayLike,
    worldVertices: NumberArrayLike,
    offset: number,
    stride: number,
  ) {
    const bone = slot.bone.appliedPose;
    const x = bone.worldX,
      y = bone.worldY;
    const a = bone.a,
      b = bone.b,
      c = bone.c,
      d = bone.d;

    let offsetX = vertexOffsets[0];
    let offsetY = vertexOffsets[1];
    worldVertices[offset] = offsetX * a + offsetY * b + x;
    worldVertices[offset + 1] = offsetX * c + offsetY * d + y;
    offset += stride;

    offsetX = vertexOffsets[2];
    offsetY = vertexOffsets[3];
    worldVertices[offset] = offsetX * a + offsetY * b + x;
    worldVertices[offset + 1] = offsetX * c + offsetY * d + y;
    offset += stride;

    offsetX = vertexOffsets[4];
    offsetY = vertexOffsets[5];
    worldVertices[offset] = offsetX * a + offsetY * b + x;
    worldVertices[offset + 1] = offsetX * c + offsetY * d + y;
    offset += stride;

    offsetX = vertexOffsets[6];
    offsetY = vertexOffsets[7];
    worldVertices[offset] = offsetX * a + offsetY * b + x;
    worldVertices[offset + 1] = offsetX * c + offsetY * d + y;
  }

  getOffsets(pose: SlotPose): number[] {
    return this.sequence.offsets![this.sequence.resolveIndex(pose)];
  }

  updateSequence() {
    this.sequence.update(this);
  }

  static computeUVs(
    region: TextureRegion | null,
    x: number,
    y: number,
    scaleX: number,
    scaleY: number,
    rotation: number,
    width: number,
    height: number,
    offset: number[],
    uvs: NumberArrayLike,
  ): void {
    if (!region) throw new Error('Region not set.');
    const regionScaleX = (width / region.originalWidth) * scaleX;
    const regionScaleY = (height / region.originalHeight) * scaleY;
    const localX = (-width / 2) * scaleX + region.offsetX * regionScaleX;
    const localY = (-height / 2) * scaleY + region.offsetY * regionScaleY;
    const localX2 = localX + region.width * regionScaleX;
    const localY2 = localY + region.height * regionScaleY;
    const radians = rotation * MathUtils.degRad;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const localXCos = localX * cos + x;
    const localXSin = localX * sin;
    const localYCos = localY * cos + y;
    const localYSin = localY * sin;
    const localX2Cos = localX2 * cos + x;
    const localX2Sin = localX2 * sin;
    const localY2Cos = localY2 * cos + y;
    const localY2Sin = localY2 * sin;
    offset[0] = localXCos - localYSin;
    offset[1] = localYCos + localXSin;
    offset[2] = localXCos - localY2Sin;
    offset[3] = localY2Cos + localXSin;
    offset[4] = localX2Cos - localY2Sin;
    offset[5] = localY2Cos + localX2Sin;
    offset[6] = localX2Cos - localYSin;
    offset[7] = localYCos + localX2Sin;

    if (region == null) {
      uvs[0] = 0;
      uvs[1] = 0;
      uvs[2] = 0;
      uvs[3] = 1;
      uvs[4] = 1;
      uvs[5] = 1;
      uvs[6] = 1;
      uvs[7] = 0;
    } else {
      uvs[1] = region.v2;
      uvs[2] = region.u;
      uvs[5] = region.v;
      uvs[6] = region.u2;
      if (region.degrees === 90) {
        uvs[0] = region.u2;
        uvs[3] = region.v2;
        uvs[4] = region.u;
        uvs[7] = region.v;
      } else {
        uvs[0] = region.u;
        uvs[3] = region.v;
        uvs[4] = region.u2;
        uvs[7] = region.v2;
      }
    }
  }

  static X1 = 0;
  static Y1 = 1;
  static C1R = 2;
  static C1G = 3;
  static C1B = 4;
  static C1A = 5;
  static U1 = 6;
  static V1 = 7;
  static X2 = 8;
  static Y2 = 9;
  static C2R = 10;
  static C2G = 11;
  static C2B = 12;
  static C2A = 13;
  static U2 = 14;
  static V2 = 15;
  static X3 = 16;
  static Y3 = 17;
  static C3R = 18;
  static C3G = 19;
  static C3B = 20;
  static C3A = 21;
  static U3 = 22;
  static V3 = 23;
  static X4 = 24;
  static Y4 = 25;
  static C4R = 26;
  static C4G = 27;
  static C4B = 28;
  static C4A = 29;
  static U4 = 30;
  static V4 = 31;
}
