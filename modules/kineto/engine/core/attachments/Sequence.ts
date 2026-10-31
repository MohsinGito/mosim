import type { SlotPose } from '../SlotPose';
import type { TextureRegion } from '../Texture';
import { type NumberArrayLike, Utils } from '../Utils';
import type { HasSequence } from './HasSequence';
import { MeshAttachment } from './MeshAttachment';
import { RegionAttachment } from './RegionAttachment';

export class Sequence {
  private static _nextID = 0;
  id = Sequence.nextID();
  regions: Array<TextureRegion | null>;
  readonly pathSuffix: boolean;
  uvs?: NumberArrayLike[];
  offsets?: number[][];
  start = 0;
  digits = 0;
  setupIndex = 0;

  constructor(count: number, pathSuffix: boolean) {
    this.regions = new Array<TextureRegion>(count);
    this.pathSuffix = pathSuffix;
  }

  copy(): Sequence {
    const regionCount = this.regions.length;
    const copy = new Sequence(regionCount, this.pathSuffix);
    Utils.arrayCopy(this.regions, 0, copy.regions, 0, regionCount);
    copy.start = this.start;
    copy.digits = this.digits;
    copy.setupIndex = this.setupIndex;

    if (this.uvs != null) {
      const length = this.uvs[0].length;
      copy.uvs = [];
      for (let i = 0; i < regionCount; i++) {
        copy.uvs[i] = Utils.newFloatArray(length);
        Utils.arrayCopy(this.uvs[i], 0, copy.uvs[i], 0, length);
      }
    }
    if (this.offsets != null) {
      copy.offsets = [];
      for (let i = 0; i < regionCount; i++) {
        copy.offsets[i] = [];
        Utils.arrayCopy(this.offsets[i], 0, copy.offsets[i], 0, 8);
      }
    }

    return copy;
  }

  public update(attachment: HasSequence) {
    const regionCount = this.regions.length;
    if (attachment instanceof RegionAttachment) {
      this.uvs = [];
      this.offsets = [];
      for (let i = 0; i < regionCount; i++) {
        this.uvs[i] = Utils.newFloatArray(8);
        this.offsets[i] = [];
        RegionAttachment.computeUVs(
          this.regions[i],
          attachment.x,
          attachment.y,
          attachment.scaleX,
          attachment.scaleY,
          attachment.rotation,
          attachment.width,
          attachment.height,
          this.offsets[i],
          this.uvs[i],
        );
      }
    } else if (attachment instanceof MeshAttachment) {
      const regionUVs = attachment.regionUVs;
      this.uvs = [];
      this.offsets = undefined;
      for (let i = 0; i < regionCount; i++) {
        this.uvs[i] = Utils.newFloatArray(regionUVs.length);
        MeshAttachment.computeUVs(this.regions[i], regionUVs, this.uvs[i]);
      }
    }
  }

  resolveIndex(pose: SlotPose): number {
    let index = pose.sequenceIndex;
    if (index === -1) index = this.setupIndex;
    if (index >= this.regions.length) index = this.regions.length - 1;
    return index;
  }

  getUVs(index: number): Float32Array {
    return this.uvs![index] as Float32Array;
  }

  hasPathSuffix(): boolean {
    return this.pathSuffix;
  }

  getPath(basePath: string, index: number): string {
    if (!this.pathSuffix) return basePath;
    let result = basePath;
    const frame = (this.start + index).toString();
    for (let i = this.digits - frame.length; i > 0; i--) result += '0';
    result += frame;
    return result;
  }

  private static nextID(): number {
    return Sequence._nextID++;
  }
}

export enum SequenceMode {
  hold = 0,
  once = 1,
  loop = 2,
  pingpong = 3,
  onceReverse = 4,
  loopReverse = 5,
  pingpongReverse = 6,
}

export const SequenceModeValues = [
  SequenceMode.hold,
  SequenceMode.once,
  SequenceMode.loop,
  SequenceMode.pingpong,
  SequenceMode.onceReverse,
  SequenceMode.loopReverse,
  SequenceMode.pingpongReverse,
];
