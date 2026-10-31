import type { Skeleton } from '../Skeleton';
import type { SlotPose } from '../SlotPose';
import type { Event } from './Event';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { type SlotTimeline, Timeline } from './Timeline';

/** Changes {@link SlotPose.attachment}. */
export class AttachmentTimeline extends Timeline implements SlotTimeline {
  readonly slotIndex: number;
  /** The attachment name for each frame. May contain null values to clear the attachment. */
  attachmentNames: Array<string | null>;

  constructor(frameCount: number, slotIndex: number) {
    super(frameCount, `${Property.attachment}|${slotIndex}`);
    this.slotIndex = slotIndex;
    this.attachmentNames = new Array<string | null>(frameCount);
    this.instant = true;
  }

  getFrameCount() {
    return this.frames.length;
  }

  /** Sets the time and attachment name for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, attachmentName: string | null) {
    this.frames[frame] = time;
    this.attachmentNames[frame] = attachmentName;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    _alpha: number,
    from: MixFrom,
    _add: boolean,
    out: boolean,
    appliedPose: boolean,
  ) {
    const slot = skeleton.slots[this.slotIndex];
    if (!slot.bone.active) return;
    const pose = appliedPose ? slot.appliedPose : slot.pose;

    if (out || time < this.frames[0]) {
      if (from !== MixFrom.current) this.setAttachment(skeleton, pose, slot.data.attachmentName);
    } else this.setAttachment(skeleton, pose, this.attachmentNames[Timeline.search(this.frames, time)]);
  }

  setAttachment(skeleton: Skeleton, pose: SlotPose, attachmentName: string | null) {
    pose.setAttachment(attachmentName == null ? null : skeleton.getAttachment(this.slotIndex, attachmentName));
  }
}
