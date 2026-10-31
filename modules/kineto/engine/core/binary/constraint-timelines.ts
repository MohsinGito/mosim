import {
  IkConstraintTimeline,
  PathConstraintMixTimeline,
  PathConstraintPositionTimeline,
  PathConstraintSpacingTimeline,
  PhysicsConstraintDampingTimeline,
  PhysicsConstraintGravityTimeline,
  PhysicsConstraintInertiaTimeline,
  PhysicsConstraintMassTimeline,
  PhysicsConstraintMixTimeline,
  PhysicsConstraintResetTimeline,
  PhysicsConstraintStrengthTimeline,
  PhysicsConstraintWindTimeline,
  SliderMixTimeline,
  SliderTimeline,
  type Timeline,
  TransformConstraintTimeline,
} from '../animation/index';
import { PathConstraintData, PositionMode, SpacingMode } from '../PathConstraintData';
import { SkeletonData } from '../SkeletonData';
import type { BinaryInput } from './BinaryInput';
import {
  PATH_POSITION,
  PATH_SPACING,
  PATH_MIX,
  PHYSICS_INERTIA,
  PHYSICS_STRENGTH,
  PHYSICS_DAMPING,
  PHYSICS_MASS,
  PHYSICS_WIND,
  PHYSICS_GRAVITY,
  PHYSICS_MIX,
  PHYSICS_RESET,
  SLIDER_TIME,
  SLIDER_MIX,
  CURVE_STEPPED,
  CURVE_BEZIER,
  readTimeline,
  setBezier,
} from './timelines';

