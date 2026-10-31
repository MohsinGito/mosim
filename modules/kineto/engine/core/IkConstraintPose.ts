import type { Pose } from './Pose';

export class IkConstraintPose implements Pose<IkConstraintPose> {
  bendDirection = 0;
  compress = false;
  stretch = false;
  mix = 0;
  softness = 0;

  public set(pose: IkConstraintPose) {
    this.mix = pose.mix;
    this.softness = pose.softness;
    this.bendDirection = pose.bendDirection;
    this.compress = pose.compress;
    this.stretch = pose.stretch;
  }
}
