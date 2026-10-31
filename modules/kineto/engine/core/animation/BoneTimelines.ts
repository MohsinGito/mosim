import type { Inherit } from '../BoneData';
import type { BonePose } from '../BonePose';
import type { Skeleton } from '../Skeleton';
import { BoneTimeline1, BoneTimeline2 } from './BoneTimeline';
import { BEZIER, BEZIER_SIZE, LINEAR, STEPPED } from './CurveTimeline';
import type { Event } from './Event';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { type BoneTimeline, Timeline } from './Timeline';

/** Changes {@link BonePose.rotation}. */
export class RotateTimeline extends BoneTimeline1 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.rotate);
  }

  apply1(pose: BonePose, setup: BonePose, time: number, alpha: number, from: MixFrom, add: boolean, _out: boolean) {
    pose.rotation = this.getRelativeValue(time, alpha, from, add, pose.rotation, setup.rotation);
  }
}

/** Changes {@link BonePose.x} and {@link BonePose.y}. */
export class TranslateTimeline extends BoneTimeline2 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.x, Property.y);
  }

  apply1(pose: BonePose, setup: BonePose, time: number, alpha: number, from: MixFrom, add: boolean, _out: boolean) {
    const frames = this.frames;
    if (time < frames[0]) {
      switch (from) {
        case MixFrom.setup:
          pose.x = setup.x;
          pose.y = setup.y;
          break;
        case MixFrom.first:
          pose.x += (setup.x - pose.x) * alpha;
          pose.y += (setup.y - pose.y) * alpha;
          break;
      }
      return;
    }

    let x = 0,
      y = 0;
    const i = Timeline.search(frames, time, 3);
    const curveType = this.curves[i / 3];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        x = frames[i + 1];
        y = frames[i + 2];
        const t = (time - before) / (frames[i + 3] - before);
        x += (frames[i + 4] - x) * t;
        y += (frames[i + 5] - y) * t;
        break;
      }
      case STEPPED:
        x = frames[i + 1];
        y = frames[i + 2];
        break;
      default:
        x = this.getBezierValue(time, i, 1, curveType - BEZIER);
        y = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
    }

    if (from === MixFrom.setup) {
      pose.x = setup.x + x * alpha;
      pose.y = setup.y + y * alpha;
    } else if (add) {
      pose.x += x * alpha;
      pose.y += y * alpha;
    } else {
      pose.x += (setup.x + x - pose.x) * alpha;
      pose.y += (setup.y + y - pose.y) * alpha;
    }
  }
}

/** Changes {@link BonePose.x}. */
export class TranslateXTimeline extends BoneTimeline1 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.x);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
  ) {
    pose.x = this.getRelativeValue(time, alpha, from, add, pose.x, setup.x);
  }
}

/** Changes {@link BonePose.y}. */
export class TranslateYTimeline extends BoneTimeline1 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.y);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
  ) {
    pose.y = this.getRelativeValue(time, alpha, from, add, pose.y, setup.y);
  }
}

/** Changes {@link BonePose.scaleX} and {@link BonePose.scaleY}. */
export class ScaleTimeline extends BoneTimeline2 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.scaleX, Property.scaleY);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
  ) {
    const frames = this.frames;
    if (time < frames[0]) {
      switch (from) {
        case MixFrom.setup:
          pose.scaleX = setup.scaleX;
          pose.scaleY = setup.scaleY;
          break;
        case MixFrom.first:
          pose.scaleX += (setup.scaleX - pose.scaleX) * alpha;
          pose.scaleY += (setup.scaleY - pose.scaleY) * alpha;
          break;
      }
      return;
    }

    let x: number, y: number;
    const i = Timeline.search(frames, time, 3);
    const curveType = this.curves[i / 3];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        x = frames[i + 1];
        y = frames[i + 2];
        const t = (time - before) / (frames[i + 3] - before);
        x += (frames[i + 4] - x) * t;
        y += (frames[i + 5] - y) * t;
        break;
      }
      case STEPPED:
        x = frames[i + 1];
        y = frames[i + 2];
        break;
      default:
        x = this.getBezierValue(time, i, 1, curveType - BEZIER);
        y = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
    }
    x *= setup.scaleX;
    y *= setup.scaleY;

    if (alpha === 1 && !add) {
      pose.scaleX = x;
      pose.scaleY = y;
    } else {
      let bx: number, by: number;
      if (from === MixFrom.setup) {
        bx = setup.scaleX;
        by = setup.scaleY;
      } else {
        bx = pose.scaleX;
        by = pose.scaleY;
      }
      if (add) {
        pose.scaleX = bx + (x - setup.scaleX) * alpha;
        pose.scaleY = by + (y - setup.scaleY) * alpha;
      } else if (out) {
        pose.scaleX = bx + (Math.abs(x) * Math.sign(bx) - bx) * alpha;
        pose.scaleY = by + (Math.abs(y) * Math.sign(by) - by) * alpha;
      } else {
        bx = Math.abs(bx) * Math.sign(x);
        by = Math.abs(by) * Math.sign(y);
        pose.scaleX = bx + (x - bx) * alpha;
        pose.scaleY = by + (y - by) * alpha;
      }
    }
  }
}

