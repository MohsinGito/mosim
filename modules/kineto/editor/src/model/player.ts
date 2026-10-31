import type { Animation } from '../../../engine/core/animation/Animation';
import { AnimationState } from '../../../engine/core/animation/AnimationState';
import { AnimationStateData } from '../../../engine/core/animation/AnimationStateData';
import type { Event } from '../../../engine/core/animation/Event';
import { MixFrom } from '../../../engine/core/animation/MixFrom';
import type { TrackEntry } from '../../../engine/core/animation/TrackEntry';
import { Physics } from '../../../engine/core/Physics';
import type { Skeleton } from '../../../engine/core/Skeleton';
import type { Session } from './session';

export type Mode = 'setup' | 'animate';

export interface FiredEvent { at: number; track: number; anim: string; name: string; int: number; float: number; text: string }

export interface PoseHooks {
  /** After animations are applied, before world transforms (procedural bone tweaks). */
  afterApply?: (sk: Skeleton) => void;
}

const LOG_MAX = 300;

/**
 * Poses the session's skeleton each frame. Setup mode shows the setup pose; Animate mode scrubs one animation
 * on a timeline, or (preview) runs an AnimationState with several tracks like the Skeleton Viewer.
 */
export class Player {
  mode: Mode = 'animate';
  preview = false;
  anim: string | null = null;
  time = 0;
  playing = false;
  loop = true;
  speed = 1;
  fps = 30;
  stateData!: AnimationStateData;
  state!: AnimationState;
  hooks: PoseHooks = {};
  /** Manipulator pose applied on top of the animation while dragging. */
  override: ((sk: Skeleton) => void) | null = null;
  readonly log: FiredEvent[] = [];
  /** Events fired so far (the log keeps only the latest). */
  fired = 0;
  onEvent: (() => void) | null = null;
  clock = 0;
  /** When > 0, preview time advances only in whole steps of this many seconds. */
  fixedStep = 0;
  private acc = 0;
  private readonly events: Event[] = [];
  private lastTime = -1;

  constructor(private readonly session: Session) {
    this.fps = session.data.fps || 30;
    this.anim = session.data.animations[0]?.name ?? null;
    if (!this.anim) this.mode = 'setup';
    this.bind();
  }

  /** Remakes the AnimationState for freshly rebuilt data, keeping each track's animation and settings. */
  bind() {
    const old = this.state;
    const mix = this.stateData?.defaultMix ?? 0.2;
    this.stateData = new AnimationStateData(this.session.data);
    this.stateData.defaultMix = mix;
    this.state = new AnimationState(this.stateData);
    this.state.timeScale = old?.timeScale ?? 1;
    this.state.addListener({ event: (entry, e) => this.fire(entry.trackIndex, entry.animation?.name ?? '', e) });
    if (!old) return;
    old.tracks.forEach((t, i) => { if (t?.animation) this.copyEntry(t, i); });
  }

  private copyEntry(t: TrackEntry, i: number) {
    const anim = this.session.data.findAnimation(t.animation!.name);
    if (!anim) return;
    const e = this.state.setAnimation(i, anim, t.loop);
    e.trackTime = t.trackTime;
    e.alpha = t.alpha; e.timeScale = t.timeScale; e.additive = t.additive; e.reverse = t.reverse;
    e.mixDuration = 0;
  }

  private fire(track: number, anim: string, e: Event) {
    this.record({ at: this.clock, track, anim, name: e.data.name, int: e.intValue, float: e.floatValue,
      text: e.stringValue ?? '' });
  }

  /** Adds a line to the events log (animation events, or notes from example scenes with track -1). */
  record(entry: FiredEvent) {
    this.fired++;
    this.log.push(entry);
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
    this.onEvent?.();
  }

  animation(): Animation | null {
    return this.anim ? this.session.data.findAnimation(this.anim) : null;
  }

  get duration() { return this.animation()?.duration ?? 0; }

  snap(t: number) { return Math.round(t * this.fps) / this.fps; }

  /** Advances timeline time; returns true when time moved. */
  advance(dt: number): boolean {
    if (this.preview || !this.playing || this.mode !== 'animate') return false;
    const d = this.duration;
    this.time += dt * this.speed;
    if (this.time > d) {
      if (this.loop && d > 0) this.time %= d;
      else { this.time = d; this.playing = false; }
    }
    return true;
  }

  /** Jumps the timeline without firing events between. */
  seek(t: number) {
    this.time = Math.max(0, t);
    this.lastTime = -1;
  }

  pose(dt: number) {
    const sk = this.session.skeleton;
    this.clock += dt;
    const live = this.preview || this.playing;
    if (this.preview) {
      dt = this.stepped(dt);
      this.state.update(dt);
      // Slots keep their current pose like a game's would, so setAttachment / colour changes stick.
      sk.setupPoseBones();
      this.state.apply(sk);
    } else {
      sk.setupPose();
      const anim = this.mode === 'animate' ? this.animation() : null;
      if (anim) this.applyTimeline(anim);
    }
    this.hooks.afterApply?.(sk);
    this.override?.(sk);
    sk.update(live ? dt * (this.preview ? this.state.timeScale : this.speed) : 0);
    sk.updateWorldTransform(live || this.override ? Physics.update : Physics.pose);
  }

  private applyTimeline(anim: Animation) {
    const sk = this.session.skeleton;
    const events = this.playing ? this.events : null;
    const last = this.lastTime > this.time ? -1 : this.lastTime;
    anim.apply(sk, last, this.time, false, events, 1, MixFrom.setup, false, false, false);
    this.lastTime = this.time;
    if (!events) return;
    for (const e of events) this.fire(0, anim.name, e);
    events.length = 0;
  }

  private stepped(dt: number) {
    if (this.fixedStep <= 0) return dt;
    this.acc += dt;
    const steps = Math.floor(this.acc / this.fixedStep);
    this.acc -= steps * this.fixedStep;
    return steps * this.fixedStep;
  }

  /** Poses the timeline at `t` without physics or events (onion skins, trails). Call pose() after. */
  poseAt(t: number) {
    const sk = this.session.skeleton, anim = this.animation();
    sk.setupPose();
    anim?.apply(sk, t, t, false, null, 1, MixFrom.setup, false, false, false);
    sk.updateWorldTransform(Physics.none);
  }

  resetPhysics() {
    const sk = this.session.skeleton;
    for (const p of sk.physics) p.reset(sk);
  }
}
