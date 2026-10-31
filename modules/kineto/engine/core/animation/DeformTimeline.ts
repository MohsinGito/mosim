import type { VertexAttachment } from '../attachments/Attachment';
import type { Skeleton } from '../Skeleton';
import type { Slot } from '../Slot';
import { type NumberArrayLike, Utils } from '../Utils';
import { BEZIER, BEZIER_SIZE, CurveTimeline, LINEAR, STEPPED } from './CurveTimeline';
import type { Event } from './Event';
import { MixFrom } from './MixFrom';
import { Property } from './Property';
import { type SlotTimeline, Timeline } from './Timeline';

/** Changes {@link SlotPose.deform} to deform a {@link VertexAttachment}. */
export class DeformTimeline extends CurveTimeline implements SlotTimeline {
  readonly slotIndex: number;
  readonly attachment: VertexAttachment;
  /** The vertices for each frame. */
  vertices: Array<NumberArrayLike>;

  constructor(frameCount: number, bezierCount: number, slotIndex: number, attachment: VertexAttachment) {
    super(frameCount, bezierCount, `${Property.deform}|${slotIndex}|${attachment.id}`);
    this.slotIndex = slotIndex;
    this.attachment = attachment;
    this.vertices = new Array<NumberArrayLike>(frameCount);
    this.additive = true;
  }

  getFrameCount() {
    return this.frames.length;
  }

  /** Sets the time and vertices for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive.
   * @param time The frame time in seconds.
   * @param vertices Vertex positions for an unweighted VertexAttachment, or deform offsets if it has weights. */
  setFrame(frame: number, time: number, vertices: NumberArrayLike) {
    this.frames[frame] = time;
    this.vertices[frame] = vertices;
  }

