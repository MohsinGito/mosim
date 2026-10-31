import type { Pose } from './Pose';

export class SliderPose implements Pose<SliderPose> {
  time = 0;
  mix = 0;

  set(pose: SliderPose) {
    this.time = pose.time;
    this.mix = pose.mix;
  }
}
