import type { BoneData } from './BoneData';
import { BonePose } from './BonePose';
import { PosedActive } from './PosedActive';

export class Bone extends PosedActive<BoneData, BonePose> {
  parent: Bone | null = null;
  children = [] as Bone[];
  sorted = false;

  constructor(data: BoneData, parent: Bone | null) {
    super(data, new BonePose(), new BonePose());
    this.parent = parent;
    this.appliedPose.bone = this;
    this.constrainedPose.bone = this;
  }

  copy(parent: Bone | null): Bone {
    const copy = new Bone(this.data, parent);
    copy.pose.set(this.pose);
    return copy;
  }
}
