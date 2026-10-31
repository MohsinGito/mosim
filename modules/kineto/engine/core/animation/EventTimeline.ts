import type { Skeleton } from '../Skeleton';
import type { Event } from './Event';
import type { MixFrom } from './MixFrom';
import { Property } from './Property';
import { Timeline } from './Timeline';

/** Fires an {@link Event} when specific animation times are reached. */
export class EventTimeline extends Timeline {
  static propertyIds = [`${Property.event}`];

  /** The event for each frame. */
  events: Array<Event>;

  constructor(frameCount: number) {
    super(frameCount, ...EventTimeline.propertyIds);
    this.events = new Array<Event>(frameCount);
    this.instant = true;
  }

  getFrameCount() {
    return this.frames.length;
  }

  /** Sets the time in seconds and the event for the specified key frame. */
  setFrame(frame: number, event: Event) {
    this.frames[frame] = event.time;
    this.events[frame] = event;
  }

  /** Fires events for frames > `lastTime` and <= `time`. */
  apply(
    skeleton: Skeleton | null,
    lastTime: number,
    time: number,
    firedEvents: Array<Event> | null,
    alpha: number,
    from: MixFrom,
    _add: boolean,
    _out: boolean,
    _appliedPose: boolean,
  ) {
    if (!firedEvents) return;

    const frames = this.frames;
    const frameCount = this.frames.length;

    if (lastTime > time) {
      // Apply after lastTime for looped animations.
      this.apply(skeleton, lastTime, Number.MAX_VALUE, firedEvents, alpha, from, false, false, false);
      lastTime = -1;
    } else if (lastTime >= frames[frameCount - 1])
      // Last time is after last frame.
      return;
    if (time < frames[0]) return;

    let i = 0;
    if (lastTime < frames[0]) i = 0;
    else {
      i = Timeline.search(frames, lastTime) + 1;
      const frameTime = frames[i];
      while (i > 0) {
        // Fire multiple events with the same frame.
        if (frames[i - 1] !== frameTime) break;
        i--;
      }
    }
    for (; i < frameCount && time >= frames[i]; i++) firedEvents.push(this.events[i]);
  }
}
