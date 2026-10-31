import type { Slot } from './Slot';
import { Utils } from './Utils';

export class DrawOrder {
  readonly _setupPose: Slot[];
  readonly pose: Slot[];
  readonly constrainedPose: Slot[];
  appliedPose: Slot[];

  constructor(setupPose: Slot[]) {
    this._setupPose = setupPose;
    this.pose = [...setupPose];
    this.constrainedPose = [];
    this.appliedPose = this.pose;
  }

  setupPose() {
    this.pose.length = this._setupPose.length;
    Utils.arrayCopy(this._setupPose, 0, this.pose, 0, this._setupPose.length);
  }

  unconstrained() {
    this.appliedPose = this.pose;
  }

  constrained() {
    this.appliedPose = this.constrainedPose;
  }

  resetConstrained() {
    this.constrainedPose.length = this.pose.length;
    Utils.arrayCopy(this.pose, 0, this.constrainedPose, 0, this.pose.length);
  }
}
