import type { BoneData } from './BoneData';
import { ConstraintData, ScaleYMode } from './ConstraintData';
import { IkConstraint } from './IkConstraint';
import { IkConstraintPose } from './IkConstraintPose';
import type { Skeleton } from './Skeleton';

export class IkConstraintData extends ConstraintData<IkConstraint, IkConstraintPose> {
  bones = [] as BoneData[];
  private _target: BoneData | null = null;

  public set target(boneData: BoneData) {
    this._target = boneData;
  }
  public get target() {
    if (!this._target) throw new Error('target cannot be null.');
    return this._target;
  }

  _scaleYMode = ScaleYMode.None;
  public set scaleYMode(scaleYMode: ScaleYMode) {
    this._scaleYMode = scaleYMode;
  }
  public get scaleYMode() {
    if (this._scaleYMode == null) throw new Error('scaleYMode cannot be null.');
    return this._scaleYMode;
  }

  constructor(name: string) {
    super(name, new IkConstraintPose());
  }

  public create(skeleton: Skeleton) {
    return new IkConstraint(this, skeleton);
  }
}
