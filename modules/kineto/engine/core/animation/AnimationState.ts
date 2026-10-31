import type { Skeleton } from '../Skeleton';
import { Pool } from '../Pool';
import { Utils } from '../Utils';
import { Animation } from './Animation';
import { AttachmentTimeline } from './AttachmentTimeline';
import type { AnimationStateData } from './AnimationStateData';
import { RotateTimeline } from './BoneTimelines';
import { DrawOrderTimeline } from './DrawOrderTimeline';
import type { Event } from './Event';
import { type AnimationStateListener, EventQueue } from './EventQueue';
import { computeHold } from './HoldModes';
import { ATTACH_RETAIN, ATTACH_SETUP, HOLD, MODE } from './MixModes';
import { applyRotateTimeline } from './RotateMix';
import { queueTrackEvents, reverseEvents } from './TrackEvents';
import { MixFrom } from './MixFrom';
import { Timeline } from './Timeline';
import { TrackEntry } from './TrackEntry';

export { ATTACH_RETAIN, ATTACH_SETUP, CURRENT, FIRST, HOLD, MODE, SETUP } from './MixModes';

/** Applies animations over time, queues animations for later playback, mixes (crossfading) between animations, and
 * applies multiple animations on top of each other (layering). */
export class AnimationState {
  static readonly emptyAnimation = new Animation('<empty>', [], 0);

  /** The AnimationStateData to look up mix durations. */
  data: AnimationStateData;

  /** The list of tracks that have had animations, which may contain null entries for tracks that currently have no
   * animation. */
  readonly tracks: (TrackEntry | null)[] = [];

  /** Multiplier for the delta time when the animation state is updated, causing time for all animations and mixes to
   * play slower or faster. Defaults to 1. */
  timeScale = 1;
  unkeyedState = 0;

  readonly events: Event[] = [];
  readonly listeners: AnimationStateListener[] = [];
  queue = new EventQueue(this);
  propertyIds = new Map<string, TrackEntry>();
  animationsChanged = false;

  trackEntryPool = new Pool<TrackEntry>(() => new TrackEntry());

  constructor(data: AnimationStateData) {
    if (!data) throw new Error('data cannot be null.');
    this.data = data;
  }

  /** Increments each track entry {@link TrackEntry.trackTime}, setting queued animations as current if needed. */
  update(delta: number) {
    delta *= this.timeScale;
    const tracks = this.tracks;
    for (let i = 0, n = tracks.length; i < n; i++) {
      const current = tracks[i];
      if (!current) continue;

      current.animationLast = current.nextAnimationLast;
      current.trackLast = current.nextTrackLast;

      let currentDelta = delta * current.timeScale;

      if (current.delay > 0) {
        current.delay -= currentDelta;
        if (current.delay > 0) continue;
        currentDelta = -current.delay;
        current.delay = 0;
        this.animationsChanged = true;
      }

      let next = current.next;
      if (next) {
        // When the next entry's delay is passed, change to the next entry, preserving leftover time.
        const nextTime = current.trackLast - next.delay;
        if (nextTime >= 0) {
          next.delay = 0;
          next.trackTime += current.timeScale === 0 ? 0 : (nextTime / current.timeScale + delta) * next.timeScale;
          current.trackTime += currentDelta;
          this.setTrack(i, next, true);
          while (next.mixingFrom) {
            next.mixTime += delta;
            next = next.mixingFrom;
          }
          continue;
        }
      } else if (current.trackLast >= current.trackEnd && current.mixedOut) {
        // Clear the track when there is no next entry and the entry was applied mixed out after the track end time.
        tracks[i] = null;
        this.queue.end(current);
        this.clearNext(current);
        continue;
      }
      if (current.mixingFrom && this.updateMixingFrom(current, delta)) {
        // End mixing from entries once all have completed.
        let from: TrackEntry | null = current.mixingFrom;
        current.mixingFrom = null;
        if (from) from.mixingTo = null;
        while (from) {
          this.queue.end(from);
          from = from.mixingFrom;
        }
      }

      current.trackTime += currentDelta;
    }

    this.queue.drain();
  }

