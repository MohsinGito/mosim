import type { IkConstraint } from '../IkConstraint';
import type { PathConstraint } from '../PathConstraint';
import type { Skeleton } from '../Skeleton';
import type { TransformConstraint } from '../TransformConstraint';
import { BEZIER, BEZIER_SIZE, CurveTimeline, CurveTimeline1, LINEAR, STEPPED } from './CurveTimeline';
import type { Event } from './Event';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { type ConstraintTimeline, Timeline } from './Timeline';

/** Changes {@link IkConstraintPose} mix, softness, bend direction, compress, and stretch. */
export class IkConstraintTimeline extends CurveTimeline implements ConstraintTimeline {
  readonly constraintIndex: number;

  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, `${Property.ikConstraint}|${constraintIndex}`);
    this.constraintIndex = constraintIndex;
  }

  getFrameEntries() {
    return 6;
  }

  /** Sets the time, mix, softness, bend direction, compress, and stretch for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds.
   * @param bendDirection 1 or -1. */
  setFrame(
    frame: number,
    time: number,
    mix: number,
    softness: number,
    bendDirection: number,
    compress: boolean,
    stretch: boolean,
  ) {
    frame *= 6;
    this.frames[frame] = time;
    this.frames[frame + 1] = mix;
    this.frames[frame + 2] = softness;
    this.frames[frame + 3] = bendDirection;
    this.frames[frame + 4] = compress ? 1 : 0;
    this.frames[frame + 5] = stretch ? 1 : 0;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    _add: boolean,
    out: boolean,
    appliedPose: boolean,
  ) {
    const constraint = skeleton.constraints[this.constraintIndex] as IkConstraint;
    if (!constraint.active) return;
    const pose = appliedPose ? constraint.appliedPose : constraint.pose;

    const frames = this.frames;
    if (time < frames[0]) {
      const setup = constraint.data.setupPose;
      switch (from) {
        case MixFrom.setup:
          pose.mix = setup.mix;
          pose.softness = setup.softness;
          pose.bendDirection = setup.bendDirection;
          pose.compress = setup.compress;
          pose.stretch = setup.stretch;
          break;
        case MixFrom.first:
          pose.mix += (setup.mix - pose.mix) * alpha;
          pose.softness += (setup.softness - pose.softness) * alpha;
          pose.bendDirection = setup.bendDirection;
          pose.compress = setup.compress;
          pose.stretch = setup.stretch;
          break;
      }
      return;
    }

    let mix = 0,
      softness = 0;
    const i = Timeline.search(frames, time, 6);
    const curveType = this.curves[i / 6];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        mix = frames[i + 1];
        softness = frames[i + 2];
        const t = (time - before) / (frames[i + 6] - before);
        mix += (frames[i + 7] - mix) * t;
        softness += (frames[i + 8] - softness) * t;
        break;
      }
      case STEPPED:
        mix = frames[i + 1];
        softness = frames[i + 2];
        break;
      default:
        mix = this.getBezierValue(time, i, 1, curveType - BEZIER);
        softness = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
    }

    const base = from === MixFrom.setup ? constraint.data.setupPose : pose;
    pose.mix = base.mix + (mix - base.mix) * alpha;
    pose.softness = base.softness + (softness - base.softness) * alpha;
    if (out) {
      if (from === MixFrom.setup) {
        pose.bendDirection = base.bendDirection;
        pose.compress = base.compress;
        pose.stretch = base.stretch;
      }
    } else {
      pose.bendDirection = frames[i + 3];
      pose.compress = frames[i + 4] !== 0;
      pose.stretch = frames[i + 5] !== 0;
    }
  }
}

