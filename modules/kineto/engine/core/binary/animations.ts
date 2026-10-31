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
import { SequenceModeValues } from '../attachments/Sequence';
import { Event } from '../animation/index';
import { SkeletonData } from '../SkeletonData';
import { type NumberArrayLike, Utils } from '../Utils';
import { Color } from '../Color';
import type { SkeletonBinary } from '../SkeletonBinary';
import type { BinaryInput } from './BinaryInput';
import { readBinaryConstraintTimelines } from './constraint-timelines';
import {
  BONE_ROTATE,
  BONE_TRANSLATE,
  BONE_TRANSLATEX,
  BONE_TRANSLATEY,
  BONE_SCALE,
  BONE_SCALEX,
  BONE_SCALEY,
  BONE_SHEAR,
  BONE_SHEARX,
  BONE_SHEARY,
  BONE_INHERIT,
  SLOT_ATTACHMENT,
  SLOT_RGBA,
  SLOT_RGB,
  SLOT_RGBA2,
  SLOT_RGB2,
  SLOT_ALPHA,
  ATTACHMENT_DEFORM,
  ATTACHMENT_SEQUENCE,
  CURVE_STEPPED,
  CURVE_BEZIER,
  readDrawOrder,
  readTimeline,
  setBezier,
} from './timelines';

