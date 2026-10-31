import type { Pose } from './Pose';

export class PathConstraintPose implements Pose<PathConstraintPose> {
  position: number = 0;
  spacing: number = 0;
  mixRotate = 0;
  mixX = 0;
  mixY = 0;

  public set(pose: PathConstraintPose) {
    this.position = pose.position;
    this.spacing = pose.spacing;
    this.mixRotate = pose.mixRotate;
    this.mixX = pose.mixX;
    this.mixY = pose.mixY;
  }
}
