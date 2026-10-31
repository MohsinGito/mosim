import { type NumberArrayLike, Utils } from '../Utils';
import { MixFrom } from './MixFrom';
import { Timeline } from './Timeline';

export const LINEAR = 0;
export const STEPPED = 1;
export const BEZIER = 2;
export const BEZIER_SIZE = 18;

/** The base class for timelines that interpolate between frame values using stepped, linear, or a Bezier curve. */
export abstract class CurveTimeline extends Timeline {
  protected curves: NumberArrayLike;

  constructor(frameCount: number, bezierCount: number, ...propertyIds: string[]) {
    super(frameCount, ...propertyIds);
    this.curves = Utils.newFloatArray(frameCount + bezierCount * BEZIER_SIZE);
    this.curves[frameCount - 1] = STEPPED;
  }

  setLinear(frame: number) {
    this.curves[frame] = LINEAR;
  }

  setStepped(frame: number) {
    this.curves[frame] = STEPPED;
  }

  getCurveType(frame: number) {
    return this.curves[frame] | 0;
  }

  /** Shrinks the storage for Bezier curves, for use when `bezierCount` (specified in the constructor) was larger
   * than the actual number of Bezier curves. */
  shrink(bezierCount: number) {
    const size = this.getFrameCount() + bezierCount * BEZIER_SIZE;
    if (this.curves.length > size) {
      const newCurves = Utils.newFloatArray(size);
      Utils.arrayCopy(this.curves, 0, newCurves, 0, size);
      this.curves = newCurves;
    }
  }

  /** Stores the segments for the specified Bezier curve. For timelines that modify multiple values, there may be more
   * than one curve per frame. */
  setBezier(
    bezier: number,
    frame: number,
    value: number,
    time1: number,
    value1: number,
    cx1: number,
    cy1: number,
    cx2: number,
    cy2: number,
    time2: number,
    value2: number,
  ) {
    const curves = this.curves;
    let i = this.getFrameCount() + bezier * BEZIER_SIZE;
    if (value === 0) curves[frame] = BEZIER + i;
    const tmpx = (time1 - cx1 * 2 + cx2) * 0.03,
      tmpy = (value1 - cy1 * 2 + cy2) * 0.03;
    const dddx = ((cx1 - cx2) * 3 - time1 + time2) * 0.006,
      dddy = ((cy1 - cy2) * 3 - value1 + value2) * 0.006;
    let ddx = tmpx * 2 + dddx,
      ddy = tmpy * 2 + dddy;
    let dx = (cx1 - time1) * 0.3 + tmpx + dddx * 0.16666667,
      dy = (cy1 - value1) * 0.3 + tmpy + dddy * 0.16666667;
    let x = time1 + dx,
      y = value1 + dy;
    for (let n = i + BEZIER_SIZE; i < n; i += 2) {
      curves[i] = x;
      curves[i + 1] = y;
      dx += ddx;
      dy += ddy;
      ddx += dddx;
      ddy += dddy;
      x += dx;
      y += dy;
    }
  }

  /** Returns the Bezier interpolated value for the specified time.
   * @param frameIndex The index into {@link frames} for the values of the frame before `time`.
   * @param valueOffset The offset from `frameIndex` to the value this curve is used for.
   * @param i The index of the Bezier segments. */
  getBezierValue(time: number, frameIndex: number, valueOffset: number, i: number) {
    const curves = this.curves;
    if (curves[i] > time) {
      const x = this.frames[frameIndex],
        y = this.frames[frameIndex + valueOffset];
      return y + ((time - x) / (curves[i] - x)) * (curves[i + 1] - y);
    }
    const n = i + BEZIER_SIZE;
    for (i += 2; i < n; i += 2) {
      if (curves[i] >= time) {
        const x = curves[i - 2],
          y = curves[i - 1];
        return y + ((time - x) / (curves[i] - x)) * (curves[i + 1] - y);
      }
    }
    frameIndex += this.getFrameEntries();
    const x = curves[n - 2],
      y = curves[n - 1];
    return y + ((time - x) / (this.frames[frameIndex] - x)) * (this.frames[frameIndex + valueOffset] - y);
  }
}

/** The base class for a {@link CurveTimeline} that sets one property with a curve. */
export abstract class CurveTimeline1 extends CurveTimeline {
  constructor(frameCount: number, bezierCount: number, propertyId: string) {
    super(frameCount, bezierCount, propertyId);
  }

  getFrameEntries() {
    return 2;
  }

  /** Sets the time and value for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, value: number) {
    frame <<= 1;
    this.frames[frame] = time;
    this.frames[frame + 1] = value;
  }

  /** Returns the interpolated value for the specified time. */
  getCurveValue(time: number) {
    const frames = this.frames;
    let i = frames.length - 2;
    for (let ii = 2; ii <= i; ii += 2) {
      if (frames[ii] > time) {
        i = ii - 2;
        break;
      }
    }
    const curveType = this.curves[i >> 1];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i],
          value = frames[i + 1];
        return value + ((time - before) / (frames[i + 2] - before)) * (frames[i + 3] - value);
      }
      case STEPPED:
        return frames[i + 1];
    }
    return this.getBezierValue(time, i, 1, curveType - BEZIER);
  }

  getRelativeValue(time: number, alpha: number, from: MixFrom, add: boolean, current: number, setup: number) {
    if (time < this.frames[0]) return CurveTimeline1.beforeFirstKey(from, alpha, current, setup);
    const value = this.getCurveValue(time);
    return from === MixFrom.setup ? setup + value * alpha : current + (add ? value : value + setup - current) * alpha;
  }

  getAbsoluteValue(time: number, alpha: number, from: MixFrom, add: boolean, current: number, setup: number): number;
  getAbsoluteValue(
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    current: number,
    setup: number,
    value: number,
  ): number;
  getAbsoluteValue(
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    current: number,
    setup: number,
    value?: number,
  ) {
    if (time < this.frames[0]) return CurveTimeline1.beforeFirstKey(from, alpha, current, setup);
    if (value === undefined) value = this.getCurveValue(time);
    return from === MixFrom.setup
      ? setup + (add ? value : value - setup) * alpha
      : current + (add ? value : value - current) * alpha;
  }

  getScaleValue(
    time: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
    out: boolean,
    current: number,
    setup: number,
  ) {
    if (time < this.frames[0]) return CurveTimeline1.beforeFirstKey(from, alpha, current, setup);
    const value = this.getCurveValue(time) * setup;
    if (alpha === 1 && !add) return value;
    let base = from === MixFrom.setup ? setup : current;
    if (add) return base + (value - setup) * alpha;
    if (out) return base + (Math.abs(value) * Math.sign(base) - base) * alpha;
    base = Math.abs(base) * Math.sign(value);
    return base + (value - base) * alpha;
  }

  private static beforeFirstKey(from: MixFrom, alpha: number, current: number, setup: number) {
    switch (from) {
      case MixFrom.setup:
        return setup;
      case MixFrom.first:
        return current + (setup - current) * alpha;
      default:
        return current;
    }
  }
}
