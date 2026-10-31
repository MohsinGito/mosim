import type { BoneData } from './BoneData';
import { ConstraintData } from './ConstraintData';
import { PathConstraint } from './PathConstraint';
import { PathConstraintPose } from './PathConstraintPose';
import type { Skeleton } from './Skeleton';
import type { SlotData } from './SlotData';

export class PathConstraintData extends ConstraintData<PathConstraint, PathConstraintPose> {
  bones = [] as BoneData[];

  public set slot(slotData: SlotData) {
    this._slot = slotData;
  }
  public get slot() {
    if (!this._slot) throw new Error('SlotData not set.');
    else return this._slot;
  }
  private _slot: SlotData | null = null;
  positionMode: PositionMode = PositionMode.Fixed;
  spacingMode: SpacingMode = SpacingMode.Fixed;
  rotateMode: RotateMode = RotateMode.Chain;
  offsetRotation: number = 0;

  constructor(name: string) {
    super(name, new PathConstraintPose());
  }

  public create(skeleton: Skeleton) {
    return new PathConstraint(this, skeleton);
  }
}

export enum PositionMode {
  Fixed,
  Percent,
}

export enum SpacingMode {
  Length,
  Fixed,
  Percent,
  Proportional,
}

export enum RotateMode {
  Tangent,
  Chain,
  ChainScale,
}