  /** Returns true when all mixing from entries are complete. */
  updateMixingFrom(to: TrackEntry, delta: number): boolean {
    const from = to.mixingFrom;
    if (!from) return true;

    const finished = this.updateMixingFrom(from, delta);

    from.animationLast = from.nextAnimationLast;
    from.trackLast = from.nextTrackLast;

    // The mix is complete and the from entry was applied with it complete, so it is mixed out.
    if (from.mixedOut && to.mixTime >= to.mixDuration) {
      // Mixing is complete for all entries before the from entry or the mix is instantaneous.
      if (from.totalAlpha === 0 || to.mixDuration === 0) {
        to.mixingFrom = from.mixingFrom;
        if (from.mixingFrom != null) from.mixingFrom.mixingTo = to;
        this.queue.end(from);
      }
      return finished;
    }

    from.trackTime += delta * from.timeScale;
    to.mixTime += delta;
    return false;
  }

  /** Poses the skeleton using the track entry animations. The animation state is not changed, so can be applied to
   * multiple skeletons to pose them identically.
   * @returns True if any animations were applied. */
  apply(skeleton: Skeleton): boolean {
    if (!skeleton) throw new Error('skeleton cannot be null.');
    if (this.animationsChanged) this._animationsChanged();

    const events = this.events;
    const tracks = this.tracks;
    let applied = false;

    for (let i = 0, n = tracks.length; i < n; i++) {
      const current = tracks[i];
      if (!current || current.delay > 0) continue;
      applied = true;

      // Apply mixing from entries first.
      let alpha = current.alpha;
      let out = false;
      if (current.mixingFrom) alpha *= this.applyMixingFrom(current, skeleton);
      else if (current.trackTime >= current.trackEnd && !current.next) {
        alpha = 0; // Set to setup pose the last time the entry will be applied.
        out = true;
      }
      current.mixedOut = out;

      // Apply current entry.
      const animation = current.animation!;
      const animationLast = current.animationLast,
        animationTime = current.getAnimationTime();
      let applyTime = animationTime;
      let applyEvents: Event[] | null = events;
      if (current.reverse) {
        applyTime = animation.duration - applyTime;
        applyEvents = null;
      }
      const timelines = animation.timelines;
      const timelineCount = timelines.length;
      if (i === 0 && alpha === 1) {
        for (let ii = 0; ii < timelineCount; ii++) {
          const timeline = timelines[ii];
          if (timeline instanceof AttachmentTimeline)
            this.applyAttachmentTimeline(timeline, skeleton, applyTime, MixFrom.setup, true);
          else timeline.apply(skeleton, animationLast, applyTime, applyEvents, alpha, MixFrom.setup, false, false, false);
        }
      } else {
        const timelineMode = current.timelineMode;

        const retainAttachments = !out && alpha >= current.alphaAttachmentThreshold;
        const add = current.additive,
          shortestRotation = add || current.shortestRotation;
        const firstFrame = !shortestRotation && current.timelinesRotation.length !== timelineCount << 1;
        if (firstFrame) current.timelinesRotation.length = timelineCount << 1;
        const timelinesRotation = current.timelinesRotation;

        for (let ii = 0; ii < timelineCount; ii++) {
          const timeline = timelines[ii];
          const from = (timelineMode[ii] & MODE) as MixFrom;
          if (!shortestRotation && timeline instanceof RotateTimeline)
            this.applyRotateTimeline(timeline, skeleton, applyTime, alpha, from, timelinesRotation, ii << 1, firstFrame);
          else if (timeline instanceof AttachmentTimeline)
            this.applyAttachmentTimeline(timeline, skeleton, applyTime, from, retainAttachments);
          else timeline.apply(skeleton, animationLast, applyTime, applyEvents, alpha, from, add, out, false);
        }
      }
      if (current.reverse) reverseEvents(this.events, current, animationLast, animationTime);
      this.queueEvents(current, animationTime);
      events.length = 0;
      current.nextAnimationLast = animationTime;
      current.nextTrackLast = current.trackTime;
    }

    // Set slot attachments to the setup pose if they were set temporarily to apply deform timelines.
    const setupState = this.unkeyedState + ATTACH_SETUP;
    const slots = skeleton.slots;
    for (let i = 0, n = slots.length; i < n; i++) {
      const slot = slots[i];
      if (slot.attachmentState === setupState) {
        const attachmentName = slot.data.attachmentName;
        slot.pose.setAttachment(attachmentName == null ? null : skeleton.getAttachment(slot.data.index, attachmentName));
      }
    }
    this.unkeyedState += 2; // Reset.

    this.queue.drain();
    return applied;
  }

