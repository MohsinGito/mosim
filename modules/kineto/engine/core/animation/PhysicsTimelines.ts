import type { PhysicsConstraint } from '../PhysicsConstraint';
import type { PhysicsConstraintData } from '../PhysicsConstraintData';
import type { PhysicsConstraintPose } from '../PhysicsConstraintPose';
import type { Skeleton } from '../Skeleton';
import type { Slider } from '../Slider';
import { ConstraintTimeline1 } from './ConstraintTimelines';
import type { Event } from './Event';
import type { MixFrom } from './MixFrom';
import { Property } from './Property';
import { type ConstraintTimeline, Timeline } from './Timeline';

/** The base class for most {@link PhysicsConstraint} timelines. */
export abstract class PhysicsConstraintTimeline extends ConstraintTimeline1 {
  /** @param constraintIndex -1 for all physics constraints in the skeleton. */
  constructor(frameCount: number, bezierCount: number, constraintIndex: number, property: number) {
    super(frameCount, bezierCount, constraintIndex, property);
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
    appliedPose: boolean,
  ) {
    if (add && !this.additive) add = false;
    if (this.constraintIndex === -1) {
      const value = time >= this.frames[0] ? this.getCurveValue(time) : 0;
      const constraints = skeleton.physics;
      for (let i = 0, n = constraints.length; i < n; i++) {
        const constraint = constraints[i];
        if (constraint.active && this.global(constraint.data)) {
          const pose = appliedPose ? constraint.appliedPose : constraint.pose;
          const setup = this.get(constraint.data.setupPose);
          this.set(pose, this.getAbsoluteValue(time, alpha, from, add, this.get(pose), setup, value));
        }
      }
    } else {
      const constraint = skeleton.constraints[this.constraintIndex] as PhysicsConstraint;
      if (constraint.active) {
        const pose = appliedPose ? constraint.appliedPose : constraint.pose;
        const setup = this.get(constraint.data.setupPose);
        this.set(pose, this.getAbsoluteValue(time, alpha, from, add, this.get(pose), setup));
      }
    }
  }

  abstract get(pose: PhysicsConstraintPose): number;

  abstract set(pose: PhysicsConstraintPose, value: number): void;

  abstract global(constraint: PhysicsConstraintData): boolean;
}

/** Changes {@link PhysicsConstraintPose.inertia}. */
export class PhysicsConstraintInertiaTimeline extends PhysicsConstraintTimeline {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.physicsConstraintInertia);
  }

  get(pose: PhysicsConstraintPose) {
    return pose.inertia;
  }

  set(pose: PhysicsConstraintPose, value: number) {
    pose.inertia = value;
  }

  global(constraint: PhysicsConstraintData) {
    return constraint.inertiaGlobal;
  }
}

/** Changes {@link PhysicsConstraintPose.strength}. */
export class PhysicsConstraintStrengthTimeline extends PhysicsConstraintTimeline {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.physicsConstraintStrength);
  }

  get(pose: PhysicsConstraintPose) {
    return pose.strength;
  }

  set(pose: PhysicsConstraintPose, value: number) {
    pose.strength = value;
  }

  global(constraint: PhysicsConstraintData) {
    return constraint.strengthGlobal;
  }
}

/** Changes {@link PhysicsConstraintPose.damping}. */
export class PhysicsConstraintDampingTimeline extends PhysicsConstraintTimeline {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.physicsConstraintDamping);
  }

  get(pose: PhysicsConstraintPose) {
    return pose.damping;
  }

  set(pose: PhysicsConstraintPose, value: number) {
    pose.damping = value;
  }

  global(constraint: PhysicsConstraintData) {
    return constraint.dampingGlobal;
  }
}

/** Changes {@link PhysicsConstraintPose.massInverse}. The timeline values are not inverted. */
export class PhysicsConstraintMassTimeline extends PhysicsConstraintTimeline {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.physicsConstraintMass);
  }

  get(pose: PhysicsConstraintPose) {
    return 1 / pose.massInverse;
  }

  set(pose: PhysicsConstraintPose, value: number) {
    pose.massInverse = 1 / value;
  }

  global(constraint: PhysicsConstraintData) {
    return constraint.massGlobal;
  }
}

/** Changes {@link PhysicsConstraintPose.wind}. */
export class PhysicsConstraintWindTimeline extends PhysicsConstraintTimeline {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.physicsConstraintWind);
    this.additive = true;
  }

  get(pose: PhysicsConstraintPose) {
    return pose.wind;
  }

  set(pose: PhysicsConstraintPose, value: number) {
    pose.wind = value;
  }

  global(constraint: PhysicsConstraintData) {
    return constraint.windGlobal;
  }
}