export function readBinaryAnimation(
  binary: SkeletonBinary,
  input: BinaryInput,
  name: string,
  skeletonData: SkeletonData,
  nonessential: boolean,
): Animation {
  input.readInt(true);
  const timelines: Timeline[] = [];
  const scale = binary.scale;

  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const slotIndex = input.readInt(true);
    for (let ii = 0, nn = input.readInt(true); ii < nn; ii++) {
      const timelineType = input.readByte();
      const frameCount = input.readInt(true);
      const frameLast = frameCount - 1;
      switch (timelineType) {
        case SLOT_ATTACHMENT: {
          const timeline = new AttachmentTimeline(frameCount, slotIndex);
          for (let frame = 0; frame < frameCount; frame++)
            timeline.setFrame(frame, input.readFloat(), input.readStringRef());
          timelines.push(timeline);
          break;
        }
        case SLOT_RGBA: {
          const bezierCount = input.readInt(true);
          const timeline = new RGBATimeline(frameCount, bezierCount, slotIndex);

          let time = input.readFloat();
          let r = input.readUnsignedByte() / 255.0;
          let g = input.readUnsignedByte() / 255.0;
          let b = input.readUnsignedByte() / 255.0;
          let a = input.readUnsignedByte() / 255.0;

          for (let frame = 0, bezier = 0; ; frame++) {
            timeline.setFrame(frame, time, r, g, b, a);
            if (frame === frameLast) break;

            const time2 = input.readFloat();
            const r2 = input.readUnsignedByte() / 255.0;
            const g2 = input.readUnsignedByte() / 255.0;
            const b2 = input.readUnsignedByte() / 255.0;
            const a2 = input.readUnsignedByte() / 255.0;

            switch (input.readByte()) {
              case CURVE_STEPPED:
                timeline.setStepped(frame);
                break;
              case CURVE_BEZIER:
                setBezier(input, timeline, bezier++, frame, 0, time, time2, r, r2, 1);
                setBezier(input, timeline, bezier++, frame, 1, time, time2, g, g2, 1);
                setBezier(input, timeline, bezier++, frame, 2, time, time2, b, b2, 1);
                setBezier(input, timeline, bezier++, frame, 3, time, time2, a, a2, 1);
            }
            time = time2;
            r = r2;
            g = g2;
            b = b2;
            a = a2;
          }
          timelines.push(timeline);
          break;
        }
        case SLOT_RGB: {
          const bezierCount = input.readInt(true);
          const timeline = new RGBTimeline(frameCount, bezierCount, slotIndex);

          let time = input.readFloat();
          let r = input.readUnsignedByte() / 255.0;
          let g = input.readUnsignedByte() / 255.0;
          let b = input.readUnsignedByte() / 255.0;

          for (let frame = 0, bezier = 0; ; frame++) {
            timeline.setFrame(frame, time, r, g, b);
            if (frame === frameLast) break;

            const time2 = input.readFloat();
            const r2 = input.readUnsignedByte() / 255.0;
            const g2 = input.readUnsignedByte() / 255.0;
            const b2 = input.readUnsignedByte() / 255.0;

            switch (input.readByte()) {
              case CURVE_STEPPED:
                timeline.setStepped(frame);
                break;
              case CURVE_BEZIER:
                setBezier(input, timeline, bezier++, frame, 0, time, time2, r, r2, 1);
                setBezier(input, timeline, bezier++, frame, 1, time, time2, g, g2, 1);
                setBezier(input, timeline, bezier++, frame, 2, time, time2, b, b2, 1);
            }
            time = time2;
            r = r2;
            g = g2;
            b = b2;
          }
          timelines.push(timeline);
          break;
        }
        case SLOT_RGBA2: {
          const bezierCount = input.readInt(true);
          const timeline = new RGBA2Timeline(frameCount, bezierCount, slotIndex);

          let time = input.readFloat();
          let r = input.readUnsignedByte() / 255.0;
          let g = input.readUnsignedByte() / 255.0;
          let b = input.readUnsignedByte() / 255.0;
          let a = input.readUnsignedByte() / 255.0;
          let r2 = input.readUnsignedByte() / 255.0;
          let g2 = input.readUnsignedByte() / 255.0;
          let b2 = input.readUnsignedByte() / 255.0;

          for (let frame = 0, bezier = 0; ; frame++) {
            timeline.setFrame(frame, time, r, g, b, a, r2, g2, b2);
            if (frame === frameLast) break;
            const time2 = input.readFloat();
            const nr = input.readUnsignedByte() / 255.0;
            const ng = input.readUnsignedByte() / 255.0;
            const nb = input.readUnsignedByte() / 255.0;
            const na = input.readUnsignedByte() / 255.0;
            const nr2 = input.readUnsignedByte() / 255.0;
            const ng2 = input.readUnsignedByte() / 255.0;
            const nb2 = input.readUnsignedByte() / 255.0;

            switch (input.readByte()) {
              case CURVE_STEPPED:
                timeline.setStepped(frame);
                break;
              case CURVE_BEZIER:
                setBezier(input, timeline, bezier++, frame, 0, time, time2, r, nr, 1);
                setBezier(input, timeline, bezier++, frame, 1, time, time2, g, ng, 1);
                setBezier(input, timeline, bezier++, frame, 2, time, time2, b, nb, 1);
                setBezier(input, timeline, bezier++, frame, 3, time, time2, a, na, 1);
                setBezier(input, timeline, bezier++, frame, 4, time, time2, r2, nr2, 1);
                setBezier(input, timeline, bezier++, frame, 5, time, time2, g2, ng2, 1);
                setBezier(input, timeline, bezier++, frame, 6, time, time2, b2, nb2, 1);
            }
            time = time2;
            r = nr;
            g = ng;
            b = nb;
            a = na;
            r2 = nr2;
            g2 = ng2;
            b2 = nb2;
          }
          timelines.push(timeline);
          break;
        }
        case SLOT_RGB2: {
          const bezierCount = input.readInt(true);
          const timeline = new RGB2Timeline(frameCount, bezierCount, slotIndex);

          let time = input.readFloat();
          let r = input.readUnsignedByte() / 255.0;
          let g = input.readUnsignedByte() / 255.0;
          let b = input.readUnsignedByte() / 255.0;
          let r2 = input.readUnsignedByte() / 255.0;
          let g2 = input.readUnsignedByte() / 255.0;
          let b2 = input.readUnsignedByte() / 255.0;

          for (let frame = 0, bezier = 0; ; frame++) {
            timeline.setFrame(frame, time, r, g, b, r2, g2, b2);
            if (frame === frameLast) break;
            const time2 = input.readFloat();
            const nr = input.readUnsignedByte() / 255.0;
            const ng = input.readUnsignedByte() / 255.0;
            const nb = input.readUnsignedByte() / 255.0;
            const nr2 = input.readUnsignedByte() / 255.0;
            const ng2 = input.readUnsignedByte() / 255.0;
            const nb2 = input.readUnsignedByte() / 255.0;

            switch (input.readByte()) {
              case CURVE_STEPPED:
                timeline.setStepped(frame);
                break;
              case CURVE_BEZIER:
                setBezier(input, timeline, bezier++, frame, 0, time, time2, r, nr, 1);
                setBezier(input, timeline, bezier++, frame, 1, time, time2, g, ng, 1);
                setBezier(input, timeline, bezier++, frame, 2, time, time2, b, nb, 1);
                setBezier(input, timeline, bezier++, frame, 3, time, time2, r2, nr2, 1);
                setBezier(input, timeline, bezier++, frame, 4, time, time2, g2, ng2, 1);
                setBezier(input, timeline, bezier++, frame, 5, time, time2, b2, nb2, 1);
            }
            time = time2;
            r = nr;
            g = ng;
            b = nb;
            r2 = nr2;
            g2 = ng2;
            b2 = nb2;
          }
          timelines.push(timeline);
          break;
        }
        case SLOT_ALPHA: {
          const timeline = new AlphaTimeline(frameCount, input.readInt(true), slotIndex);
          let time = input.readFloat(),
            a = input.readUnsignedByte() / 255;
          for (let frame = 0, bezier = 0; ; frame++) {
            timeline.setFrame(frame, time, a);
            if (frame === frameLast) break;
            const time2 = input.readFloat();
            const a2 = input.readUnsignedByte() / 255;
            switch (input.readByte()) {
              case CURVE_STEPPED:
                timeline.setStepped(frame);
                break;
              case CURVE_BEZIER:
                setBezier(input, timeline, bezier++, frame, 0, time, time2, a, a2, 1);
            }
            time = time2;
            a = a2;
          }
          timelines.push(timeline);
        }
      }
    }
  }

  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const boneIndex = input.readInt(true);
    for (let ii = 0, nn = input.readInt(true); ii < nn; ii++) {
      const type = input.readByte(),
        frameCount = input.readInt(true);
      if (type === BONE_INHERIT) {
        const timeline = new InheritTimeline(frameCount, boneIndex);
        for (let frame = 0; frame < frameCount; frame++) {
          timeline.setFrame(frame, input.readFloat(), input.readByte());
        }
        timelines.push(timeline);
        continue;
      }
      const bezierCount = input.readInt(true);
      switch (type) {
        case BONE_ROTATE:
          readTimeline(input, timelines, new RotateTimeline(frameCount, bezierCount, boneIndex), 1);
          break;
        case BONE_TRANSLATE:
          readTimeline(input, timelines, new TranslateTimeline(frameCount, bezierCount, boneIndex), scale);
          break;
        case BONE_TRANSLATEX:
          readTimeline(input, timelines, new TranslateXTimeline(frameCount, bezierCount, boneIndex), scale);
          break;
        case BONE_TRANSLATEY:
          readTimeline(input, timelines, new TranslateYTimeline(frameCount, bezierCount, boneIndex), scale);
          break;
        case BONE_SCALE:
          readTimeline(input, timelines, new ScaleTimeline(frameCount, bezierCount, boneIndex), 1);
          break;
        case BONE_SCALEX:
          readTimeline(input, timelines, new ScaleXTimeline(frameCount, bezierCount, boneIndex), 1);
          break;
        case BONE_SCALEY:
          readTimeline(input, timelines, new ScaleYTimeline(frameCount, bezierCount, boneIndex), 1);
          break;
        case BONE_SHEAR:
          readTimeline(input, timelines, new ShearTimeline(frameCount, bezierCount, boneIndex), 1);
          break;
        case BONE_SHEARX:
          readTimeline(input, timelines, new ShearXTimeline(frameCount, bezierCount, boneIndex), 1);
          break;
        case BONE_SHEARY:
          readTimeline(input, timelines, new ShearYTimeline(frameCount, bezierCount, boneIndex), 1);
          break;
      }
    }
  }

  readBinaryConstraintTimelines(input, skeletonData, timelines, scale);

  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const skin = skeletonData.skins[input.readInt(true)];
    for (let ii = 0, nn = input.readInt(true); ii < nn; ii++) {
      const slotIndex = input.readInt(true);
      for (let iii = 0, nnn = input.readInt(true); iii < nnn; iii++) {
        const attachmentName = input.readStringRef();
        if (!attachmentName) throw new Error('attachmentName must not be null.');
        const attachment = skin.getAttachment(slotIndex, attachmentName);
        const timelineType = input.readByte();
        const frameCount = input.readInt(true);
        const frameLast = frameCount - 1;

        switch (timelineType) {
          case ATTACHMENT_DEFORM: {
            const vertexAttachment = attachment as VertexAttachment;
            const weighted = vertexAttachment.bones;
            const vertices = vertexAttachment.vertices;
            const deformLength = weighted ? (vertices.length / 3) * 2 : vertices.length;

            const bezierCount = input.readInt(true);
            const timeline = new DeformTimeline(frameCount, bezierCount, slotIndex, vertexAttachment);

            let time = input.readFloat();
            for (let frame = 0, bezier = 0; ; frame++) {
              let deform: NumberArrayLike;
              let end = input.readInt(true);
              if (end === 0) deform = weighted ? Utils.newFloatArray(deformLength) : vertices;
              else {
                deform = Utils.newFloatArray(deformLength);
                const start = input.readInt(true);
                end += start;
                if (scale === 1) {
                  for (let v = start; v < end; v++) deform[v] = input.readFloat();
                } else {
                  for (let v = start; v < end; v++) deform[v] = input.readFloat() * scale;
                }
                if (!weighted) {
                  for (let v = 0, vn = deform.length; v < vn; v++) deform[v] += vertices[v];
                }
              }

              timeline.setFrame(frame, time, deform);
              if (frame === frameLast) break;
              const time2 = input.readFloat();
              switch (input.readByte()) {
                case CURVE_STEPPED:
                  timeline.setStepped(frame);
                  break;
                case CURVE_BEZIER:
                  setBezier(input, timeline, bezier++, frame, 0, time, time2, 0, 1, 1);
              }
              time = time2;
            }
            timelines.push(timeline);
            break;
          }
          case ATTACHMENT_SEQUENCE: {
            const timeline = new SequenceTimeline(frameCount, slotIndex, attachment as Attachment);
            for (let frame = 0; frame < frameCount; frame++) {
              const time = input.readFloat();
              const modeAndIndex = input.readInt32();
              timeline.setFrame(
                frame,
                time,
                SequenceModeValues[modeAndIndex & 0xf],
                modeAndIndex >> 4,
                input.readFloat(),
              );
            }
            timelines.push(timeline);
            break;
          }
        }
      }
    }
  }

  const slotCount = skeletonData.slots.length;
  const drawOrderCount = input.readInt(true);
  if (drawOrderCount > 0) {
    const timeline = new DrawOrderTimeline(drawOrderCount);
    for (let i = 0; i < drawOrderCount; i++) timeline.setFrame(i, input.readFloat(), readDrawOrder(input, slotCount));
    timelines.push(timeline);
  }

  const folderCount = input.readInt(true);
  for (let i = 0; i < folderCount; i++) {
    const folderSlotCount = input.readInt(true);
    const folderSlots = new Array<number>(folderSlotCount);
    for (let ii = 0; ii < folderSlotCount; ii++) folderSlots[ii] = input.readInt(true);
    const keyCount = input.readInt(true);
    const timeline = new DrawOrderFolderTimeline(keyCount, folderSlots, slotCount);
    for (let ii = 0; ii < keyCount; ii++)
      timeline.setFrame(ii, input.readFloat(), readDrawOrder(input, folderSlotCount));
    timelines.push(timeline);
  }

  const eventCount = input.readInt(true);
  if (eventCount > 0) {
    const timeline = new EventTimeline(eventCount);
    for (let i = 0; i < eventCount; i++) {
      const time = input.readFloat();
      const eventData = skeletonData.events[input.readInt(true)];
      const event = new Event(time, eventData);
      event.intValue = input.readInt(false);
      event.floatValue = input.readFloat();
      event.stringValue = input.readString();
      if (event.stringValue == null) event.stringValue = eventData.setupPose.stringValue;
      if (event.data.audioPath) {
        event.volume = input.readFloat();
        event.balance = input.readFloat();
      }
      timeline.setFrame(i, event);
    }
    timelines.push(timeline);
  }

  let duration = 0;
  for (let i = 0, n = timelines.length; i < n; i++) duration = Math.max(duration, timelines[i].getDuration());
  const animation = new Animation(name, timelines, duration);
  if (nonessential) Color.rgba8888ToColor(animation.color, input.readInt32());
  return animation;
}
