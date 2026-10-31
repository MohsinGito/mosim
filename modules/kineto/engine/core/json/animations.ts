import {
  AlphaTimeline,
  Animation,
  AttachmentTimeline,
  DeformTimeline,
  DrawOrderFolderTimeline,
  DrawOrderTimeline,
  EventTimeline,
  InheritTimeline,
  RGB2Timeline,
  RGBA2Timeline,
  RGBATimeline,
  RGBTimeline,
  RotateTimeline,
  ScaleTimeline,
  ScaleXTimeline,
  ScaleYTimeline,
  SequenceTimeline,
  ShearTimeline,
  ShearXTimeline,
  ShearYTimeline,
  type Timeline,
  TranslateTimeline,
  TranslateXTimeline,
  TranslateYTimeline,
} from '../animation/index';
import type { Attachment, VertexAttachment } from '../attachments/Attachment';
import { SequenceMode } from '../attachments/Sequence';
import { Inherit } from '../BoneData';
import { Event } from '../animation/index';
import { SkeletonData } from '../SkeletonData';
import { type NumberArrayLike, Utils } from '../Utils';
import { Color } from '../Color';
import type { DrawOrderKeysType } from './timelines';
import type { SkeletonJson } from '../SkeletonJson';
import { readJsonConstraintTimelines } from './constraint-timelines';
import { getValue, readCurve, readDrawOrder, readTimeline1, readTimeline2 } from './timelines';