/** Changes {@link PhysicsConstraintPose.gravity}. */
export class PhysicsConstraintGravityTimeline extends PhysicsConstraintTimeline {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.physicsConstraintGravity);
    this.additive = true;
  }

  get(pose: PhysicsConstraintPose) {
    return pose.gravity;
  }

  set(pose: PhysicsConstraintPose, value: number) {
    pose.gravity = value;
  }

  global(constraint: PhysicsConstraintData) {
    return constraint.gravityGlobal;
  }
}

/** Changes {@link PhysicsConstraintPose.mix}. */
export class PhysicsConstraintMixTimeline extends PhysicsConstraintTimeline {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.physicsConstraintMix);
  }

  get(pose: PhysicsConstraintPose) {
    return pose.mix;
  }

  set(pose: PhysicsConstraintPose, value: number) {
    pose.mix = value;
  }

  global(constraint: PhysicsConstraintData) {
    return constraint.mixGlobal;
  }
}

/** Resets a physics constraint when specific animation times are reached. */
export class PhysicsConstraintResetTimeline extends Timeline implements ConstraintTimeline {
  private static propertyIds: string[] = [`${Property.physicsConstraintReset}`];

  /** The index of the physics constraint in {@link Skeleton.constraints} that will be reset when this timeline is
   * applied, or -1 if all physics constraints in the skeleton will be reset. */
  readonly constraintIndex: number;

  /** @param constraintIndex -1 for all physics constraints in the skeleton. */
  constructor(frameCount: number, constraintIndex: number) {
    super(frameCount, ...PhysicsConstraintResetTimeline.propertyIds);
    this.constraintIndex = constraintIndex;
    this.instant = true;
  }

  getFrameCount() {
    return this.frames.length;
  }

  /** Sets the time for the specified frame.
   * @param frame Between 0 and `frameCount`, inclusive. */
  setFrame(frame: number, time: number) {
    this.frames[frame] = time;
  }

  /** Resets the physics constraint when frames > `lastTime` and <= `time`. */
  apply(
    skeleton: Skeleton,
    lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    _add: boolean,
    _out: boolean,
    _appliedPose: boolean,
  ) {
    let constraint: PhysicsConstraint | null = null;
    if (this.constraintIndex !== -1) {
      constraint = skeleton.constraints[this.constraintIndex] as PhysicsConstraint;
      if (!constraint.active) return;
    }

    const frames = this.frames;
    if (lastTime > time) {
      // Apply after lastTime for looped animations.
      this.apply(skeleton, lastTime, Number.MAX_VALUE, null, alpha, from, false, false, false);
      lastTime = -1;
    } else if (lastTime >= frames[frames.length - 1])
      // Last time is after last frame.
      return;
    if (time < frames[0]) return;

    if (lastTime < frames[0] || time >= frames[Timeline.search(frames, lastTime) + 1]) {
      if (constraint != null) constraint.reset(skeleton);
      else {
        const constraints = skeleton.physics;
        for (let i = 0, n = constraints.length; i < n; i++) {
          const physics = constraints[i];
          if (physics.active) physics.reset(skeleton);
        }
      }
    }
  }
}

/** Changes {@link SliderPose.time}. */
export class SliderTimeline extends ConstraintTimeline1 {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.sliderTime);
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
    appliedPose: boolean,
  ) {
    const constraint = skeleton.constraints[this.constraintIndex] as Slider;
    if (constraint.active) {
      const pose = appliedPose ? constraint.appliedPose : constraint.pose;
      pose.time = this.getAbsoluteValue(time, alpha, from, add, pose.time, constraint.data.setupPose.time);
    }
  }
}

/** Changes {@link SliderPose.mix}. */
export class SliderMixTimeline extends ConstraintTimeline1 {
  constructor(frameCount: number, bezierCount: number, constraintIndex: number) {
    super(frameCount, bezierCount, constraintIndex, Property.sliderMix);
    this.additive = true;
  }

  apply(
    skeleton: Skeleton,
    _lastTime: number,
    time: number,
    _events: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    add: boolean,
    _out: boolean,
    appliedPose: boolean,
  ) {
    const constraint = skeleton.constraints[this.constraintIndex] as Slider;
    if (constraint.active) {
      const pose = appliedPose ? constraint.appliedPose : constraint.pose;
      pose.mix = this.getAbsoluteValue(time, alpha, from, add, pose.mix, constraint.data.setupPose.mix);
    }
  }
}