  applyMixingFrom(to: TrackEntry, skeleton: Skeleton) {
    const from = to.mixingFrom!;
    const fromMix = from.mixingFrom != null ? this.applyMixingFrom(from, skeleton) : 1;
    const mix = to.mix();

    const a = from.alpha * fromMix,
      keep = 1 - mix * to.alpha;
    const alphaMix = a * (1 - mix),
      alphaHold = keep > 0 ? alphaMix / keep : a;

    const animation = from.animation!;
    const timelines = animation.timelines;
    const timelineCount = timelines.length;
    const timelineMode = from.timelineMode;
    const timelineHoldMix = from.timelineHoldMix;

    const retainAttachments = mix < from.mixAttachmentThreshold,
      drawOrder = mix < from.mixDrawOrderThreshold;
    const add = from.additive,
      shortestRotation = add || from.shortestRotation;
    const firstFrame = !shortestRotation && from.timelinesRotation.length !== timelineCount << 1;
    if (firstFrame) from.timelinesRotation.length = timelineCount << 1;
    const timelinesRotation = from.timelinesRotation;

    const animationLast = from.animationLast,
      animationTime = from.getAnimationTime();
    let applyTime = animationTime;
    let events: Event[] | null = null;
    if (from.reverse) applyTime = animation.duration - applyTime;
    else if (mix < from.eventThreshold) events = this.events;

    from.totalAlpha = 0;
    for (let i = 0; i < timelineCount; i++) {
      const timeline = timelines[i];
      const mode = timelineMode[i];
      const mixFrom = (mode & MODE) as MixFrom;
      let alpha: number;
      if ((mode & HOLD) !== 0) {
        const holdMix = timelineHoldMix[i];
        alpha = holdMix == null ? alphaHold : alphaHold * (1 - holdMix.mix());
      } else {
        if (!drawOrder && timeline instanceof DrawOrderTimeline && mixFrom === MixFrom.current) continue;
        alpha = alphaMix;
      }

      from.totalAlpha += alpha;
      if (!shortestRotation && timeline instanceof RotateTimeline)
        this.applyRotateTimeline(timeline, skeleton, applyTime, alpha, mixFrom, timelinesRotation, i << 1, firstFrame);
      else if (timeline instanceof AttachmentTimeline) {
        const retain = retainAttachments && alpha >= from.alphaAttachmentThreshold;
        this.applyAttachmentTimeline(timeline, skeleton, applyTime, mixFrom, retain);
      } else {
        const out = !drawOrder || !(timeline instanceof DrawOrderTimeline) || mixFrom === MixFrom.current;
        timeline.apply(skeleton, animationLast, applyTime, events, alpha, mixFrom, add, out, false);
      }
    }

    if (from.reverse && mix < from.eventThreshold) reverseEvents(this.events, from, animationLast, animationTime);
    if (to.mixDuration > 0) this.queueEvents(from, animationTime);
    this.events.length = 0;
    from.nextAnimationLast = animationTime;
    from.nextTrackLast = from.trackTime;
    from.mixedOut = mix === 1;

    return mix;
  }

