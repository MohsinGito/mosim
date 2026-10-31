import {
  type CurveTimeline1,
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
import { IkConstraintData } from '../IkConstraintData';
import { PathConstraintData, PositionMode, SpacingMode } from '../PathConstraintData';
import { PhysicsConstraintData } from '../PhysicsConstraintData';
import { SkeletonData } from '../SkeletonData';
import { SliderData } from '../SliderData';
import { TransformConstraintData } from '../TransformConstraintData';
import { getValue, readCurve, readTimeline1 } from './timelines';

export function readJsonConstraintTimelines(
  map: any,
  skeletonData: SkeletonData,
  timelines: Timeline[],
  scale: number,
) {
  if (map.ik) {
    for (const constraintName in map.ik) {
      const constraintMap = map.ik[constraintName];
      let keyMap = constraintMap[0];
      if (!keyMap) continue;

      const constraint = skeletonData.findConstraint(constraintName, IkConstraintData);
      if (!constraint) throw new Error(`IK Constraint not found: ${constraintName}`);
      const timeline = new IkConstraintTimeline(
        constraintMap.length,
        constraintMap.length << 1,
        skeletonData.constraints.indexOf(constraint),
      );

      let time = getValue(keyMap, 'time', 0);
      let mix = getValue(keyMap, 'mix', 1);
      let softness = getValue(keyMap, 'softness', 0) * scale;

      for (let frame = 0, bezier = 0; ; frame++) {
        timeline.setFrame(
          frame,
          time,
          mix,
          softness,
          getValue(keyMap, 'bendPositive', true) ? 1 : -1,
          getValue(keyMap, 'compress', false),
          getValue(keyMap, 'stretch', false),
        );
        const nextMap = constraintMap[frame + 1];
        if (!nextMap) {
          timeline.shrink(bezier);
          break;
        }

        const time2 = getValue(nextMap, 'time', 0);
        const mix2 = getValue(nextMap, 'mix', 1);
        const softness2 = getValue(nextMap, 'softness', 0) * scale;
        const curve = keyMap.curve;
        if (curve) {
          bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, mix, mix2, 1);
          bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, softness, softness2, scale);
        }

        time = time2;
        mix = mix2;
        softness = softness2;
        keyMap = nextMap;
      }
      timelines.push(timeline);
    }
  }

  if (map.transform) {
    for (const constraintName in map.transform) {
      const timelineMap = map.transform[constraintName];
      let keyMap = timelineMap[0];
      if (!keyMap) continue;

      const constraint = skeletonData.findConstraint(constraintName, TransformConstraintData);
      if (!constraint) throw new Error(`Transform constraint not found: ${constraintName}`);
      const timeline = new TransformConstraintTimeline(
        timelineMap.length,
        timelineMap.length * 6,
        skeletonData.constraints.indexOf(constraint),
      );

      let time = getValue(keyMap, 'time', 0);
      let mixRotate = getValue(keyMap, 'mixRotate', 1);
      let mixX = getValue(keyMap, 'mixX', 1),
        mixY = getValue(keyMap, 'mixY', mixX);
      let mixScaleX = getValue(keyMap, 'mixScaleX', 1),
        mixScaleY = getValue(keyMap, 'mixScaleY', 1);
      let mixShearY = getValue(keyMap, 'mixShearY', 1);

      for (let frame = 0, bezier = 0; ; frame++) {
        timeline.setFrame(frame, time, mixRotate, mixX, mixY, mixScaleX, mixScaleY, mixShearY);
        const nextMap = timelineMap[frame + 1];
        if (!nextMap) {
          timeline.shrink(bezier);
          break;
        }

        const time2 = getValue(nextMap, 'time', 0);
        const mixRotate2 = getValue(nextMap, 'mixRotate', 1);
        const mixX2 = getValue(nextMap, 'mixX', 1),
          mixY2 = getValue(nextMap, 'mixY', mixX2);
        const mixScaleX2 = getValue(nextMap, 'mixScaleX', 1),
          mixScaleY2 = getValue(nextMap, 'mixScaleY', 1);
        const mixShearY2 = getValue(nextMap, 'mixShearY', 1);
        const curve = keyMap.curve;
        if (curve) {
          bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, mixRotate, mixRotate2, 1);
          bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, mixX, mixX2, 1);
          bezier = readCurve(curve, timeline, bezier, frame, 2, time, time2, mixY, mixY2, 1);
          bezier = readCurve(curve, timeline, bezier, frame, 3, time, time2, mixScaleX, mixScaleX2, 1);
          bezier = readCurve(curve, timeline, bezier, frame, 4, time, time2, mixScaleY, mixScaleY2, 1);
          bezier = readCurve(curve, timeline, bezier, frame, 5, time, time2, mixShearY, mixShearY2, 1);
        }

        time = time2;
        mixRotate = mixRotate2;
        mixX = mixX2;
        mixY = mixY2;
        mixScaleX = mixScaleX2;
        mixScaleY = mixScaleY2;
        mixShearY = mixShearY2;
        keyMap = nextMap;
      }
      timelines.push(timeline);
    }
  }

  if (map.path) {
    for (const constraintName in map.path) {
      const constraintMap = map.path[constraintName];
      const constraint = skeletonData.findConstraint(constraintName, PathConstraintData);
      if (!constraint) throw new Error(`Path constraint not found: ${constraintName}`);
      const index = skeletonData.constraints.indexOf(constraint);
      for (const timelineName in constraintMap) {
        const timelineMap = constraintMap[timelineName];
        let keyMap = timelineMap[0];
        if (!keyMap) continue;

        const frames = timelineMap.length;
        switch (timelineName) {
          case 'position': {
            const timeline = new PathConstraintPositionTimeline(frames, frames, index);
            readTimeline1(
              timelines,
              timelineMap,
              timeline,
              0,
              constraint.positionMode === PositionMode.Fixed ? scale : 1,
            );
            break;
          }
          case 'spacing': {
            const timeline = new PathConstraintSpacingTimeline(frames, frames, index);
            readTimeline1(
              timelines,
              timelineMap,
              timeline,
              0,
              constraint.spacingMode === SpacingMode.Length || constraint.spacingMode === SpacingMode.Fixed ? scale : 1,
            );
            break;
          }
          case 'mix': {
            const timeline = new PathConstraintMixTimeline(frames, frames * 3, index);
            let time = getValue(keyMap, 'time', 0);
            let mixRotate = getValue(keyMap, 'mixRotate', 1);
            let mixX = getValue(keyMap, 'mixX', 1);
            let mixY = getValue(keyMap, 'mixY', mixX);
            for (let frame = 0, bezier = 0; ; frame++) {
              timeline.setFrame(frame, time, mixRotate, mixX, mixY);
              const nextMap = timelineMap[frame + 1];
              if (!nextMap) {
                timeline.shrink(bezier);
                break;
              }
              const time2 = getValue(nextMap, 'time', 0);
              const mixRotate2 = getValue(nextMap, 'mixRotate', 1);
              const mixX2 = getValue(nextMap, 'mixX', 1);
              const mixY2 = getValue(nextMap, 'mixY', mixX2);
              const curve = keyMap.curve;
              if (curve) {
                bezier = readCurve(curve, timeline, bezier, frame, 0, time, time2, mixRotate, mixRotate2, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 1, time, time2, mixX, mixX2, 1);
                bezier = readCurve(curve, timeline, bezier, frame, 2, time, time2, mixY, mixY2, 1);
              }
              time = time2;
              mixRotate = mixRotate2;
              mixX = mixX2;
              mixY = mixY2;
              keyMap = nextMap;
            }
            timelines.push(timeline);
            break;
          }
        }
      }
    }
  }

  if (map.physics) {
    for (const constraintName in map.physics) {
      const constraintMap = map.physics[constraintName];
      let index = -1;
      if (constraintName.length > 0) {
        const constraint = skeletonData.findConstraint(constraintName, PhysicsConstraintData);
        if (!constraint) throw new Error(`Physics constraint not found: ${constraintName}`);
        index = skeletonData.constraints.indexOf(constraint);
      }
      for (const timelineName in constraintMap) {
        const timelineMap = constraintMap[timelineName];
        let keyMap = timelineMap[0];
        if (!keyMap) continue;

        const frames = timelineMap.length;
        let timeline: CurveTimeline1;
        let defaultValue = 0;
        if (timelineName === 'reset') {
          const resetTimeline = new PhysicsConstraintResetTimeline(frames, index);
          for (let frame = 0; keyMap != null; keyMap = timelineMap[frame + 1], frame++)
            resetTimeline.setFrame(frame, getValue(keyMap, 'time', 0));
          timelines.push(resetTimeline);
          continue;
        }
        switch (timelineName) {
          case 'inertia':
            timeline = new PhysicsConstraintInertiaTimeline(frames, frames, index);
            break;
          case 'strength':
            timeline = new PhysicsConstraintStrengthTimeline(frames, frames, index);
            break;
          case 'damping':
            timeline = new PhysicsConstraintDampingTimeline(frames, frames, index);
            break;
          case 'mass':
            timeline = new PhysicsConstraintMassTimeline(frames, frames, index);
            break;
          case 'wind':
            timeline = new PhysicsConstraintWindTimeline(frames, frames, index);
            break;
          case 'gravity':
            timeline = new PhysicsConstraintGravityTimeline(frames, frames, index);
            break;
          case 'mix': {
            defaultValue = 1;
            timeline = new PhysicsConstraintMixTimeline(frames, frames, index);
            break;
          }
          default:
            continue;
        }
        readTimeline1(timelines, timelineMap, timeline, defaultValue, 1);
      }
    }
  }

  if (map.slider) {
    for (const constraintName in map.slider) {
      const constraintMap = map.slider[constraintName];
      const constraint = skeletonData.findConstraint(constraintName, SliderData);
      if (!constraint) throw new Error(`Slider not found: ${constraintName}`);
      const index = skeletonData.constraints.indexOf(constraint);

      for (const timelineName in constraintMap) {
        const timelineMap = constraintMap[timelineName];
        const keyMap = timelineMap[0];
        if (!keyMap) continue;

        const frames = timelineMap.length;
        switch (timelineName) {
          case 'time':
            readTimeline1(timelines, timelineMap, new SliderTimeline(frames, frames, index), 1, 1);
            break;
          case 'mix':
            readTimeline1(timelines, timelineMap, new SliderMixTimeline(frames, frames, index), 1, 1);
            break;
        }
      }
    }
  }
}
