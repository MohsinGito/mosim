import type { Pose } from './Pose';
import { Posed } from './Posed';
import type { PosedData } from './PosedData';


export abstract class PosedActive<D extends PosedData<P>, P extends Pose<P>> extends Posed<D, P> {
  active = false;

  protected constructor(data: D, pose: P, constrained: P) {
    super(data, pose, constrained);
    this.setupPose();
  }

  public isActive(): boolean {
    return this.active;
  }
}
