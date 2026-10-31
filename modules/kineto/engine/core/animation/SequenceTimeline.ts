import type { Attachment } from '../attachments/Attachment';
import type { HasSequence } from '../attachments/HasSequence';
import { SequenceMode, SequenceModeValues } from '../attachments/Sequence';
import type { Skeleton } from '../Skeleton';
import type { Slot } from '../Slot';
import type { Event } from './Event';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { type SlotTimeline, Timeline } from './Timeline';

/** Changes {@link SlotPose.sequenceIndex} for an attachment's {@link Sequence}. */
export class SequenceTimeline extends Timeline implements SlotTimeline {
  static ENTRIES = 3;
  static MODE = 1;
  static DELAY = 2;

  readonly slotIndex: number;
  readonly attachment: Attachment;

  constructor(frameCount: number, slotIndex: number, attachment: Attachment) {
    super(frameCount, `${Property.sequence}|${slotIndex}|${(attachment as unknown as HasSequence).sequence.id}`);
    this.slotIndex = slotIndex;
    this.attachment = attachment;
    this.instant = true;
  }

  getFrameEntries() {
    return SequenceTimeline.ENTRIES;
  }

  getSlotIndex() {
    return this.slotIndex;
  }

  getAttachment() {
    return this.attachment;
  }

  /** Sets the time, mode, index, and frame time for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time Seconds between frames. */
  setFrame(frame: number, time: number, mode: SequenceMode, index: number, delay: number) {
    const frames = this.frames;
    frame *= SequenceTimeline.ENTRIES;
    frames[frame] = time;
    frames[frame + SequenceTimeline.MODE] = mode | (index << 4);
    frames[frame + SequenceTimeline.DELAY] = delay;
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
    const slots = skeleton.slots;
    if (!this.attachment.isTimelineActive(slots, this.slotIndex, appliedPose)) return;
    const timelineSlots = this.attachment.timelineSlots;

    const frames = this.frames;
    if (out || time < frames[0]) {
      if (from !== MixFrom.current) {
        this.setupPose(slots[this.slotIndex], appliedPose);
        for (let i = 0, n = timelineSlots.length; i < n; i++) this.setupPose(slots[timelineSlots[i]], appliedPose);
      }
      return;
    }

    const i = Timeline.search(frames, time, SequenceTimeline.ENTRIES);
    const before = frames[i];
    const modeAndIndex = frames[i + SequenceTimeline.MODE];
    const delay = frames[i + SequenceTimeline.DELAY];
    this.applyToSlot(slots[this.slotIndex], appliedPose, time, before, modeAndIndex, delay);
    for (let ii = 0, n = timelineSlots.length; ii < n; ii++)
      this.applyToSlot(slots[timelineSlots[ii]], appliedPose, time, before, modeAndIndex, delay);
  }

  private setupPose(slot: Slot, appliedPose: boolean) {
    if (!slot.bone.active) return;
    const pose = appliedPose ? slot.appliedPose : slot.pose;
    if (pose.attachment == null || pose.attachment.timelineAttachment !== this.attachment) return;
    pose.sequenceIndex = -1;
  }

  private applyToSlot(
    slot: Slot,
    appliedPose: boolean,
    time: number,
    before: number,
    modeAndIndex: number,
    delay: number,
  ) {
    if (!slot.bone.active) return;
    const pose = appliedPose ? slot.appliedPose : slot.pose;
    if (pose.attachment == null || pose.attachment.timelineAttachment !== this.attachment) return;

    let index = modeAndIndex >> 4;
    const count = (pose.attachment as unknown as HasSequence).sequence.regions.length;
    const mode = SequenceModeValues[modeAndIndex & 0xf];
    if (mode !== SequenceMode.hold) {
      index += ((time - before) / delay + 0.0001) | 0;
      switch (mode) {
        case SequenceMode.once:
          index = Math.min(count - 1, index);
          break;
        case SequenceMode.loop:
          index %= count;
          break;
        case SequenceMode.pingpong: {
          const n = (count << 1) - 2;
          index = n === 0 ? 0 : index % n;
          if (index >= count) index = n - index;
          break;
        }
        case SequenceMode.onceReverse:
          index = Math.max(count - 1 - index, 0);
          break;
        case SequenceMode.loopReverse:
          index = count - 1 - (index % count);
          break;
        case SequenceMode.pingpongReverse: {
          const n = (count << 1) - 2;
          index = n === 0 ? 0 : (index + count - 1) % n;
          if (index >= count) index = n - index;
        }
      }
    }
    pose.sequenceIndex = index;
  }
}
