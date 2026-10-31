import {
  DrawOrderFolderTimeline,
  DrawOrderTimeline,
  isConstraintTimeline,
  isSlotTimeline,
  MixFrom,
  PhysicsConstraintTimeline,
} from './animation/index';
import type { Bone } from './Bone';
import { Constraint } from './Constraint';
import type { Physics } from './Physics';
import type { Skeleton } from './Skeleton';
import type { SliderData } from './SliderData';
import { SliderPose } from './SliderPose';

export class Slider extends Constraint<Slider, SliderData, SliderPose> {
  private static readonly offsets = [0, 0, 0, 0, 0, 0];
  bone: Bone | null = null;

  constructor(data: SliderData, skeleton: Skeleton) {
    super(data, new SliderPose(), new SliderPose());
    if (!skeleton) throw new Error('skeleton cannot be null.');

    if (data.bone != null) this.bone = skeleton.bones[data.bone.index];
  }

  public copy(skeleton: Skeleton) {
    const copy = new Slider(this.data, skeleton);
    copy.pose.set(this.pose);
    return copy;
  }

  public update(skeleton: Skeleton, _physics: Physics) {
    const p = this.appliedPose;
    if (p.mix === 0) return;

    const data = this.data,
      animation = data.animation,
      bone = this.bone;
    if (bone !== null) {
      if (!bone.active) return;
      if (data.local) bone.appliedPose.validateLocalTransform(skeleton);
      p.time =
        data.offset +
        (data.property.value(skeleton, bone.appliedPose, data.local, Slider.offsets) - data.property.offset) *
          data.scale;
      if (data.loop) p.time = animation.duration + (p.time % animation.duration);
      else p.time = Math.max(0, p.time);
    }

    const bones = skeleton.bones;
    const indices = animation.bones;
    for (let i = 0, n = animation.bones.length; i < n; i++) bones[indices[i]].appliedPose.modifyLocal(skeleton);

    animation.apply(skeleton, p.time, p.time, data.loop, null, p.mix, MixFrom.current, data.additive, false, true);
  }

  sort(skeleton: Skeleton) {
    const bone = this.bone;
    const data = this.data;
    if (bone && !data.local) skeleton.sortBone(bone);
    skeleton._updateCache.push(this);

    const bones = skeleton.bones;
    const indices = data.animation.bones;
    for (let i = 0, n = data.animation.bones.length; i < n; i++) {
      const bone = bones[indices[i]];
      bone.sorted = false;
      skeleton.sortReset(bone.children);
      skeleton.constrained(bone);
    }

    const timelines = data.animation.timelines;
    const slots = skeleton.slots;
    const constraints = skeleton.constraints;
    const physics = skeleton.physics;
    const physicsCount = skeleton.physics.length;
    for (let i = 0, n = data.animation.timelines.length; i < n; i++) {
      const t = timelines[i];
      if (isSlotTimeline(t)) skeleton.constrained(slots[t.slotIndex]);
      else if (t instanceof DrawOrderTimeline || t instanceof DrawOrderFolderTimeline) skeleton.drawOrder.constrained();
      else if (t instanceof PhysicsConstraintTimeline) {
        if (t.constraintIndex === -1) {
          for (let ii = 0; ii < physicsCount; ii++) skeleton.constrained(physics[ii]);
        } else skeleton.constrained(constraints[t.constraintIndex]);
      } else if (isConstraintTimeline(t)) {
        const constraintIndex = t.constraintIndex;
        if (constraintIndex !== -1) skeleton.constrained(constraints[constraintIndex]);
      }
    }
  }
}