  /** Applies the attachment timeline and sets {@link Slot.attachmentState}.
   * @param retain False to apply only when the slot's attachment state is not retained. */
  applyAttachmentTimeline(timeline: AttachmentTimeline, skeleton: Skeleton, time: number, from: MixFrom, retain: boolean) {
    const slot = skeleton.slots[timeline.slotIndex];
    if (!slot.bone.active) return;
    if (!retain && slot.attachmentState === this.unkeyedState + ATTACH_RETAIN) return;

    let setup = time < timeline.frames[0];
    let name: string | null = null;
    if (!setup) {
      name = timeline.attachmentNames[Timeline.search(timeline.frames, time)];
      setup = !retain && name == null;
    }
    if (setup) {
      if (from === MixFrom.current) return;
      name = slot.data.attachmentName;
    }
    slot.pose.setAttachment(name == null ? null : skeleton.getAttachment(slot.data.index, name));

    if (retain) slot.attachmentState = this.unkeyedState + ATTACH_RETAIN;
    else if (!setup) slot.attachmentState = this.unkeyedState + ATTACH_SETUP;
  }

  /** Applies the rotate timeline, mixing with the current pose while keeping the same rotation direction chosen as
   * the shortest the first time the mixing was applied. */
  applyRotateTimeline(
    timeline: RotateTimeline,
    skeleton: Skeleton,
    time: number,
    alpha: number,
    from: MixFrom,
    timelinesRotation: Array<number>,
    i: number,
    firstFrame: boolean,
  ) {
    applyRotateTimeline(timeline, skeleton, time, alpha, from, timelinesRotation, i, firstFrame);
  }

  queueEvents(entry: TrackEntry, animationTime: number) {
    queueTrackEvents(this.queue, this.events, entry, animationTime);
  }

  /** Removes all animations from all tracks, leaving skeletons in their current pose. */
  clearTracks() {
    const oldDrainDisabled = this.queue.drainDisabled;
    this.queue.drainDisabled = true;
    for (let i = 0, n = this.tracks.length; i < n; i++) this.clearTrack(i);
    this.tracks.length = 0;
    this.queue.drainDisabled = oldDrainDisabled;
    this.queue.drain();
  }

  /** Removes all animations from the track, leaving skeletons in their current pose. */
  clearTrack(trackIndex: number) {
    if (trackIndex < 0) throw new Error('trackIndex must be >= 0.');
    if (trackIndex >= this.tracks.length) return;
    const current = this.tracks[trackIndex];
    if (!current) return;

    this.queue.end(current);
    this.clearNext(current);

    let entry = current;
    while (true) {
      const from = entry.mixingFrom;
      if (!from) break;
      this.queue.end(from);
      entry.mixingFrom = null;
      entry.mixingTo = null;
      entry = from;
    }

    this.tracks[current.trackIndex] = null;

    this.queue.drain();
  }

  setTrack(index: number, current: TrackEntry, interrupt: boolean) {
    const from = this.expandToIndex(index);
    this.tracks[index] = current;
    current.previous = null;

    if (from) {
      from.next = null;
      if (interrupt) this.queue.interrupt(from);
      current.mixingFrom = from;
      from.mixingTo = current;
      current.mixTime = 0;
      from.timelinesRotation.length = 0; // Reset rotation for mixing out, in case entry was mixed in.
      from.mixedOut = false; // Reset in case it was applied past its track end.
    }

    this.queue.start(current);
  }

  /** Sets an animation by name. See {@link setAnimationWith}. */
  setAnimation(trackIndex: number, animationName: string, loop?: boolean): TrackEntry;
  /** Sets the current animation for a track, discarding any queued animations. */
  setAnimation(trackIndex: number, animation: Animation, loop?: boolean): TrackEntry;
  setAnimation(trackIndex: number, animationNameOrAnimation: string | Animation, loop = false): TrackEntry {
    if (typeof animationNameOrAnimation === 'string')
      return this.setAnimationWith(trackIndex, this.findAnimation(animationNameOrAnimation), loop);
    return this.setAnimationWith(trackIndex, animationNameOrAnimation, loop);
  }

