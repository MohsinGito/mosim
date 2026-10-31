import type { Bone } from './Bone';
import { Posed } from './Posed';
import type { Skeleton } from './Skeleton';
import type { SlotData } from './SlotData';
import { SlotPose } from './SlotPose';
import { Color } from './Color';

export class Slot extends Posed<SlotData, SlotPose> {
  readonly skeleton: Skeleton;
  bone: Bone;
  attachmentState: number = 0;

  constructor(data: SlotData, skeleton: Skeleton) {
    super(data, new SlotPose(), new SlotPose());
    if (!skeleton) throw new Error('skeleton cannot be null.');
    this.skeleton = skeleton;
    this.bone = skeleton.bones[data.boneData.index];
    if (data.setupPose.darkColor != null) {
      this.pose.darkColor = new Color();
      this.constrainedPose.darkColor = new Color();
    }
    this.setupPose();
  }

  public copy(slot: Slot, bone: Bone, skeleton: Skeleton) {
    const copy = new Slot(slot.data, skeleton);
    copy.bone = bone;
    copy.pose.set(slot.pose);
    return copy;
  }

  setupPose() {
    this.pose.color.setFromColor(this.data.setupPose.color);

    if (this.pose.darkColor) this.pose.darkColor.setFromColor(this.data.setupPose.darkColor!);
    this.pose.sequenceIndex = this.data.setupPose.sequenceIndex;
    if (!this.data.attachmentName) this.pose.setAttachment(null);
    else {
      this.pose.attachment = null;
      this.pose.setAttachment(this.skeleton.getAttachment(this.data.index, this.data.attachmentName));
    }
  }
}
