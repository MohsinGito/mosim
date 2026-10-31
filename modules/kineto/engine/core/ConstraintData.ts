import type { Constraint } from './Constraint';
import type { Pose } from './Pose';
import { PosedData } from './PosedData';
import type { Skeleton } from './Skeleton';

export abstract class ConstraintData<
  T extends Constraint<T, ConstraintData<T, P>, P>,
  P extends Pose<P>,
> extends PosedData<P> {
  constructor(name: string, setup: P) {
    super(name, setup);
  }

  abstract create(skeleton: Skeleton): T;
}

export enum ScaleYMode {
  None,

  Uniform,

  Volume,
}