  /** Sets the current animation for a track, discarding any queued animations. If the formerly current track entry
   * was never applied to a skeleton, it is replaced (not mixed from).
   * @param loop If true, the animation will repeat. If false it will not, instead its last frame is applied if played
   *           beyond its duration. In either case {@link TrackEntry.trackEnd} determines when the track is cleared.
   * @returns A track entry to allow further customization of animation playback. References to the track entry must
   *          not be kept after the {@link AnimationStateListener.dispose} event occurs. */
  setAnimationWith(trackIndex: number, animation: Animation, loop = false) {
    if (trackIndex < 0) throw new Error('trackIndex must be >= 0.');
    if (!animation) throw new Error('animation cannot be null.');
    let interrupt = true;
    let current = this.expandToIndex(trackIndex);
    if (current) {
      if (current.nextTrackLast === -1 && current.animation === animation) {
        // Don't mix from an entry that was never applied.
        this.tracks[trackIndex] = current.mixingFrom;
        this.queue.interrupt(current);
        this.queue.end(current);
        this.clearNext(current);
        current = current.mixingFrom;
        interrupt = false; // mixingFrom is current again, but don't interrupt it twice.
      } else this.clearNext(current);
    }
    const entry = this.trackEntry(trackIndex, animation, loop, current);
    this.setTrack(trackIndex, entry, interrupt);
    this.queue.drain();
    return entry;
  }

  /** Queues an animation by name. See {@link addAnimationWith}. */
  addAnimation(trackIndex: number, animationName: string, loop?: boolean, delay?: number): TrackEntry;
  /** Adds an animation to be played after the current or last queued animation for a track. */
  addAnimation(trackIndex: number, animation: Animation, loop?: boolean, delay?: number): TrackEntry;
  addAnimation(trackIndex: number, animationNameOrAnimation: string | Animation, loop = false, delay = 0): TrackEntry {
    if (typeof animationNameOrAnimation === 'string')
      return this.addAnimationWith(trackIndex, this.findAnimation(animationNameOrAnimation), loop, delay);
    return this.addAnimationWith(trackIndex, animationNameOrAnimation, loop, delay);
  }

  /** Adds an animation to be played after the current or last queued animation for a track. If the track has no
   * entries, this is equivalent to calling {@link setAnimationWith}.
   * @param delay If > 0, sets {@link TrackEntry.delay}. If <= 0, the delay set is the duration of the previous track
   *           entry minus any mix duration (from the {@link AnimationStateData}) plus the specified `delay` (ie the
   *           mix ends at (`delay` = 0) or before (`delay` < 0) the previous track entry duration). */
  addAnimationWith(trackIndex: number, animation: Animation, loop = false, delay = 0) {
    if (trackIndex < 0) throw new Error('trackIndex must be >= 0.');
    if (!animation) throw new Error('animation cannot be null.');

    let last = this.expandToIndex(trackIndex);
    if (last) {
      while (last.next) last = last.next;
    }

    const entry = this.trackEntry(trackIndex, animation, loop, last);

    if (!last) {
      this.setTrack(trackIndex, entry, true);
      this.queue.drain();
      if (delay < 0) delay = 0;
    } else {
      last.next = entry;
      entry.previous = last;
      if (delay <= 0) delay = Math.max(delay + last.getTrackComplete() - entry.mixDuration, 0);
    }

    entry.delay = delay;
    return entry;
  }

  /** Sets an empty animation for a track, discarding any queued animations, and sets the track entry's
   * {@link TrackEntry.mixDuration}. An empty animation has no timelines and serves as a placeholder for mixing in or
   * out. */
  setEmptyAnimation(trackIndex: number, mixDuration = 0) {
    const entry = this.setAnimationWith(trackIndex, AnimationState.emptyAnimation, false);
    entry.mixDuration = mixDuration;
    entry.trackEnd = mixDuration;
    return entry;
  }

  /** Adds an empty animation to be played after the current or last queued animation for a track, and sets the track
   * entry's {@link TrackEntry.mixDuration}. If the track has no entries, it is equivalent to calling
   * {@link setEmptyAnimation}. */
  addEmptyAnimation(trackIndex: number, mixDuration = 0, delay = 0) {
    const entry = this.addAnimationWith(trackIndex, AnimationState.emptyAnimation, false, delay);
    if (delay <= 0) entry.delay = Math.max(entry.delay + entry.mixDuration - mixDuration, 0);
    entry.mixDuration = mixDuration;
    entry.trackEnd = mixDuration;
    return entry;
  }

