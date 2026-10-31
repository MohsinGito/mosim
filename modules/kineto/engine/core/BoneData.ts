import { BonePose } from './BonePose';
import { PosedData } from './PosedData';
import { Color } from './Color';

export class BoneData extends PosedData<BonePose> {
  index: number = 0;
  parent: BoneData | null = null;
  length: number = 0;
  readonly color = new Color();
  icon?: string;
  iconSize = 1;
  iconRotation = 0;
  visible = false;

  constructor(index: number, name: string, parent: BoneData | null) {
    super(name, new BonePose());
    if (index < 0) throw new Error('index must be >= 0.');
    if (!name) throw new Error('name cannot be null.');
    this.index = index;
    this.parent = parent;
  }

  copy(parent: BoneData | null): BoneData {
    const copy = new BoneData(this.index, this.name, parent);
    copy.length = this.length;
    copy.setupPose.set(this.setupPose);
    return copy;
  }
}

export enum Inherit {
  Normal,
  OnlyTranslation,
  NoRotationOrReflection,
  NoScale,
  NoScaleOrReflection,
}
