import { type BoneTimeline2, type CurveTimeline, type CurveTimeline1, type Timeline } from '../animation/index';
import { SkeletonData } from '../SkeletonData';

export type CurveType = [number, number, number, number] | 'stepped';
export type Timeline1KeysType = { value: number; time?: number; curve?: CurveType };
export type Timeline2KeysType = Timeline1KeysType & { x?: number; y?: number };

export function readTimeline1(
  timelines: Array<Timeline>,
  keys: Timeline1KeysType[],
  timeline: CurveTimeline1,
  defaultValue: number,
  scale: number,
) {
  let keyMap = keys[0];
  let time = keyMap.time ?? 0;
  let value = (keyMap.value ?? defaultValue) * scale;
  let bezier = 0;

  for (let frame = 0; ; frame++) {
    timeline.setFrame(frame, time, value);
    const nextMap = keys[frame + 1];
    if (!nextMap) {
      timeline.shrink(bezier);
      timelines.push(timeline);
      return;
    }
    const time2 = nextMap.time ?? 0;
    const value2 = (nextMap.value ?? defaultValue) * scale;
    if (keyMap.curve) bezier = readCurve(keyMap.curve, timeline, bezier, frame, 0, time, time2, value, value2, scale);
    time = time2;
    value = value2;
    keyMap = nextMap;
  }
}

export function readTimeline2(
  timelines: Array<Timeline>,
  keys: Timeline2KeysType[],
  timeline: BoneTimeline2,
  name1: 'x',
  name2: 'y',
  defaultValue: number,
  scale: number,
) {
  let keyMap = keys[0];
  let time = keyMap.time ?? 0;
  let value1 = (keyMap[name1] ?? defaultValue) * scale;
  let value2 = (keyMap[name2] ?? defaultValue) * scale;
  let bezier = 0;
  for (let frame = 0; ; frame++) {
    timeline.setFrame(frame, time, value1, value2);
    const nextMap = keys[frame + 1];
    if (!nextMap) {
      timeline.shrink(bezier);
      timelines.push(timeline);
      return;
    }
    const time2 = nextMap.time ?? 0;
    const nvalue1 = (nextMap[name1] ?? defaultValue) * scale;
    const nvalue2 = (nextMap[name2] ?? defaultValue) * scale;
    const curve = keyMap.curve;
    if (curve) {
      bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, value1, nvalue1, scale);
      bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, value2, nvalue2, scale);
    }
    time = time2;
    value1 = nvalue1;
    value2 = nvalue2;
    keyMap = nextMap;
  }
}

export type DrawOrderKeysType = { offsets?: { slot: string; offset: number }[] };

export function readDrawOrder(
  skeletonData: SkeletonData,
  keys: DrawOrderKeysType,
  slotCount: number,
  folderSlots: number[] | null,
): number[] | null {
  const changes = keys.offsets;
  if (!changes) return null;
  const drawOrder = new Array<number>(slotCount).fill(-1);
  const unchanged = new Array<number>(slotCount - changes.length);
  let originalIndex = 0,
    unchangedIndex = 0;
  for (const offsetMap of changes) {
    const slot = skeletonData.findSlot(offsetMap.slot);
    if (slot == null) throw new Error(`Draw order slot not found: ${offsetMap.slot}`);
    let index = 0;
    if (!folderSlots) index = slot.index;
    else {
      index = -1;
      for (let i = 0; i < slotCount; i++) {
        if (folderSlots[i] === slot.index) {
          index = i;
          break;
        }
      }
      if (index === -1) throw new Error(`Slot not in folder: ${offsetMap.slot}`);
    }

    while (originalIndex !== index) unchanged[unchangedIndex++] = originalIndex++;

    drawOrder[originalIndex + offsetMap.offset] = originalIndex++;
  }

  while (originalIndex < slotCount) unchanged[unchangedIndex++] = originalIndex++;

  for (let i = slotCount - 1; i >= 0; i--) if (drawOrder[i] === -1) drawOrder[i] = unchanged[--unchangedIndex];
  return drawOrder;
}

export function readCurve(
  curve: [number, number, number, number] | 'stepped',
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
  if (curve === 'stepped') {
    timeline.setStepped(frame);
    return bezier;
  }
  const i = value << 2;
  const cx1 = curve[i];
  const cy1 = curve[i + 1] * scale;
  const cx2 = curve[i + 2];
  const cy2 = curve[i + 3] * scale;
  timeline.setBezier(bezier, frame, value, time1, value1, cx1, cy1, cx2, cy2, time2, value2);
  return bezier + 1;
}

export function getValue(map: any, property: string, defaultValue: any) {
  return map[property] !== undefined ? map[property] : defaultValue;
}
