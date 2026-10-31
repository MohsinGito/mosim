import { type BoneTimeline2, type CurveTimeline, CurveTimeline1, type Timeline } from '../animation/index';
import type { BinaryInput } from './BinaryInput';

export function readTimeline(
  input: BinaryInput,
  timelines: Array<Timeline>,
  timeline: CurveTimeline1,
  scale: number,
): void;
export function readTimeline(
  input: BinaryInput,
  timelines: Array<Timeline>,
  timeline: BoneTimeline2,
  scale: number,
): void;
export function readTimeline(
  input: BinaryInput,
  timelines: Array<Timeline>,
  timeline: CurveTimeline1 | BoneTimeline2,
  scale: number,
): void {
  if (timeline instanceof CurveTimeline1) readTimeline1(input, timelines, timeline, scale);
  else readTimeline2(input, timelines, timeline, scale);
}

export function readTimeline1(
  input: BinaryInput,
  timelines: Array<Timeline>,
  timeline: CurveTimeline1,
  scale: number,
): void {
  let time = input.readFloat(),
    value = input.readFloat() * scale;
  for (let frame = 0, bezier = 0, frameLast = timeline.getFrameCount() - 1; ; frame++) {
    timeline.setFrame(frame, time, value);
    if (frame === frameLast) break;
    const time2 = input.readFloat(),
      value2 = input.readFloat() * scale;
    switch (input.readByte()) {
      case CURVE_STEPPED:
        timeline.setStepped(frame);
        break;
      case CURVE_BEZIER:
        setBezier(input, timeline, bezier++, frame, 0, time, time2, value, value2, scale);
    }
    time = time2;
    value = value2;
  }
  timelines.push(timeline);
}

export function readTimeline2(
  input: BinaryInput,
  timelines: Array<Timeline>,
  timeline: BoneTimeline2,
  scale: number,
): void {
  let time = input.readFloat(),
    value1 = input.readFloat() * scale,
    value2 = input.readFloat() * scale;
  for (let frame = 0, bezier = 0, frameLast = timeline.getFrameCount() - 1; ; frame++) {
    timeline.setFrame(frame, time, value1, value2);
    if (frame === frameLast) break;
    const time2 = input.readFloat(),
      nvalue1 = input.readFloat() * scale,
      nvalue2 = input.readFloat() * scale;
    switch (input.readByte()) {
      case CURVE_STEPPED:
        timeline.setStepped(frame);
        break;
      case CURVE_BEZIER:
        setBezier(input, timeline, bezier++, frame, 0, time, time2, value1, nvalue1, scale);
        setBezier(input, timeline, bezier++, frame, 1, time, time2, value2, nvalue2, scale);
    }
    time = time2;
    value1 = nvalue1;
    value2 = nvalue2;
  }
  timelines.push(timeline);
}

export function readDrawOrder(input: BinaryInput, slotCount: number): number[] | null {
  const changeCount = input.readInt(true);
  if (changeCount === 0) return null;
  const drawOrder = new Array<number>(slotCount).fill(-1);
  const unchanged = new Array<number>(slotCount - changeCount);
  let originalIndex = 0,
    unchangedIndex = 0;
  for (let i = 0; i < changeCount; i++) {
    const slotIndex = input.readInt(true);

    while (originalIndex !== slotIndex) unchanged[unchangedIndex++] = originalIndex++;

    drawOrder[originalIndex + input.readInt(true)] = originalIndex++;
  }

  while (originalIndex < slotCount) unchanged[unchangedIndex++] = originalIndex++;

  for (let i = slotCount - 1; i >= 0; i--) if (drawOrder[i] === -1) drawOrder[i] = unchanged[--unchangedIndex];
  return drawOrder;
}

export function setBezier(
  input: BinaryInput,
  timeline: CurveTimeline,
  bezier: number,
  frame: number,
  value: number,
  time1: number,
  time2: number,
  value1: number,
  value2: number,
  scale: number,
) {
  timeline.setBezier(
    bezier,
    frame,
    value,
    time1,
    value1,
    input.readFloat(),
    input.readFloat() * scale,
    input.readFloat(),
    input.readFloat() * scale,
    time2,
    value2,
  );
}

export const BONE_ROTATE = 0;
export const BONE_TRANSLATE = 1;
export const BONE_TRANSLATEX = 2;
export const BONE_TRANSLATEY = 3;
export const BONE_SCALE = 4;
export const BONE_SCALEX = 5;
export const BONE_SCALEY = 6;
export const BONE_SHEAR = 7;
export const BONE_SHEARX = 8;
export const BONE_SHEARY = 9;
export const BONE_INHERIT = 10;

export const SLOT_ATTACHMENT = 0;
export const SLOT_RGBA = 1;
export const SLOT_RGB = 2;
export const SLOT_RGBA2 = 3;
export const SLOT_RGB2 = 4;
export const SLOT_ALPHA = 5;

export const CONSTRAINT_IK = 0;
export const CONSTRAINT_PATH = 1;
export const CONSTRAINT_TRANSFORM = 2;
export const CONSTRAINT_PHYSICS = 3;
export const CONSTRAINT_SLIDER = 4;

export const ATTACHMENT_DEFORM = 0;
export const ATTACHMENT_SEQUENCE = 1;

export const PATH_POSITION = 0;
export const PATH_SPACING = 1;
export const PATH_MIX = 2;

export const PHYSICS_INERTIA = 0;
export const PHYSICS_STRENGTH = 1;
export const PHYSICS_DAMPING = 2;
export const PHYSICS_MASS = 4;
export const PHYSICS_WIND = 5;
export const PHYSICS_GRAVITY = 6;
export const PHYSICS_MIX = 7;
export const PHYSICS_RESET = 8;

export const SLIDER_TIME = 0;
export const SLIDER_MIX = 1;

export const CURVE_STEPPED = 1;
export const CURVE_BEZIER = 2;
