import type { Animation } from './animation/index';
import type { BoneData } from './BoneData';
import type { ConstraintData } from './ConstraintData';
import type { EventData } from './animation/index';
import type { Skin } from './Skin';
import { SliderData } from './SliderData';
import type { SlotData } from './SlotData';

export class SkeletonData {
  name: string | null = null;
  bones = [] as BoneData[];
  slots = [] as SlotData[];
  skins = [] as Skin[];
  defaultSkin: Skin | null = null;
  events = [] as EventData[];
  animations = [] as Animation[];
  constraints = [] as ConstraintData<any, any>[];
  x: number = 0;
  y: number = 0;
  width: number = 0;
  height: number = 0;
  referenceScale = 100;
  version: string | null = null;
  hash: string | null = null;
  fps = 30;
  imagesPath: string | null = null;
  audioPath: string | null = null;

  findBone(boneName: string) {
    if (!boneName) throw new Error('boneName cannot be null.');
    const bones = this.bones;
    for (let i = 0, n = bones.length; i < n; i++) if (bones[i].name === boneName) return bones[i];
    return null;
  }

  findSlot(slotName: string) {
    if (!slotName) throw new Error('slotName cannot be null.');
    const slots = this.slots;
    for (let i = 0, n = slots.length; i < n; i++) if (slots[i].name === slotName) return slots[i];
    return null;
  }

  findSkin(skinName: string) {
    if (!skinName) throw new Error('skinName cannot be null.');
    const skins = this.skins;
    for (let i = 0, n = skins.length; i < n; i++) if (skins[i].name === skinName) return skins[i];
    return null;
  }

  findEvent(eventDataName: string) {
    if (!eventDataName) throw new Error('eventDataName cannot be null.');
    const events = this.events;
    for (let i = 0, n = events.length; i < n; i++) if (events[i].name === eventDataName) return events[i];
    return null;
  }

  findSliderAnimations(animations: Animation[]): Animation[] {
    const constraints = this.constraints;
    for (let i = 0, n = this.constraints.length; i < n; i++) {
      const data = constraints[i];
      if (data instanceof SliderData && data.animation != null) animations.push(data.animation);
    }
    return animations;
  }

  findAnimation(animationName: string) {
    if (!animationName) throw new Error('animationName cannot be null.');
    const animations = this.animations;
    for (let i = 0, n = animations.length; i < n; i++) if (animations[i].name === animationName) return animations[i];
    return null;
  }

  findConstraint<T extends ConstraintData<any, any>>(
    constraintName: string,
    type: abstract new (...args: any[]) => T,
  ): T | null {
    if (!constraintName) throw new Error('constraintName cannot be null.');
    if (type == null) throw new Error('type cannot be null.');
    const constraints = this.constraints;
    for (let i = 0, n = this.constraints.length; i < n; i++) {
      const constraint = constraints[i];
      if (constraint instanceof type && constraint.name === constraintName) return constraint as T;
    }
    return null;
  }
}