export function readBinaryConstraintTimelines(
  input: BinaryInput,
  skeletonData: SkeletonData,
  timelines: Timeline[],
  scale: number,
) {
  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const index = input.readInt(true),
      frameCount = input.readInt(true),
      frameLast = frameCount - 1;
    const timeline = new IkConstraintTimeline(frameCount, input.readInt(true), index);
    let flags = input.readByte();
    let time = input.readFloat(),
      mix = (flags & 1) !== 0 ? ((flags & 2) !== 0 ? input.readFloat() : 1) : 0;
    let softness = (flags & 4) !== 0 ? input.readFloat() * scale : 0;
    for (let frame = 0, bezier = 0; ; frame++) {
      timeline.setFrame(frame, time, mix, softness, (flags & 8) !== 0 ? 1 : -1, (flags & 16) !== 0, (flags & 32) !== 0);
      if (frame === frameLast) break;
      flags = input.readByte();
      const time2 = input.readFloat(),
        mix2 = (flags & 1) !== 0 ? ((flags & 2) !== 0 ? input.readFloat() : 1) : 0;
      const softness2 = (flags & 4) !== 0 ? input.readFloat() * scale : 0;
      if ((flags & 64) !== 0) {
        timeline.setStepped(frame);
      } else if ((flags & 128) !== 0) {
        setBezier(input, timeline, bezier++, frame, 0, time, time2, mix, mix2, 1);
        setBezier(input, timeline, bezier++, frame, 1, time, time2, softness, softness2, scale);
      }
      time = time2;
      mix = mix2;
      softness = softness2;
    }
    timelines.push(timeline);
  }

  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const index = input.readInt(true),
      frameCount = input.readInt(true),
      frameLast = frameCount - 1;
    const timeline = new TransformConstraintTimeline(frameCount, input.readInt(true), index);
    let time = input.readFloat(),
      mixRotate = input.readFloat(),
      mixX = input.readFloat(),
      mixY = input.readFloat(),
      mixScaleX = input.readFloat(),
      mixScaleY = input.readFloat(),
      mixShearY = input.readFloat();
    for (let frame = 0, bezier = 0; ; frame++) {
      timeline.setFrame(frame, time, mixRotate, mixX, mixY, mixScaleX, mixScaleY, mixShearY);
      if (frame === frameLast) break;
      const time2 = input.readFloat(),
        mixRotate2 = input.readFloat(),
        mixX2 = input.readFloat(),
        mixY2 = input.readFloat(),
        mixScaleX2 = input.readFloat(),
        mixScaleY2 = input.readFloat(),
        mixShearY2 = input.readFloat();
      switch (input.readByte()) {
        case CURVE_STEPPED:
          timeline.setStepped(frame);
          break;
        case CURVE_BEZIER:
          setBezier(input, timeline, bezier++, frame, 0, time, time2, mixRotate, mixRotate2, 1);
          setBezier(input, timeline, bezier++, frame, 1, time, time2, mixX, mixX2, 1);
          setBezier(input, timeline, bezier++, frame, 2, time, time2, mixY, mixY2, 1);
          setBezier(input, timeline, bezier++, frame, 3, time, time2, mixScaleX, mixScaleX2, 1);
          setBezier(input, timeline, bezier++, frame, 4, time, time2, mixScaleY, mixScaleY2, 1);
          setBezier(input, timeline, bezier++, frame, 5, time, time2, mixShearY, mixShearY2, 1);
      }
      time = time2;
      mixRotate = mixRotate2;
      mixX = mixX2;
      mixY = mixY2;
      mixScaleX = mixScaleX2;
      mixScaleY = mixScaleY2;
      mixShearY = mixShearY2;
    }
    timelines.push(timeline);
  }

  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const index = input.readInt(true);
    const data = skeletonData.constraints[index] as PathConstraintData;
    for (let ii = 0, nn = input.readInt(true); ii < nn; ii++) {
      const type = input.readByte(),
        frameCount = input.readInt(true),
        bezierCount = input.readInt(true);
      switch (type) {
        case PATH_POSITION:
          readTimeline(
            input,
            timelines,
            new PathConstraintPositionTimeline(frameCount, bezierCount, index),
            data.positionMode === PositionMode.Fixed ? scale : 1,
          );
          break;
        case PATH_SPACING:
          readTimeline(
            input,
            timelines,
            new PathConstraintSpacingTimeline(frameCount, bezierCount, index),
            data.spacingMode === SpacingMode.Length || data.spacingMode === SpacingMode.Fixed ? scale : 1,
          );
          break;
        case PATH_MIX: {
          const timeline = new PathConstraintMixTimeline(frameCount, bezierCount, index);
          let time = input.readFloat(),
            mixRotate = input.readFloat(),
            mixX = input.readFloat(),
            mixY = input.readFloat();
          for (let frame = 0, bezier = 0, frameLast = timeline.getFrameCount() - 1; ; frame++) {
            timeline.setFrame(frame, time, mixRotate, mixX, mixY);
            if (frame === frameLast) break;
            const time2 = input.readFloat(),
              mixRotate2 = input.readFloat(),
              mixX2 = input.readFloat(),
              mixY2 = input.readFloat();
            switch (input.readByte()) {
              case CURVE_STEPPED:
                timeline.setStepped(frame);
                break;
              case CURVE_BEZIER:
                setBezier(input, timeline, bezier++, frame, 0, time, time2, mixRotate, mixRotate2, 1);
                setBezier(input, timeline, bezier++, frame, 1, time, time2, mixX, mixX2, 1);
                setBezier(input, timeline, bezier++, frame, 2, time, time2, mixY, mixY2, 1);
            }
            time = time2;
            mixRotate = mixRotate2;
            mixX = mixX2;
            mixY = mixY2;
          }
          timelines.push(timeline);
        }
      }
    }
  }

  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const index = input.readInt(true) - 1;
    for (let ii = 0, nn = input.readInt(true); ii < nn; ii++) {
      const type = input.readByte(),
        frameCount = input.readInt(true);
      if (type === PHYSICS_RESET) {
        const timeline = new PhysicsConstraintResetTimeline(frameCount, index);
        for (let frame = 0; frame < frameCount; frame++) timeline.setFrame(frame, input.readFloat());
        timelines.push(timeline);
        continue;
      }
      const bezierCount = input.readInt(true);
      switch (type) {
        case PHYSICS_INERTIA:
          readTimeline(input, timelines, new PhysicsConstraintInertiaTimeline(frameCount, bezierCount, index), 1);
          break;
        case PHYSICS_STRENGTH:
          readTimeline(input, timelines, new PhysicsConstraintStrengthTimeline(frameCount, bezierCount, index), 1);
          break;
        case PHYSICS_DAMPING:
          readTimeline(input, timelines, new PhysicsConstraintDampingTimeline(frameCount, bezierCount, index), 1);
          break;
        case PHYSICS_MASS:
          readTimeline(input, timelines, new PhysicsConstraintMassTimeline(frameCount, bezierCount, index), 1);
          break;
        case PHYSICS_WIND:
          readTimeline(input, timelines, new PhysicsConstraintWindTimeline(frameCount, bezierCount, index), 1);
          break;
        case PHYSICS_GRAVITY:
          readTimeline(input, timelines, new PhysicsConstraintGravityTimeline(frameCount, bezierCount, index), 1);
          break;
        case PHYSICS_MIX:
          readTimeline(input, timelines, new PhysicsConstraintMixTimeline(frameCount, bezierCount, index), 1);
          break;
        default:
          throw new Error('Unknown physics timeline type.');
      }
    }
  }

  for (let i = 0, n = input.readInt(true); i < n; i++) {
    const index = input.readInt(true);
    for (let ii = 0, nn = input.readInt(true); ii < nn; ii++) {
      const type = input.readByte(),
        frameCount = input.readInt(true),
        bezierCount = input.readInt(true);
      switch (type) {
        case SLIDER_TIME:
          readTimeline(input, timelines, new SliderTimeline(frameCount, bezierCount, index), 1);
          break;
        case SLIDER_MIX:
          readTimeline(input, timelines, new SliderMixTimeline(frameCount, bezierCount, index), 1);
          break;
        default:
          throw new Error(`Uknown slider type: ${type}`);
      }
    }
  }
}
