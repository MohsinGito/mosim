import type { BoneData } from './BoneData';
import { ConstraintData, ScaleYMode } from './ConstraintData';
import { PhysicsConstraint } from './PhysicsConstraint';
import { PhysicsConstraintPose } from './PhysicsConstraintPose';
import type { Skeleton } from './Skeleton';

export class PhysicsConstraintData extends ConstraintData<PhysicsConstraint, PhysicsConstraintPose> {
  public set bone(boneData: BoneData) {
    this._bone = boneData;
  }
  public get bone() {
    if (!this._bone) throw new Error('BoneData not set.');
    else return this._bone;
  }
  private _bone: BoneData | null = null;
  x = 0;
  y = 0;
  rotate = 0;
  scaleX = 0;
  shearX = 0;
  limit = 0;
  step = 0;
  inertiaGlobal = false;
  strengthGlobal = false;
  dampingGlobal = false;
  massGlobal = false;
  windGlobal = false;
  gravityGlobal = false;
  mixGlobal = false;
  private _scaleYMode = ScaleYMode.None;
  get scaleYMode(): ScaleYMode {
    return this._scaleYMode;
  }
  set scaleYMode(scaleYMode: ScaleYMode) {
    if (scaleYMode == null) throw new Error('scaleYMode cannot be null.');
    this._scaleYMode = scaleYMode;
  }

  constructor(name: string) {
    super(name, new PhysicsConstraintPose());
  }

  public create(skeleton: Skeleton) {
    return new PhysicsConstraint(this, skeleton);
  }
}