export function readJsonAnimation(json: SkeletonJson, map: any, name: string, skeletonData: SkeletonData) {
  const scale = json.scale;
  const timelines: Timeline[] = [];

  if (map.slots) {
    for (const slotName in map.slots) {
      const slotMap = map.slots[slotName];
      const slot = skeletonData.findSlot(slotName);
      if (!slot) throw new Error(`Slot not found: ${slotName}`);
      const slotIndex = slot.index;
      for (const timelineName in slotMap) {
        const timelineMap = slotMap[timelineName];
        if (!timelineMap) continue;
        const frames = timelineMap.length;

        switch (timelineName) {
          case 'attachment': {
            const timeline = new AttachmentTimeline(frames, slotIndex);
            for (let frame = 0; frame < frames; frame++) {
              const keyMap = timelineMap[frame];
              timeline.setFrame(frame, getValue(keyMap, 'time', 0), getValue(keyMap, 'name', null));
            }
            timelines.push(timeline);
            break;
          }
          case 'rgba': {
            const timeline = new RGBATimeline(frames, frames << 2, slotIndex);
            let keyMap = timelineMap[0];
            let time = getValue(keyMap, 'time', 0);
            let color = Color.fromString(keyMap.color);

            for (let frame = 0, bezier = 0; ; frame++) {
              timeline.setFrame(frame, time, color.r, color.g, color.b, color.a);
              const nextMap = timelineMap[frame + 1];
              if (!nextMap) {
                timeline.shrink(bezier);
                break;
              }
              const time2 = getValue(nextMap, 'time', 0);
              const newColor = Color.fromString(nextMap.color);
              const curve = keyMap.curve;
              if (curve) {
                bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, color.r, newColor.r, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, color.g, newColor.g, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 2, time, time2, color.b, newColor.b, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 3, time, time2, color.a, newColor.a, 1);
              }
              time = time2;
              color = newColor;
              keyMap = nextMap;
            }

            timelines.push(timeline);
            break;
          }
          case 'rgb': {
            const timeline = new RGBTimeline(frames, frames * 3, slotIndex);
            let keyMap = timelineMap[0];
            let time = getValue(keyMap, 'time', 0);
            let color = Color.fromString(keyMap.color);

            for (let frame = 0, bezier = 0; ; frame++) {
              timeline.setFrame(frame, time, color.r, color.g, color.b);
              const nextMap = timelineMap[frame + 1];
              if (!nextMap) {
                timeline.shrink(bezier);
                break;
              }
              const time2 = getValue(nextMap, 'time', 0);
              const newColor = Color.fromString(nextMap.color);
              const curve = keyMap.curve;
              if (curve) {
                bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, color.r, newColor.r, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, color.g, newColor.g, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 2, time, time2, color.b, newColor.b, 1);
              }
              time = time2;
              color = newColor;
              keyMap = nextMap;
            }

            timelines.push(timeline);
            break;
          }
          case 'alpha': {
            readTimeline1(timelines, timelineMap, new AlphaTimeline(frames, frames, slotIndex), 0, 1);
            break;
          }
          case 'rgba2': {
            const timeline = new RGBA2Timeline(frames, frames * 7, slotIndex);

            let keyMap = timelineMap[0];
            let time = getValue(keyMap, 'time', 0);
            let color = Color.fromString(keyMap.light);
            let color2 = Color.fromString(keyMap.dark);

            for (let frame = 0, bezier = 0; ; frame++) {
              timeline.setFrame(frame, time, color.r, color.g, color.b, color.a, color2.r, color2.g, color2.b);
              const nextMap = timelineMap[frame + 1];
              if (!nextMap) {
                timeline.shrink(bezier);
                break;
              }
              const time2 = getValue(nextMap, 'time', 0);
              const newColor = Color.fromString(nextMap.light);
              const newColor2 = Color.fromString(nextMap.dark);
              const curve = keyMap.curve;
              if (curve) {
                bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, color.r, newColor.r, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, color.g, newColor.g, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 2, time, time2, color.b, newColor.b, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 3, time, time2, color.a, newColor.a, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 4, time, time2, color2.r, newColor2.r, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 5, time, time2, color2.g, newColor2.g, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 6, time, time2, color2.b, newColor2.b, 1);
              }
              time = time2;
              color = newColor;
              color2 = newColor2;
              keyMap = nextMap;
            }

            timelines.push(timeline);
            break;
          }
          case 'rgb2': {
            const timeline = new RGB2Timeline(frames, frames * 6, slotIndex);

            let keyMap = timelineMap[0];
            let time = getValue(keyMap, 'time', 0);
            let color = Color.fromString(keyMap.light);
            let color2 = Color.fromString(keyMap.dark);

            for (let frame = 0, bezier = 0; ; frame++) {
              timeline.setFrame(frame, time, color.r, color.g, color.b, color2.r, color2.g, color2.b);
              const nextMap = timelineMap[frame + 1];
              if (!nextMap) {
                timeline.shrink(bezier);
                break;
              }
              const time2 = getValue(nextMap, 'time', 0);
              const newColor = Color.fromString(nextMap.light);
              const newColor2 = Color.fromString(nextMap.dark);
              const curve = keyMap.curve;
              if (curve) {
                bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, color.r, newColor.r, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, color.g, newColor.g, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 2, time, time2, color.b, newColor.b, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 3, time, time2, color2.r, newColor2.r, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 4, time, time2, color2.g, newColor2.g, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 5, time, time2, color2.b, newColor2.b, 1);
              }
              time = time2;
              color = newColor;
              color2 = newColor2;
              keyMap = nextMap;
            }

            timelines.push(timeline);
            break;
          }
          default:
            throw new Error(`Invalid timeline type for a slot: ${timelineMap.name} (${slotMap.name})`);
        }
      }
    }
  }

  if (map.bones) {
    for (const boneName in map.bones) {
      const boneMap = map.bones[boneName];
      const bone = skeletonData.findBone(boneName);
      if (!bone) throw new Error(`Bone not found: ${boneName}`);
      const boneIndex = bone.index;
      for (const timelineName in boneMap) {
        const timelineMap = boneMap[timelineName];
        const frames = timelineMap.length;
        if (frames === 0) continue;

        switch (timelineName) {
          case 'rotate':
            readTimeline1(timelines, timelineMap, new RotateTimeline(frames, frames, boneIndex), 0, 1);
            break;
          case 'translate':
            readTimeline2(
              timelines,
              timelineMap,
              new TranslateTimeline(frames, frames << 1, boneIndex),
              'x',
              'y',
              0,
              scale,
            );
            break;
          case 'translatex':
            readTimeline1(timelines, timelineMap, new TranslateXTimeline(frames, frames, boneIndex), 0, scale);
            break;
          case 'translatey':
            readTimeline1(timelines, timelineMap, new TranslateYTimeline(frames, frames, boneIndex), 0, scale);
            break;
          case 'scale':
            readTimeline2(timelines, timelineMap, new ScaleTimeline(frames, frames << 1, boneIndex), 'x', 'y', 1, 1);
            break;
          case 'scalex':
            readTimeline1(timelines, timelineMap, new ScaleXTimeline(frames, frames, boneIndex), 1, 1);
            break;
          case 'scaley':
            readTimeline1(timelines, timelineMap, new ScaleYTimeline(frames, frames, boneIndex), 1, 1);
            break;
          case 'shear':
            readTimeline2(timelines, timelineMap, new ShearTimeline(frames, frames << 1, boneIndex), 'x', 'y', 0, 1);
            break;
          case 'shearx':
            readTimeline1(timelines, timelineMap, new ShearXTimeline(frames, frames, boneIndex), 0, 1);
            break;
          case 'sheary':
            readTimeline1(timelines, timelineMap, new ShearYTimeline(frames, frames, boneIndex), 0, 1);
            break;
          case 'inherit': {
            const timeline = new InheritTimeline(frames, bone.index);
            for (let frame = 0; frame < timelineMap.length; frame++) {
              const aFrame = timelineMap[frame];
              timeline.setFrame(
                frame,
                getValue(aFrame, 'time', 0),
                Utils.enumValue(Inherit, getValue(aFrame, 'inherit', 'Normal')),
              );
            }
            timelines.push(timeline);
            break;
          }
          default:
            throw new Error(`Invalid timeline type for a bone: ${timelineMap.name} (${boneMap.name})`);
        }
      }
    }
  }

  readJsonConstraintTimelines(map, skeletonData, timelines, scale);

  if (map.attachments) {
    for (const attachmentsName in map.attachments) {
      const attachmentsMap = map.attachments[attachmentsName];
      const skin = skeletonData.findSkin(attachmentsName);
      if (!skin) throw new Error(`Skin not found: ${attachmentsName}`);
      for (const slotMapName in attachmentsMap) {
        const slotMap = attachmentsMap[slotMapName];
        const slot = skeletonData.findSlot(slotMapName);
        if (!slot) throw new Error(`Attachment slot not found: ${slotMapName}`);
        const slotIndex = slot.index;
        for (const attachmentMapName in slotMap) {
          const attachmentMap = slotMap[attachmentMapName];
          const attachment = <VertexAttachment>skin.getAttachment(slotIndex, attachmentMapName);
          if (!attachment) throw new Error(`Timeline attachment not found: ${attachmentMapName}`);

          for (const timelineMapName in attachmentMap) {
            const timelineMap = attachmentMap[timelineMapName];
            let keyMap = timelineMap[0];
            if (!keyMap) continue;

            if (timelineMapName === 'deform') {
              const weighted = attachment.bones;
              const vertices = attachment.vertices;
              const deformLength = weighted ? (vertices.length / 3) * 2 : vertices.length;

              const timeline = new DeformTimeline(timelineMap.length, timelineMap.length, slotIndex, attachment);
              let time = getValue(keyMap, 'time', 0);
              for (let frame = 0, bezier = 0; ; frame++) {
                let deform: NumberArrayLike;
                const verticesValue: Array<number> = getValue(keyMap, 'vertices', null);
                if (!verticesValue) deform = weighted ? Utils.newFloatArray(deformLength) : vertices;
                else {
                  deform = Utils.newFloatArray(deformLength);
                  const start = <number>getValue(keyMap, 'offset', 0);
                  Utils.arrayCopy(verticesValue, 0, deform, start, verticesValue.length);
                  if (scale !== 1) {
                    for (let i = start, n = i + verticesValue.length; i < n; i++) deform[i] *= scale;
                  }
                  if (!weighted) {
                    for (let i = 0; i < deformLength; i++) deform[i] += vertices[i];
                  }
                }

                timeline.setFrame(frame, time, deform);
                const nextMap = timelineMap[frame + 1];
                if (!nextMap) {
                  timeline.shrink(bezier);
                  break;
                }
                const time2 = getValue(nextMap, 'time', 0);
                const curve = keyMap.curve;
                if (curve) bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, 0, 1, 1);
                time = time2;
                keyMap = nextMap;
              }
              timelines.push(timeline);
            } else if (timelineMapName === 'sequence') {
              const timeline = new SequenceTimeline(timelineMap.length, slotIndex, attachment as Attachment);
              let lastDelay = 0;
              for (let frame = 0; frame < timelineMap.length; frame++) {
                const delay = getValue(keyMap, 'delay', lastDelay);
                const time = getValue(keyMap, 'time', 0);
                const mode = SequenceMode[getValue(keyMap, 'mode', 'hold')] as unknown as number;
                const index = getValue(keyMap, 'index', 0);
                timeline.setFrame(frame, time, mode, index, delay);
                lastDelay = delay;
                keyMap = timelineMap[frame + 1];
              }
              timelines.push(timeline);
            }
          }
        }
      }
    }
  }

  if (map.drawOrder) {
    const timeline = new DrawOrderTimeline(map.drawOrder.length);
    const slotCount = skeletonData.slots.length;
    let frame = 0;
    for (const drawOrderMap of map.drawOrder as DrawOrderKeysType[]) {
      timeline.setFrame(
        frame++,
        getValue(drawOrderMap, 'time', 0),
        readDrawOrder(skeletonData, drawOrderMap, slotCount, null),
      );
    }
    timelines.push(timeline);
  }

  if (map.drawOrderFolder) {
    for (const timelineMap of map.drawOrderFolder) {
      const slotEntries = getValue(timelineMap, 'slots', []) as string[];
      const folderSlots = new Array<number>(slotEntries.length);
      let ii = 0;
      for (const slotEntry of slotEntries) {
        const slot = skeletonData.findSlot(slotEntry);
        if (!slot) throw new Error(`Draw order folder slot not found: ${slotEntry}`);
        folderSlots[ii++] = slot.index;
      }

      const drawOrderFolderEntries = getValue(timelineMap, 'keys', []) as DrawOrderKeysType[];
      const timeline = new DrawOrderFolderTimeline(
        drawOrderFolderEntries.length,
        folderSlots,
        skeletonData.slots.length,
      );
      let frame = 0;
      for (const drawOrderFolderMap of drawOrderFolderEntries) {
        timeline.setFrame(
          frame++,
          getValue(drawOrderFolderMap, 'time', 0),
          readDrawOrder(skeletonData, drawOrderFolderMap, folderSlots.length, folderSlots),
        );
      }
      timelines.push(timeline);
    }
  }

  if (map.events) {
    const timeline = new EventTimeline(map.events.length);
    let frame = 0;
    for (let i = 0; i < map.events.length; i++, frame++) {
      const eventMap = map.events[i];
      const data = skeletonData.findEvent(eventMap.name);
      if (!data) throw new Error(`Event not found: ${eventMap.name}`);
      const setup = data.setupPose;
      const event = new Event(Utils.toSinglePrecision(getValue(eventMap, 'time', 0)), data);
      event.intValue = getValue(eventMap, 'int', setup.intValue);
      event.floatValue = getValue(eventMap, 'float', setup.floatValue);
      event.stringValue = getValue(eventMap, 'string', setup.stringValue);
      if (event.data.audioPath) {
        event.volume = getValue(eventMap, 'volume', setup.volume);
        event.balance = getValue(eventMap, 'balance', setup.volume);
      }
      timeline.setFrame(frame, event);
    }
    timelines.push(timeline);
  }

  let duration = 0;
  for (let i = 0, n = timelines.length; i < n; i++) duration = Math.max(duration, timelines[i].getDuration());

  const animation = new Animation(name, timelines, duration);
  const color = getValue(map, 'color', null);
  if (color !== null) animation.color.setFromString(color);

  skeletonData.animations.push(animation);
}