  /** Sets an empty animation for every track, discarding any queued animations, and mixes to it over the specified
   * mix duration. */
  setEmptyAnimations(mixDuration = 0) {
    const oldDrainDisabled = this.queue.drainDisabled;
    this.queue.drainDisabled = true;
    for (let i = 0, n = this.tracks.length; i < n; i++) {
      const current = this.tracks[i];
      if (current) this.setEmptyAnimation(current.trackIndex, mixDuration);
    }
    this.queue.drainDisabled = oldDrainDisabled;
    this.queue.drain();
  }

  expandToIndex(index: number) {
    if (index < this.tracks.length) return this.tracks[index];
    Utils.ensureArrayCapacity(this.tracks, index + 1, null);
    this.tracks.length = index + 1;
    return null;
  }

  trackEntry(trackIndex: number, animation: Animation, loop: boolean, last: TrackEntry | null) {
    const entry = this.trackEntryPool.obtain();
    entry.reset();
    entry.trackIndex = trackIndex;
    entry.animation = animation;
    entry.loop = loop;
    entry.additive = false;
    entry.reverse = false;
    entry.shortestRotation = false;

    entry.eventThreshold = 0;
    entry.alphaAttachmentThreshold = 0;
    entry.mixAttachmentThreshold = 0;
    entry.mixDrawOrderThreshold = 0;

    entry.animationStart = 0;
    entry.animationEnd = animation.duration;
    entry.animationLast = -1;
    entry.nextAnimationLast = -1;

    entry.delay = 0;
    entry.trackTime = 0;
    entry.trackLast = -1;
    entry.nextTrackLast = -1;
    entry.trackEnd = Number.MAX_VALUE;
    entry.timeScale = 1;

    entry.alpha = 1;
    entry.mixTime = 0;
    entry.mixDuration = !last ? 0 : this.data.getMix(last.animation!, animation);
    entry.totalAlpha = 0;
    entry.mixedOut = false;
    return entry;
  }

  /** Removes the {@link TrackEntry.next} entry and all entries after it for the specified entry. */
  clearNext(entry: TrackEntry) {
    let next = entry.next;
    while (next) {
      this.queue.dispose(next);
      next = next.next;
    }
    entry.next = null;
  }

  _animationsChanged() {
    this.animationsChanged = false;

    // Process in the order that animations are applied.
    const tracks = this.tracks;
    for (let i = 0, n = tracks.length; i < n; i++) {
      const track = tracks[i];
      if (!track || track.delay > 0) continue;
      let entry: TrackEntry | null = track;
      while (entry.mixingFrom) entry = entry.mixingFrom; // Move to last entry, then iterate in reverse.
      do {
        this.computeHold(entry, track);
        entry = entry.mixingTo;
      } while (entry);
    }

    this.propertyIds.clear();
  }

  computeHold(entry: TrackEntry, track: TrackEntry) {
    computeHold(this.propertyIds, entry, track);
  }

  private findAnimation(animationName: string) {
    const animation = this.data.skeletonData.findAnimation(animationName);
    if (!animation) throw new Error(`Animation not found: ${animationName}`);
    return animation;
  }

  /** Returns the track entry for the animation currently playing on the track, or null if no animation is currently
   * playing. */
  getTrack(trackIndex: number) {
    if (trackIndex < 0) throw new Error('trackIndex must be >= 0.');
    if (trackIndex >= this.tracks.length) return null;
    return this.tracks[trackIndex];
  }

  /** Adds a listener to receive events for all track entries. */
  addListener(listener: AnimationStateListener) {
    if (!listener) throw new Error('listener cannot be null.');
    this.listeners.push(listener);
  }

  /** Removes the listener added with {@link addListener}. */
  removeListener(listener: AnimationStateListener) {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) this.listeners.splice(index, 1);
  }

  /** Removes all listeners added with {@link addListener}. */
  clearListeners() {
    this.listeners.length = 0;
  }

  /** Discards all listener notifications that have not yet been delivered. */
  clearListenerNotifications() {
    this.queue.clear();
  }
}