/** Changes {@link TransformConstraintPose} mixRotate, mixX, mixY, mixScaleX, mixScaleY, and mixShearY. */
export class TransformConstraintTimeline extends CurveTimeline implements ConstraintTimeline {
  readonly constraintIndex: number;

  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, `${Property.transformConstraint}|${constraintIndex}`);
    this.constraintIndex = constraintIndex;
    this.additive = true;
  }

  getFrameEntries() {
    return 7;
  }

  /** Sets the time, rotate mix, translate mix, scale mix, and shear mix for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(
    frame: number,
    time: number,
    mixRotate: number,
    mixX: number,
    mixY: number,
    mixScaleX: number,
    mixScaleY: number,
    mixShearY: number,
  ) {
    const frames = this.frames;
    frame *= 7;
    frames[frame] = time;
    frames[frame + 1] = mixRotate;
    frames[frame + 2] = mixX;
    frames[frame + 3] = mixY;
    frames[frame + 4] = mixScaleX;
    frames[frame + 5] = mixScaleY;
    frames[frame + 6] = mixShearY;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
    appliedPose: boolean,
  ) {
    const constraint = skeleton.constraints[this.constraintIndex] as TransformConstraint;
    if (!constraint.active) return;
    const pose = appliedPose ? constraint.appliedPose : constraint.pose;

    const frames = this.frames;
    if (time < frames[0]) {
      const setup = constraint.data.setupPose;
      switch (from) {
        case MixFrom.setup:
          pose.mixRotate = setup.mixRotate;
          pose.mixX = setup.mixX;
          pose.mixY = setup.mixY;
          pose.mixScaleX = setup.mixScaleX;
          pose.mixScaleY = setup.mixScaleY;
          pose.mixShearY = setup.mixShearY;
          break;
        case MixFrom.first:
          pose.mixRotate += (setup.mixRotate - pose.mixRotate) * alpha;
          pose.mixX += (setup.mixX - pose.mixX) * alpha;
          pose.mixY += (setup.mixY - pose.mixY) * alpha;
          pose.mixScaleX += (setup.mixScaleX - pose.mixScaleX) * alpha;
          pose.mixScaleY += (setup.mixScaleY - pose.mixScaleY) * alpha;
          pose.mixShearY += (setup.mixShearY - pose.mixShearY) * alpha;
          break;
      }
      return;
    }

    let rotate: number, x: number, y: number, scaleX: number, scaleY: number, shearY: number;
    const i = Timeline.search(frames, time, 7);
    const curveType = this.curves[i / 7];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        rotate = frames[i + 1];
        x = frames[i + 2];
        y = frames[i + 3];
        scaleX = frames[i + 4];
        scaleY = frames[i + 5];
        shearY = frames[i + 6];
        const t = (time - before) / (frames[i + 7] - before);
        rotate += (frames[i + 8] - rotate) * t;
        x += (frames[i + 9] - x) * t;
        y += (frames[i + 10] - y) * t;
        scaleX += (frames[i + 11] - scaleX) * t;
        scaleY += (frames[i + 12] - scaleY) * t;
        shearY += (frames[i + 13] - shearY) * t;
        break;
      }
      case STEPPED:
        rotate = frames[i + 1];
        x = frames[i + 2];
        y = frames[i + 3];
        scaleX = frames[i + 4];
        scaleY = frames[i + 5];
        shearY = frames[i + 6];
        break;
      default:
        rotate = this.getBezierValue(time, i, 1, curveType - BEZIER);
        x = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
        y = this.getBezierValue(time, i, 3, curveType + BEZIER_SIZE * 2 - BEZIER);
        scaleX = this.getBezierValue(time, i, 4, curveType + BEZIER_SIZE * 3 - BEZIER);
        scaleY = this.getBezierValue(time, i, 5, curveType + BEZIER_SIZE * 4 - BEZIER);
        shearY = this.getBezierValue(time, i, 6, curveType + BEZIER_SIZE * 5 - BEZIER);
    }

    const base = from === MixFrom.setup ? constraint.data.setupPose : pose;
    if (add) {
      pose.mixRotate = base.mixRotate + rotate * alpha;
      pose.mixX = base.mixX + x * alpha;
      pose.mixY = base.mixY + y * alpha;
      pose.mixScaleX = base.mixScaleX + scaleX * alpha;
      pose.mixScaleY = base.mixScaleY + scaleY * alpha;
      pose.mixShearY = base.mixShearY + shearY * alpha;
    } else {
      pose.mixRotate = base.mixRotate + (rotate - base.mixRotate) * alpha;
      pose.mixX = base.mixX + (x - base.mixX) * alpha;
      pose.mixY = base.mixY + (y - base.mixY) * alpha;
      pose.mixScaleX = base.mixScaleX + (scaleX - base.mixScaleX) * alpha;
      pose.mixScaleY = base.mixScaleY + (scaleY - base.mixScaleY) * alpha;
      pose.mixShearY = base.mixShearY + (shearY - base.mixShearY) * alpha;
    }
  }
}

/** The base class for timelines that change 1 constraint property with a curve. */
export abstract class ConstraintTimeline1 extends CurveTimeline1 implements ConstraintTimeline {
  readonly constraintIndex: number;

