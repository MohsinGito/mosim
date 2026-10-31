import type { BonePose } from '../BonePose';
import type { Skeleton } from '../Skeleton';
import { CurveTimeline, CurveTimeline1 } from './CurveTimeline';
import type { Event } from './Event';
import type { MixFrom } from './MixFrom';
import type { Property } from './Property';
import type { BoneTimeline } from './Timeline';

/** The base class for timelines that change 1 bone property with a curve. */
export abstract class BoneTimeline1 extends CurveTimeline1 implements BoneTimeline {
  readonly boneIndex: number;

  constructor(frameCount: number, bezierCount: number, boneIndex: number, property: Property) {
    super(frameCount, bezierCount, `${property}|${boneIndex}`);
    this.boneIndex = boneIndex;
    this.additive = true;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
    appliedPose: boolean,
  ) {
    const bone = skeleton.bones[this.boneIndex];
    if (bone.active)
      this.apply1(appliedPose ? bone.appliedPose : bone.pose, bone.data.setupPose, time, alpha, from, add, out);
  }

  protected abstract apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
  ): void;
}

/** The base class for timelines that change two bone properties with a curve. */
export abstract class BoneTimeline2 extends CurveTimeline implements BoneTimeline {
  readonly boneIndex: number;

  constructor(frameCount: number, bezierCount: number, boneIndex: number, property1: Property, property2: Property) {
    super(frameCount, bezierCount, `${property1}|${boneIndex}`, `${property2}|${boneIndex}`);
    this.boneIndex = boneIndex;
    this.additive = true;
  }

  getFrameEntries() {
    return 3;
  }

  /** Sets the time and values for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, value1: number, value2: number) {
    frame *= 3;
    this.frames[frame] = time;
    this.frames[frame + 1] = value1;
    this.frames[frame + 2] = value2;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
    appliedPose: boolean,
  ) {
    const bone = skeleton.bones[this.boneIndex];
    if (bone.active)
      this.apply1(appliedPose ? bone.appliedPose : bone.pose, bone.data.setupPose, time, alpha, from, add, out);
  }

  protected abstract apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
  ): void;
}