  /** @param value1 Ignored (0 is used for a deform timeline).
   * @param value2 Ignored (1 is used for a deform timeline). */
  setBezier(
    bezier: number,
    frame: number,
    value: number,
    time1: number,
    _value1: number,
    cx1: number,
    cy1: number,
    cx2: number,
    cy2: number,
    time2: number,
    _value2: number,
  ) {
    const curves = this.curves;
    let i = this.getFrameCount() + bezier * BEZIER_SIZE;
    if (value === 0) curves[frame] = BEZIER + i;
    const tmpx = (time1 - cx1 * 2 + cx2) * 0.03,
      tmpy = cy2 * 0.03 - cy1 * 0.06;
    const dddx = ((cx1 - cx2) * 3 - time1 + time2) * 0.006,
      dddy = (cy1 - cy2 + 0.33333333) * 0.018;
    let ddx = tmpx * 2 + dddx,
      ddy = tmpy * 2 + dddy;
    let dx = (cx1 - time1) * 0.3 + tmpx + dddx * 0.16666667,
      dy = cy1 * 0.3 + tmpy + dddy * 0.16666667;
    let x = time1 + dx,
      y = dy;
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

  getCurvePercent(time: number, frame: number) {
    const curves = this.curves;
    let i = curves[frame];
    switch (i) {
      case LINEAR: {
        const x = this.frames[frame];
        return (time - x) / (this.frames[frame + this.getFrameEntries()] - x);
      }
      case STEPPED:
        return 0;
    }
    i -= BEZIER;
    if (curves[i] > time) {
      const x = this.frames[frame];
      return (curves[i + 1] * (time - x)) / (curves[i] - x);
    }
    const n = i + BEZIER_SIZE;
    for (i += 2; i < n; i += 2) {
      if (curves[i] >= time) {
        const x = curves[i - 2],
          y = curves[i - 1];
        return y + ((time - x) / (curves[i] - x)) * (curves[i + 1] - y);
      }
    }
    const x = curves[n - 2],
      y = curves[n - 1];
    return y + ((1 - y) * (time - x)) / (this.frames[frame + this.getFrameEntries()] - x);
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
    const slots = skeleton.slots;
    if (!this.attachment.isTimelineActive(slots, this.slotIndex, appliedPose)) return;
    const timelineSlots = this.attachment.timelineSlots;

    const frames = this.frames;
    if (time < frames[0]) {
      this.applyBeforeFirst(slots[this.slotIndex], appliedPose, alpha, from);
      for (let i = 0, n = timelineSlots.length; i < n; i++)
        this.applyBeforeFirst(slots[timelineSlots[i]], appliedPose, alpha, from);
      return;
    }

    let v1: NumberArrayLike, v2: NumberArrayLike | null, percent: number;
    if (time >= frames[frames.length - 1]) {
      percent = 0;
      v1 = this.vertices[frames.length - 1];
      v2 = null;
    } else {
      const frame = Timeline.search(frames, time);
      percent = this.getCurvePercent(time, frame);
      v1 = this.vertices[frame];
      v2 = this.vertices[frame + 1];
    }

    const vertexCount = this.vertices[0].length;
    this.applyToSlot(slots[this.slotIndex], appliedPose, v1, v2, percent, vertexCount, alpha, from, add);
    for (let i = 0, n = timelineSlots.length; i < n; i++)
      this.applyToSlot(slots[timelineSlots[i]], appliedPose, v1, v2, percent, vertexCount, alpha, from, add);
  }

  private applyBeforeFirst(slot: Slot, appliedPose: boolean, alpha: number, from: MixFrom) {
    if (!slot.bone.active) return;
    const pose = appliedPose ? slot.appliedPose : slot.pose;
    if (pose.attachment == null || pose.attachment.timelineAttachment !== this.attachment) return;
    const deform = pose.deform;
    if (deform.length === 0) from = MixFrom.setup;
    switch (from) {
      case MixFrom.setup:
        deform.length = 0;
        break;
      case MixFrom.first: {
        if (alpha === 1) {
          deform.length = 0;
          return;
        }
        const vertexCount = this.vertices[0].length;
        deform.length = vertexCount;
        const vertexAttachment = pose.attachment as VertexAttachment;
        if (vertexAttachment.bones == null) {
          const setupVertices = vertexAttachment.vertices;
          for (let i = 0; i < vertexCount; i++) deform[i] += (setupVertices[i] - deform[i]) * alpha;
        } else {
          alpha = 1 - alpha;
          for (let i = 0; i < vertexCount; i++) deform[i] *= alpha;
        }
      }
    }
  }

  private applyToSlot(
    slot: Slot,
    appliedPose: boolean,
    v1: NumberArrayLike,
    v2: NumberArrayLike | null,
    percent: number,
    vertexCount: number,
    alpha: number,
    from: MixFrom,
    add: boolean,
  ) {
    if (!slot.bone.active) return;
    const pose = appliedPose ? slot.appliedPose : slot.pose;
    if (pose.attachment == null || pose.attachment.timelineAttachment !== this.attachment) return;
    const vertexAttachment = pose.attachment as VertexAttachment;
    const deform = pose.deform;
    if (deform.length === 0) from = MixFrom.setup;
    const fromSetup = from === MixFrom.setup;
    deform.length = vertexCount;

    if (v2 == null) {
      // Time is after last frame.
      if (alpha === 1) {
        if (add && !fromSetup) {
          if (vertexAttachment.bones == null) {
            const setupVertices = vertexAttachment.vertices;
            for (let i = 0; i < vertexCount; i++) deform[i] += v1[i] - setupVertices[i];
          } else {
            for (let i = 0; i < vertexCount; i++) deform[i] += v1[i];
          }
        } else Utils.arrayCopy(v1, 0, deform, 0, vertexCount);
      } else if (fromSetup) {
        if (vertexAttachment.bones == null) {
          const setupVertices = vertexAttachment.vertices;
          for (let i = 0; i < vertexCount; i++) {
            const setup = setupVertices[i];
            deform[i] = setup + (v1[i] - setup) * alpha;
          }
        } else {
          for (let i = 0; i < vertexCount; i++) deform[i] = v1[i] * alpha;
        }
      } else if (add) {
        if (vertexAttachment.bones == null) {
          const setupVertices = vertexAttachment.vertices;
          for (let i = 0; i < vertexCount; i++) deform[i] += (v1[i] - setupVertices[i]) * alpha;
        } else {
          for (let i = 0; i < vertexCount; i++) deform[i] += v1[i] * alpha;
        }
      } else {
        for (let i = 0; i < vertexCount; i++) deform[i] += (v1[i] - deform[i]) * alpha;
      }
      return;
    }

    // Between frames.
    if (alpha === 1) {
      if (add && !fromSetup) {
        if (vertexAttachment.bones == null) {
          const setupVertices = vertexAttachment.vertices;
          for (let i = 0; i < vertexCount; i++) {
            const prev = v1[i];
            deform[i] += prev + (v2[i] - prev) * percent - setupVertices[i];
          }
        } else {
          for (let i = 0; i < vertexCount; i++) {
            const prev = v1[i];
            deform[i] += prev + (v2[i] - prev) * percent;
          }
        }
      } else if (percent === 0) Utils.arrayCopy(v1, 0, deform, 0, vertexCount);
      else {
        for (let i = 0; i < vertexCount; i++) {
          const prev = v1[i];
          deform[i] = prev + (v2[i] - prev) * percent;
        }
      }
    } else if (fromSetup) {
      if (vertexAttachment.bones == null) {
        const setupVertices = vertexAttachment.vertices;
        for (let i = 0; i < vertexCount; i++) {
          const prev = v1[i],
            setup = setupVertices[i];
          deform[i] = setup + (prev + (v2[i] - prev) * percent - setup) * alpha;
        }
      } else {
        for (let i = 0; i < vertexCount; i++) {
          const prev = v1[i];
          deform[i] = (prev + (v2[i] - prev) * percent) * alpha;
        }
      }
    } else if (add) {
      if (vertexAttachment.bones == null) {
        const setupVertices = vertexAttachment.vertices;
        for (let i = 0; i < vertexCount; i++) {
          const prev = v1[i];
          deform[i] += (prev + (v2[i] - prev) * percent - setupVertices[i]) * alpha;
        }
      } else {
        for (let i = 0; i < vertexCount; i++) {
          const prev = v1[i];
          deform[i] += (prev + (v2[i] - prev) * percent) * alpha;
        }
      }
    } else {
      for (let i = 0; i < vertexCount; i++) {
        const prev = v1[i];
        deform[i] += (prev + (v2[i] - prev) * percent - deform[i]) * alpha;
      }
    }
  }
}
