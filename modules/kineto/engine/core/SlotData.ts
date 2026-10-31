import type { BoneData } from './BoneData';
import { PosedData } from './PosedData';
import { SlotPose } from './SlotPose';

export class SlotData extends PosedData<SlotPose> {
  index: number = 0;
  boneData: BoneData;
  attachmentName: string | null = null;
  blendMode: BlendMode = BlendMode.Normal;
  visible = true;

  constructor(index: number, name: string, boneData: BoneData) {
    super(name, new SlotPose());
    if (index < 0) throw new Error('index must be >= 0.');
    if (!boneData) throw new Error('boneData cannot be null.');
    this.index = index;
    this.boneData = boneData;
  }
}

export enum BlendMode {
  Normal,
  Additive,
  Multiply,
  Screen,
}
