import { MathUtils } from '../MathUtils';
import type { Slot } from '../Slot';
import type { SlotPose } from '../SlotPose';
import { SlotCurveTimeline } from './ColorTimelines';
import { BEZIER, BEZIER_SIZE, LINEAR, STEPPED } from './CurveTimeline';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { Timeline } from './Timeline';

/** Changes {@link SlotPose.color} and {@link SlotPose.darkColor} for two color tinting. */
export class RGBA2Timeline extends SlotCurveTimeline {
  constructor(frameCount: number, bezierCount: number, slotIndex: number) {
    super(
      frameCount,
      bezierCount,
      slotIndex,
      `${Property.rgb}|${slotIndex}`,
      `${Property.alpha}|${slotIndex}`,
      `${Property.rgb2}|${slotIndex}`,
    );
  }

  getFrameEntries() {
    return 8;
  }

  /** Sets the time, light color, and dark color for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, r: number, g: number, b: number, a: number, r2: number, g2: number, b2: number) {
    frame <<= 3;
    this.frames[frame] = time;
    this.frames[frame + 1] = r;
    this.frames[frame + 2] = g;
    this.frames[frame + 3] = b;
    this.frames[frame + 4] = a;
    this.frames[frame + 5] = r2;
    this.frames[frame + 6] = g2;
    this.frames[frame + 7] = b2;
  }

  protected apply1(slot: Slot, pose: SlotPose, time: number, alpha: number, from: MixFrom, _add: boolean) {
    const light = pose.color,
      dark = pose.darkColor!;
    const frames = this.frames;
    if (time < frames[0]) {
      const setup = slot.data.setupPose;
      const setupLight = setup.color,
        setupDark = setup.darkColor!;
      switch (from) {
        case MixFrom.setup:
          light.setFromColor(setupLight);
          dark.r = setupDark.r;
          dark.g = setupDark.g;
          dark.b = setupDark.b;
          break;
        case MixFrom.first:
          light.add(
            (setupLight.r - light.r) * alpha,
            (setupLight.g - light.g) * alpha,
            (setupLight.b - light.b) * alpha,
            (setupLight.a - light.a) * alpha,
          );
          dark.r += (setupDark.r - dark.r) * alpha;
          dark.g += (setupDark.g - dark.g) * alpha;
          dark.b += (setupDark.b - dark.b) * alpha;
          break;
      }
      return;
    }

    let r = 0,
      g = 0,
      b = 0,
      a = 0,
      r2 = 0,
      g2 = 0,
      b2 = 0;
    const i = Timeline.search(frames, time, 8);
    const curveType = this.curves[i >> 3];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        a = frames[i + 4];
        r2 = frames[i + 5];
        g2 = frames[i + 6];
        b2 = frames[i + 7];
        const t = (time - before) / (frames[i + 8] - before);
        r += (frames[i + 9] - r) * t;
        g += (frames[i + 10] - g) * t;
        b += (frames[i + 11] - b) * t;
        a += (frames[i + 12] - a) * t;
        r2 += (frames[i + 13] - r2) * t;
        g2 += (frames[i + 14] - g2) * t;
        b2 += (frames[i + 15] - b2) * t;
        break;
      }
      case STEPPED:
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        a = frames[i + 4];
        r2 = frames[i + 5];
        g2 = frames[i + 6];
        b2 = frames[i + 7];
        break;
      default:
        r = this.getBezierValue(time, i, 1, curveType - BEZIER);
        g = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
        b = this.getBezierValue(time, i, 3, curveType + BEZIER_SIZE * 2 - BEZIER);
        a = this.getBezierValue(time, i, 4, curveType + BEZIER_SIZE * 3 - BEZIER);
        r2 = this.getBezierValue(time, i, 5, curveType + BEZIER_SIZE * 4 - BEZIER);
        g2 = this.getBezierValue(time, i, 6, curveType + BEZIER_SIZE * 5 - BEZIER);
        b2 = this.getBezierValue(time, i, 7, curveType + BEZIER_SIZE * 6 - BEZIER);
    }

    if (alpha === 1) light.set(r, g, b, a);
    else if (from === MixFrom.setup) {
      const setupPose = slot.data.setupPose;
      let setup = setupPose.color;
      light.set(
        setup.r + (r - setup.r) * alpha,
        setup.g + (g - setup.g) * alpha,
        setup.b + (b - setup.b) * alpha,
        setup.a + (a - setup.a) * alpha,
      );
      setup = setupPose.darkColor!;
      r2 = setup.r + (r2 - setup.r) * alpha;
      g2 = setup.g + (g2 - setup.g) * alpha;
      b2 = setup.b + (b2 - setup.b) * alpha;
    } else {
      light.add((r - light.r) * alpha, (g - light.g) * alpha, (b - light.b) * alpha, (a - light.a) * alpha);
      r2 = dark.r + (r2 - dark.r) * alpha;
      g2 = dark.g + (g2 - dark.g) * alpha;
      b2 = dark.b + (b2 - dark.b) * alpha;
    }
    dark.r = MathUtils.clamp(r2, 0, 1);
    dark.g = MathUtils.clamp(g2, 0, 1);
    dark.b = MathUtils.clamp(b2, 0, 1);
  }
}

/** Changes RGB for a slot's {@link SlotPose.color} and {@link SlotPose.darkColor} for two color tinting. */
export class RGB2Timeline extends SlotCurveTimeline {
  constructor(frameCount: number, bezierCount: number, slotIndex: number) {
    super(frameCount, bezierCount, slotIndex, `${Property.rgb}|${slotIndex}`, `${Property.rgb2}|${slotIndex}`);
  }