  constructor(frameCount: number, bezierCount: number, constraintIndex: number, property: Property) {
    super(frameCount, bezierCount, `${property}|${constraintIndex}`);
    this.constraintIndex = constraintIndex;
  }
}

/** Changes {@link PathConstraintPose.position}. */
export class PathConstraintPositionTimeline extends ConstraintTimeline1 {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.pathConstraintPosition);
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
    _out: boolean,
    appliedPose: boolean,
  ) {
    const constraint = skeleton.constraints[this.constraintIndex] as PathConstraint;
    if (constraint.active) {
      const pose = appliedPose ? constraint.appliedPose : constraint.pose;
      pose.position = this.getAbsoluteValue(time, alpha, from, add, pose.position, constraint.data.setupPose.position);
    }
  }
}

/** Changes {@link PathConstraintPose.spacing}. */
export class PathConstraintSpacingTimeline extends ConstraintTimeline1 {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.pathConstraintSpacing);
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    _add: boolean,
    _out: boolean,
    appliedPose: boolean,
  ) {
    const constraint = skeleton.constraints[this.constraintIndex] as PathConstraint;
    if (constraint.active) {
      const pose = appliedPose ? constraint.appliedPose : constraint.pose;
      pose.spacing = this.getAbsoluteValue(time, alpha, from, false, pose.spacing, constraint.data.setupPose.spacing);
    }
  }
}

/** Changes {@link PathConstraintPose} mixRotate, mixX, and mixY. */
export class PathConstraintMixTimeline extends CurveTimeline implements ConstraintTimeline {
  readonly constraintIndex: number;

  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, `${Property.pathConstraintMix}|${constraintIndex}`);
    this.constraintIndex = constraintIndex;
  }

  getFrameEntries() {
    return 4;
  }

  /** Sets the time and mix values for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, mixRotate: number, mixX: number, mixY: number) {
    const frames = this.frames;
    frame <<= 2;
    frames[frame] = time;
    frames[frame + 1] = mixRotate;
    frames[frame + 2] = mixX;
    frames[frame + 3] = mixY;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
    appliedPose: boolean,
  ) {
    const constraint = skeleton.constraints[this.constraintIndex] as PathConstraint;
    if (!constraint.active) return;
    const pose = appliedPose ? constraint.appliedPose : constraint.pose;

    const frames = this.frames;
    if (time < frames[0]) {
      const setup = constraint.data.setupPose;
      switch (from) {
        case MixFrom.setup:
          pose.mixRotate = setup.mixRotate;
          pose.mixX = setup.mixX;
          pose.mixY = setup.mixY;
          break;
        case MixFrom.first:
          pose.mixRotate += (setup.mixRotate - pose.mixRotate) * alpha;
          pose.mixX += (setup.mixX - pose.mixX) * alpha;
          pose.mixY += (setup.mixY - pose.mixY) * alpha;
          break;
      }
      return;
    }

    let rotate: number, x: number, y: number;
    const i = Timeline.search(frames, time, 4);
    const curveType = this.curves[i >> 2];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        rotate = frames[i + 1];
        x = frames[i + 2];
        y = frames[i + 3];
        const t = (time - before) / (frames[i + 4] - before);
        rotate += (frames[i + 5] - rotate) * t;
        x += (frames[i + 6] - x) * t;
        y += (frames[i + 7] - y) * t;
        break;
      }
      case STEPPED:
        rotate = frames[i + 1];
        x = frames[i + 2];
        y = frames[i + 3];
        break;
      default:
        rotate = this.getBezierValue(time, i, 1, curveType - BEZIER);
        x = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
        y = this.getBezierValue(time, i, 3, curveType + BEZIER_SIZE * 2 - BEZIER);
    }

    const base = from === MixFrom.setup ? constraint.data.setupPose : pose;
    if (add) {
      pose.mixRotate = base.mixRotate + rotate * alpha;
      pose.mixX = base.mixX + x * alpha;
      pose.mixY = base.mixY + y * alpha;
    } else {
      pose.mixRotate = base.mixRotate + (rotate - base.mixRotate) * alpha;
      pose.mixX = base.mixX + (x - base.mixX) * alpha;
      pose.mixY = base.mixY + (y - base.mixY) * alpha;
    }
  }
}