/** Changes {@link BonePose.scaleX}. */
export class ScaleXTimeline extends BoneTimeline1 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.scaleX);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
  ) {
    pose.scaleX = this.getScaleValue(time, alpha, from, add, out, pose.scaleX, setup.scaleX);
  }
}

/** Changes {@link BonePose.scaleY}. */
export class ScaleYTimeline extends BoneTimeline1 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.scaleY);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
  ) {
    pose.scaleY = this.getScaleValue(time, alpha, from, add, out, pose.scaleY, setup.scaleY);
  }
}

/** Changes {@link BonePose.shearX} and {@link BonePose.shearY}. */
export class ShearTimeline extends BoneTimeline2 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.shearX, Property.shearY);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
  ) {
    const frames = this.frames;
    if (time < frames[0]) {
      switch (from) {
        case MixFrom.setup:
          pose.shearX = setup.shearX;
          pose.shearY = setup.shearY;
          break;
        case MixFrom.first:
          pose.shearX += (setup.shearX - pose.shearX) * alpha;
          pose.shearY += (setup.shearY - pose.shearY) * alpha;
          break;
      }
      return;
    }

    let x = 0,
      y = 0;
    const i = Timeline.search(frames, time, 3);
    const curveType = this.curves[i / 3];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        x = frames[i + 1];
        y = frames[i + 2];
        const t = (time - before) / (frames[i + 3] - before);
        x += (frames[i + 4] - x) * t;
        y += (frames[i + 5] - y) * t;
        break;
      }
      case STEPPED:
        x = frames[i + 1];
        y = frames[i + 2];
        break;
      default:
        x = this.getBezierValue(time, i, 1, curveType - BEZIER);
        y = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
    }

    if (from === MixFrom.setup) {
      pose.shearX = setup.shearX + x * alpha;
      pose.shearY = setup.shearY + y * alpha;
    } else if (add) {
      pose.shearX += x * alpha;
      pose.shearY += y * alpha;
    } else {
      pose.shearX += (setup.shearX + x - pose.shearX) * alpha;
      pose.shearY += (setup.shearY + y - pose.shearY) * alpha;
    }
  }
}

/** Changes {@link BonePose.shearX}. */
export class ShearXTimeline extends BoneTimeline1 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.shearX);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
  ) {
    pose.shearX = this.getRelativeValue(time, alpha, from, add, pose.shearX, setup.shearX);
  }
}

/** Changes {@link BonePose.shearY}. */
export class ShearYTimeline extends BoneTimeline1 {
  constructor(frameCount: number, bezierCount: number, boneIndex: number) {
    super(frameCount, bezierCount, boneIndex, Property.shearY);
  }

  protected apply1(
    pose: BonePose,
    setup: BonePose,
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
  ) {
    pose.shearY = this.getRelativeValue(time, alpha, from, add, pose.shearY, setup.shearY);
  }
}

/** Changes {@link BonePose.inherit}. */
export class InheritTimeline extends Timeline implements BoneTimeline {
  readonly boneIndex: number;

  constructor(frameCount: number, boneIndex: number) {
    super(frameCount, `${Property.inherit}|${boneIndex}`);
    this.boneIndex = boneIndex;
    this.instant = true;
  }

  getFrameEntries() {
    return 2;
  }

  /** Sets the inherit transform mode for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, inherit: Inherit) {
    frame *= 2;
    this.frames[frame] = time;
    this.frames[frame + 1] = inherit;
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
    const bone = skeleton.bones[this.boneIndex];
    if (!bone.active) return;
    const pose = appliedPose ? bone.appliedPose : bone.pose;

    if (out) {
      if (from !== MixFrom.current) pose.inherit = bone.data.setupPose.inherit;
    } else {
      const frames = this.frames;
      if (time < frames[0]) {
        if (from !== MixFrom.current) pose.inherit = bone.data.setupPose.inherit;
      } else pose.inherit = frames[Timeline.search(frames, time, 2) + 1] as Inherit;
    }
  }
}
