import { MathUtils } from '../MathUtils';
import type { Skeleton } from '../Skeleton';
import type { Slot } from '../Slot';
import type { SlotPose } from '../SlotPose';
import { BEZIER, BEZIER_SIZE, CurveTimeline, CurveTimeline1, LINEAR, STEPPED } from './CurveTimeline';
import type { Event } from './Event';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { type SlotTimeline, Timeline } from './Timeline';

/** The base class for timelines that change any number of slot properties with a curve. */
export abstract class SlotCurveTimeline extends CurveTimeline implements SlotTimeline {
  readonly slotIndex: number;

  constructor(frameCount: number, bezierCount: number, slotIndex: number, ...propertyIds: string[]) {
    super(frameCount, bezierCount, ...propertyIds);
    this.slotIndex = slotIndex;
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
    const slot = skeleton.slots[this.slotIndex];
    if (slot.bone.active) this.apply1(slot, appliedPose ? slot.appliedPose : slot.pose, time, alpha, from, add);
  }

  protected abstract apply1(slot: Slot, pose: SlotPose, time: number, alpha: number, from: MixFrom, add: boolean): void;
}

/** Changes {@link SlotPose.color}. */
export class RGBATimeline extends SlotCurveTimeline {
  constructor(frameCount: number, bezierCount: number, slotIndex: number) {
    super(frameCount, bezierCount, slotIndex, `${Property.rgb}|${slotIndex}`, `${Property.alpha}|${slotIndex}`);
  }

  getFrameEntries() {
    return 5;
  }

  /** Sets the time and color for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, r: number, g: number, b: number, a: number) {
    frame *= 5;
    this.frames[frame] = time;
    this.frames[frame + 1] = r;
    this.frames[frame + 2] = g;
    this.frames[frame + 3] = b;
    this.frames[frame + 4] = a;
  }

  protected apply1(slot: Slot, pose: SlotPose, time: number, alpha: number, from: MixFrom, _add: boolean) {
    const color = pose.color;
    const frames = this.frames;
    if (time < frames[0]) {
      const setup = slot.data.setupPose.color;
      switch (from) {
        case MixFrom.setup:
          color.setFromColor(setup);
          break;
        case MixFrom.first:
          color.add(
            (setup.r - color.r) * alpha,
            (setup.g - color.g) * alpha,
            (setup.b - color.b) * alpha,
            (setup.a - color.a) * alpha,
          );
          break;
      }
      return;
    }

    let r = 0,
      g = 0,
      b = 0,
      a = 0;
    const i = Timeline.search(frames, time, 5);
    const curveType = this.curves[i / 5];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        a = frames[i + 4];
        const t = (time - before) / (frames[i + 5] - before);
        r += (frames[i + 6] - r) * t;
        g += (frames[i + 7] - g) * t;
        b += (frames[i + 8] - b) * t;
        a += (frames[i + 9] - a) * t;
        break;
      }
      case STEPPED:
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        a = frames[i + 4];
        break;
      default:
        r = this.getBezierValue(time, i, 1, curveType - BEZIER);
        g = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
        b = this.getBezierValue(time, i, 3, curveType + BEZIER_SIZE * 2 - BEZIER);
        a = this.getBezierValue(time, i, 4, curveType + BEZIER_SIZE * 3 - BEZIER);
    }

    if (alpha === 1) color.set(r, g, b, a);
    else if (from === MixFrom.setup) {
      const setup = slot.data.setupPose.color;
      color.set(
        setup.r + (r - setup.r) * alpha,
        setup.g + (g - setup.g) * alpha,
        setup.b + (b - setup.b) * alpha,
        setup.a + (a - setup.a) * alpha,
      );
    } else color.add((r - color.r) * alpha, (g - color.g) * alpha, (b - color.b) * alpha, (a - color.a) * alpha);
  }
}

/** Changes RGB for a slot's {@link SlotPose.color}. */
export class RGBTimeline extends SlotCurveTimeline {
  constructor(frameCount: number, bezierCount: number, slotIndex: number) {
    super(frameCount, bezierCount, slotIndex, `${Property.rgb}|${slotIndex}`);
  }

  getFrameEntries() {
    return 4;
  }

  /** Sets the time and color for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, r: number, g: number, b: number) {
    frame <<= 2;
    this.frames[frame] = time;
    this.frames[frame + 1] = r;
    this.frames[frame + 2] = g;
    this.frames[frame + 3] = b;
  }

  protected apply1(slot: Slot, pose: SlotPose, time: number, alpha: number, from: MixFrom, _add: boolean) {
    const color = pose.color;
    const frames = this.frames;
    if (time < frames[0]) {
      const setup = slot.data.setupPose.color;
      switch (from) {
        case MixFrom.setup:
          color.r = setup.r;
          color.g = setup.g;
          color.b = setup.b;
          break;
        case MixFrom.first:
          color.r += (setup.r - color.r) * alpha;
          color.g += (setup.g - color.g) * alpha;
          color.b += (setup.b - color.b) * alpha;
          break;
      }
      return;
    }

    let r = 0,
      g = 0,
      b = 0;
    const i = Timeline.search(frames, time, 4);
    const curveType = this.curves[i >> 2];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        const t = (time - before) / (frames[i + 4] - before);
        r += (frames[i + 5] - r) * t;
        g += (frames[i + 6] - g) * t;
        b += (frames[i + 7] - b) * t;
        break;
      }
      case STEPPED:
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        break;
      default:
        r = this.getBezierValue(time, i, 1, curveType - BEZIER);
        g = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
        b = this.getBezierValue(time, i, 3, curveType + BEZIER_SIZE * 2 - BEZIER);
    }

    if (alpha !== 1) {
      if (from === MixFrom.setup) {
        const setup = slot.data.setupPose.color;
        r = setup.r + (r - setup.r) * alpha;
        g = setup.g + (g - setup.g) * alpha;
        b = setup.b + (b - setup.b) * alpha;
      } else {
        r = color.r + (r - color.r) * alpha;
        g = color.g + (g - color.g) * alpha;
        b = color.b + (b - color.b) * alpha;
      }
    }
    color.r = MathUtils.clamp(r, 0, 1);
    color.g = MathUtils.clamp(g, 0, 1);
    color.b = MathUtils.clamp(b, 0, 1);
  }
}

/** Changes alpha for a slot's {@link SlotPose.color}. */
export class AlphaTimeline extends CurveTimeline1 implements SlotTimeline {
  readonly slotIndex: number;

  constructor(frameCount: number, bezierCount: number, slotIndex: number) {
    super(frameCount, bezierCount, `${Property.alpha}|${slotIndex}`);
    this.slotIndex = slotIndex;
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
    const slot = skeleton.slots[this.slotIndex];
    if (!slot.bone.active) return;

    const color = (appliedPose ? slot.appliedPose : slot.pose).color;
    const frames = this.frames;
    if (time < frames[0]) {
      const setup = slot.data.setupPose.color.a;
      switch (from) {
        case MixFrom.setup:
          color.a = setup;
          break;
        case MixFrom.first:
          color.a += (setup - color.a) * alpha;
          break;
      }
      return;
    }

    let a = this.getCurveValue(time);
    if (alpha !== 1) {
      if (from === MixFrom.setup) {
        const setup = slot.data.setupPose.color;
        a = setup.a + (a - setup.a) * alpha;
      } else a = color.a + (a - color.a) * alpha;
    }
    color.a = MathUtils.clamp(a, 0, 1);
  }
}
