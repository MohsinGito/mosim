import type { Pose } from './Pose';

export class PhysicsConstraintPose implements Pose<PhysicsConstraintPose> {
  inertia = 0;
  strength = 0;
  damping = 0;
  massInverse = 0;
  wind = 0;
  gravity = 0;
  mix = 0;

  public set(pose: PhysicsConstraintPose) {
    this.inertia = pose.inertia;
    this.strength = pose.strength;
    this.damping = pose.damping;
    this.massInverse = pose.massInverse;
    this.wind = pose.wind;
    this.gravity = pose.gravity;
    this.mix = pose.mix;
  }
}
