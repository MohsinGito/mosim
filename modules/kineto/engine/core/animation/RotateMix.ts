import type { Skeleton } from '../Skeleton';
import { MathUtils } from '../MathUtils';
import type { RotateTimeline } from './BoneTimelines';
import { MixFrom } from './MixFrom';

/** Applies the rotate timeline, mixing with the current pose while keeping the same rotation direction chosen as
 * the shortest the first time the mixing was applied. */
export function applyRotateTimeline(
  timeline: RotateTimeline,
  skeleton: Skeleton,
  time: number,
  alpha: number,
  from: MixFrom,
  timelinesRotation: Array<number>,
  i: number,
  firstFrame: boolean,
) {
  if (firstFrame) timelinesRotation[i] = 0;

  if (alpha === 1) {
    timeline.apply(skeleton, 0, time, null, 1, from, false, false, false);
    return;
  }

  const bone = skeleton.bones[timeline.boneIndex];
  if (!bone.active) return;
  const pose = bone.pose,
    setup = bone.data.setupPose;
  const frames = timeline.frames;
  let r1: number, r2: number;
  if (time < frames[0]) {
    switch (from) {
      case MixFrom.setup:
        pose.rotation = setup.rotation;
        return;
      case MixFrom.current:
        return;
    }
    r1 = pose.rotation;
    r2 = setup.rotation;
  } else {
    r1 = from === MixFrom.setup ? setup.rotation : pose.rotation;
    r2 = setup.rotation + timeline.getCurveValue(time);
  }

  // Mix between rotations using the direction of the shortest route on the first frame.
  let total: number,
    diff = r2 - r1;
  diff -= Math.ceil(diff / 360 - 0.5) * 360;
  if (diff === 0) {
    total = timelinesRotation[i];
    total = timelinesRotation[i] = Math.sign(total) * Math.ceil(Math.abs(total) / 360 - 0.5) * 360;
  } else {
    let lastTotal: number, lastDiff: number;
    if (firstFrame) {
      lastTotal = 0;
      lastDiff = diff;
    } else {
      lastTotal = timelinesRotation[i];
      lastDiff = timelinesRotation[i + 1];
    }
    const loops = lastTotal - (lastTotal % 360);
    total = diff + loops;
    const current = diff >= 0;
    let dir = lastTotal >= 0;
    if (Math.abs(lastDiff) <= 90 && MathUtils.signum(lastDiff) !== MathUtils.signum(diff)) {
      if (Math.abs(lastTotal - loops) > 180) {
        total += 360 * MathUtils.signum(lastTotal);
        dir = current;
      } else if (loops !== 0) total -= 360 * MathUtils.signum(lastTotal);
      else dir = current;
    }
    if (dir !== current) total += 360 * MathUtils.signum(lastTotal);
    timelinesRotation[i] = total;
  }
  timelinesRotation[i + 1] = diff;
  pose.rotation = r1 + total * alpha;
}
