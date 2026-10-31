import type { Pose } from './Pose';

export abstract class PosedData<P extends Pose<P>> {
  readonly name: string;
  readonly setupPose: P;
  skinRequired = false;

  constructor(name: string, setupPose: P) {
    if (name == null) throw new Error('name cannot be null.');
    this.name = name;
    this.setupPose = setupPose;
  }
}
