import type { Skeleton } from '../Skeleton';
import type { Slot } from '../Slot';
import { type NumberArrayLike, Utils } from '../Utils';

export abstract class Attachment {
  private static readonly empty: number[] = [];
  name: string;
  timelineAttachment?: Attachment;
  timelineSlots: number[] = Attachment.empty;

  constructor(name: string) {
    if (!name) throw new Error('name cannot be null.');
    this.name = name;
    this.timelineAttachment = this;
  }

  abstract copy(): Attachment;

  public isTimelineActive(slots: Slot[], slotIndex: number, appliedPose: boolean): boolean {
    let slot = slots[slotIndex];
    if (slot.bone.isActive()) {
      const other = (appliedPose ? slot.getAppliedPose() : slot.getPose()).getAttachment();
      if (other != null && other.timelineAttachment === this) return true;
    }
    for (let i = 0, n = this.timelineSlots.length; i < n; i++) {
      slot = slots[this.timelineSlots[i]];
      if (!slot.bone.isActive()) continue;
      const other = (appliedPose ? slot.getAppliedPose() : slot.getPose()).getAttachment();
      if (other != null && other.timelineAttachment === this) return true;
    }
    return false;
  }
}

export abstract class VertexAttachment extends Attachment {
  private static nextID = 0;
  id = VertexAttachment.nextID++;
  bones: Array<number> | null = null;
  vertices: NumberArrayLike = [];
  worldVerticesLength = 0;

  constructor(name: string) {
    super(name);
  }

  computeWorldVertices(
    skeleton: Skeleton,
    slot: Slot,
    start: number,
    count: number,
    worldVertices: NumberArrayLike,
    offset: number,
    stride: number,
  ) {
    count = offset + (count >> 1) * stride;
    const deformArray = slot.appliedPose.deform;
    let vertices = this.vertices;
    const bones = this.bones;
    if (!bones) {
      if (deformArray.length > 0) vertices = deformArray;
      const bone = slot.bone.appliedPose;
      const x = bone.worldX;
      const y = bone.worldY;
      const a = bone.a,
        b = bone.b,
        c = bone.c,
        d = bone.d;
      for (let v = start, w = offset; w < count; v += 2, w += stride) {
        const vx = vertices[v],
          vy = vertices[v + 1];
        worldVertices[w] = vx * a + vy * b + x;
        worldVertices[w + 1] = vx * c + vy * d + y;
      }
      return;
    }
    let v = 0,
      skip = 0;
    for (let i = 0; i < start; i += 2) {
      const n = bones[v];
      v += n + 1;
      skip += n;
    }
    const skeletonBones = skeleton.bones;
    if (deformArray.length === 0) {
      for (let w = offset, b = skip * 3; w < count; w += stride) {
        let wx = 0,
          wy = 0;
        let n = bones[v++];
        n += v;
        for (; v < n; v++, b += 3) {
          const bone = skeletonBones[bones[v]].appliedPose;
          const vx = vertices[b],
            vy = vertices[b + 1],
            weight = vertices[b + 2];
          wx += (vx * bone.a + vy * bone.b + bone.worldX) * weight;
          wy += (vx * bone.c + vy * bone.d + bone.worldY) * weight;
        }
        worldVertices[w] = wx;
        worldVertices[w + 1] = wy;
      }
    } else {
      const deform = deformArray;
      for (let w = offset, b = skip * 3, f = skip << 1; w < count; w += stride) {
        let wx = 0,
          wy = 0;
        let n = bones[v++];
        n += v;
        for (; v < n; v++, b += 3, f += 2) {
          const bone = skeletonBones[bones[v]].appliedPose;
          const vx = vertices[b] + deform[f],
            vy = vertices[b + 1] + deform[f + 1],
            weight = vertices[b + 2];
          wx += (vx * bone.a + vy * bone.b + bone.worldX) * weight;
          wy += (vx * bone.c + vy * bone.d + bone.worldY) * weight;
        }
        worldVertices[w] = wx;
        worldVertices[w + 1] = wy;
      }
    }
  }

  copyTo(attachment: VertexAttachment) {
    if (this.bones) {
      attachment.bones = [];
      Utils.arrayCopy(this.bones, 0, attachment.bones, 0, this.bones.length);
    } else attachment.bones = null;

    if (this.vertices) {
      attachment.vertices = Utils.newFloatArray(this.vertices.length);
      Utils.arrayCopy(this.vertices, 0, attachment.vertices, 0, this.vertices.length);
    }

    attachment.worldVerticesLength = this.worldVerticesLength;
    attachment.timelineAttachment = this.timelineAttachment;
    attachment.timelineSlots = this.timelineSlots;
  }
}
