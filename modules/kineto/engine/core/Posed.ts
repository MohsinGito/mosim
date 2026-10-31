import type { Pose } from './Pose';
import type { PosedData } from './PosedData';

export abstract class Posed<D extends PosedData<P>, P extends Pose<P>> {
  readonly data: D;
  readonly pose: P;
  readonly constrainedPose: P;
  appliedPose: P;

  constructor(data: D, pose: P, constrainedPose: P) {
    if (data == null) throw new Error('data cannot be null.');
    this.data = data;
    this.pose = pose;
    this.constrainedPose = constrainedPose;
    this.appliedPose = pose;
  }

  public setupPose(): void {
    this.pose.set(this.data.setupPose);
  }

  public getData(): D {
    return this.data;
  }

  public getPose(): P {
    return this.pose;
  }

  public getAppliedPose(): P {
    return this.appliedPose;
  }

  unconstrained() {
    this.appliedPose = this.pose;
  }

  constrained() {
    this.appliedPose = this.constrainedPose;
  }

  resetConstrained() {
    this.constrainedPose.set(this.pose);
  }
}
