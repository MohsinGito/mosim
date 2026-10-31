import type { Animation } from './animation/index';
import type { BoneData } from './BoneData';
import { ConstraintData } from './ConstraintData';
import type { Skeleton } from './Skeleton';
import { Slider } from './Slider';
import { SliderPose } from './SliderPose';
import type { FromProperty } from './TransformConstraintData';

export class SliderData extends ConstraintData<Slider, SliderPose> {
  animation!: Animation;
  additive = false;
  loop = false;
  bone: BoneData | null = null;
  property!: FromProperty;
  scale = 0;
  offset = 0;
  local = false;
  max = 0;

  constructor(name: string) {
    super(name, new SliderPose());
  }

  public create(skeleton: Skeleton) {
    return new Slider(this, skeleton);
  }
}