  getFrameEntries() {
    return 7;
  }

  /** Sets the time, light color, and dark color for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds. */
  setFrame(frame: number, time: number, r: number, g: number, b: number, r2: number, g2: number, b2: number) {
    frame *= 7;
    this.frames[frame] = time;
    this.frames[frame + 1] = r;
    this.frames[frame + 2] = g;
    this.frames[frame + 3] = b;
    this.frames[frame + 4] = r2;
    this.frames[frame + 5] = g2;
    this.frames[frame + 6] = b2;
  }

  protected apply1(slot: Slot, pose: SlotPose, time: number, alpha: number, from: MixFrom, _add: boolean) {
    const light = pose.color,
      dark = pose.darkColor!;
    const frames = this.frames;
    if (time < frames[0]) {
      const setup = slot.data.setupPose;
      const setupLight = setup.color,
        setupDark = setup.darkColor!;
      switch (from) {
        case MixFrom.setup:
          light.r = setupLight.r;
          light.g = setupLight.g;
          light.b = setupLight.b;
          dark.r = setupDark.r;
          dark.g = setupDark.g;
          dark.b = setupDark.b;
          break;
        case MixFrom.first:
          light.r += (setupLight.r - light.r) * alpha;
          light.g += (setupLight.g - light.g) * alpha;
          light.b += (setupLight.b - light.b) * alpha;
          dark.r += (setupDark.r - dark.r) * alpha;
          dark.g += (setupDark.g - dark.g) * alpha;
          dark.b += (setupDark.b - dark.b) * alpha;
          break;
      }
      return;
    }

    let r = 0,
      g = 0,
      b = 0,
      r2 = 0,
      g2 = 0,
      b2 = 0;
    const i = Timeline.search(frames, time, 7);
    const curveType = this.curves[i / 7];
    switch (curveType) {
      case LINEAR: {
        const before = frames[i];
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        r2 = frames[i + 4];
        g2 = frames[i + 5];
        b2 = frames[i + 6];
        const t = (time - before) / (frames[i + 7] - before);
        r += (frames[i + 8] - r) * t;
        g += (frames[i + 9] - g) * t;
        b += (frames[i + 10] - b) * t;
        r2 += (frames[i + 11] - r2) * t;
        g2 += (frames[i + 12] - g2) * t;
        b2 += (frames[i + 13] - b2) * t;
        break;
      }
      case STEPPED:
        r = frames[i + 1];
        g = frames[i + 2];
        b = frames[i + 3];
        r2 = frames[i + 4];
        g2 = frames[i + 5];
        b2 = frames[i + 6];
        break;
      default:
        r = this.getBezierValue(time, i, 1, curveType - BEZIER);
        g = this.getBezierValue(time, i, 2, curveType + BEZIER_SIZE - BEZIER);
        b = this.getBezierValue(time, i, 3, curveType + BEZIER_SIZE * 2 - BEZIER);
        r2 = this.getBezierValue(time, i, 4, curveType + BEZIER_SIZE * 3 - BEZIER);
        g2 = this.getBezierValue(time, i, 5, curveType + BEZIER_SIZE * 4 - BEZIER);
        b2 = this.getBezierValue(time, i, 6, curveType + BEZIER_SIZE * 5 - BEZIER);
    }

    if (alpha !== 1) {
      if (from === MixFrom.setup) {
        const setupPose = slot.data.setupPose;
        let setup = setupPose.color;
        r = setup.r + (r - setup.r) * alpha;
        g = setup.g + (g - setup.g) * alpha;
        b = setup.b + (b - setup.b) * alpha;
        setup = setupPose.darkColor!;
        r2 = setup.r + (r2 - setup.r) * alpha;
        g2 = setup.g + (g2 - setup.g) * alpha;
        b2 = setup.b + (b2 - setup.b) * alpha;
      } else {
        r = light.r + (r - light.r) * alpha;
        g = light.g + (g - light.g) * alpha;
        b = light.b + (b - light.b) * alpha;
        r2 = dark.r + (r2 - dark.r) * alpha;
        g2 = dark.g + (g2 - dark.g) * alpha;
        b2 = dark.b + (b2 - dark.b) * alpha;
      }
    }
    light.r = MathUtils.clamp(r, 0, 1);
    light.g = MathUtils.clamp(g, 0, 1);
    light.b = MathUtils.clamp(b, 0, 1);
    dark.r = MathUtils.clamp(r2, 0, 1);
    dark.g = MathUtils.clamp(g2, 0, 1);
    dark.b = MathUtils.clamp(b2, 0, 1);
  }
}
