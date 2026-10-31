import type { Pose } from './Pose';

export class TransformConstraintPose implements Pose<TransformConstraintPose> {
  mixRotate = 0;
  mixX = 0;
  mixY = 0;
  mixScaleX = 0;
  mixScaleY = 0;
  mixShearY = 0;

  public set(pose: TransformConstraintPose) {
    this.mixRotate = pose.mixRotate;
    this.mixX = pose.mixX;
    this.mixY = pose.mixY;
    this.mixScaleX = pose.mixScaleX;
    this.mixScaleY = pose.mixScaleY;
    this.mixShearY = pose.mixShearY;
  }
}
