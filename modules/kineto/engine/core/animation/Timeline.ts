import type { Skeleton } from '../Skeleton';
import { type NumberArrayLike, Utils } from '../Utils';
import type { Event } from './Event';
import type { MixFrom } from './MixFrom';

/** The base class for all timelines. */
export abstract class Timeline {
  readonly propertyIds: string[];
  readonly frames: NumberArrayLike;
  /** True if this timeline supports being applied additively. */
  additive = false;
  /** True if this timeline sets values instantaneously and does not support interpolation between frames. */
  instant = false;

  constructor(frameCount: number, ...propertyIds: string[]) {
    this.propertyIds = propertyIds;
    this.frames = Utils.newFloatArray(frameCount * this.getFrameEntries());
  }

  getPropertyIds() {
    return this.propertyIds;
  }

  getFrameEntries(): number {
    return 1;
  }

  getFrameCount() {
    return this.frames.length / this.getFrameEntries();
  }

  getDuration(): number {
    return this.frames[this.frames.length - this.getFrameEntries()];
  }

  /** Applies this timeline to the skeleton.
   * @param events Fired events are added here. May be null to ignore fired events.
   * @param out True when mixing out, used by timelines that perform instant transitions.
   * @param appliedPose True to modify the applied pose, else the pose is modified. */
  abstract apply(
    skeleton: Skeleton,
    lastTime: number,
    time: number,
    events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
    appliedPose: boolean,
  ): void;

  static search(frames: NumberArrayLike, time: number, step = 1) {
    const n = frames.length;
    for (let i = step; i < n; i += step) if (frames[i] > time) return i - step;
    return n - step;
  }
}

/** A timeline that changes a slot. */
export interface SlotTimeline {
  slotIndex: number;
}

export function isSlotTimeline(obj: Timeline & Partial<SlotTimeline>): obj is Timeline & SlotTimeline {
  return typeof obj === 'object' && obj !== null && typeof obj.slotIndex === 'number';
}

/** A timeline that changes a bone. */
export interface BoneTimeline {
  boneIndex: number;
}

export function isBoneTimeline(obj: Timeline & Partial<BoneTimeline>): obj is Timeline & BoneTimeline {
  return typeof obj === 'object' && obj !== null && typeof obj.boneIndex === 'number';
}

/** A timeline that changes a constraint. */
export interface ConstraintTimeline {
  readonly constraintIndex: number;
}

export function isConstraintTimeline(obj: Timeline & Partial<ConstraintTimeline>): obj is Timeline & ConstraintTimeline {
  return typeof obj === 'object' && obj !== null && typeof obj.constraintIndex === 'number';
}
