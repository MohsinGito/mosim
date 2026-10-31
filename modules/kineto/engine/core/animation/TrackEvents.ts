import type { Event } from './Event';
import type { EventQueue } from './EventQueue';
import { EventTimeline } from './EventTimeline';
import type { TrackEntry } from './TrackEntry';

/** Queues fired events and the complete event for the entry, in the order they occurred. */
export function queueTrackEvents(queue: EventQueue, events: Event[], entry: TrackEntry, animationTime: number) {
  const animationStart = entry.animationStart,
    animationEnd = entry.animationEnd,
    duration = animationEnd - animationStart;
  const reverse = entry.reverse;
  let split = entry.trackLast % duration;
  if (reverse) split = duration - split;

  // Queue events before complete.
  let i = 0;
  const n = events.length;
  for (; i < n; i++) {
    const event = events[i];
    if (event.time < split !== reverse) break;
    if (event.time >= animationStart && event.time <= animationEnd) queue.event(entry, event);
  }

  // Queue complete if completed a loop iteration or the animation.
  let complete = false;
  if (entry.loop) {
    if (duration === 0) complete = true;
    else {
      const cycles = (entry.trackTime / duration) | 0;
      complete = cycles > 0 && cycles > ((entry.trackLast / duration) | 0);
    }
  } else complete = animationTime >= animationEnd && entry.animationLast < animationEnd;
  if (complete) queue.complete(entry);

  // Queue events after complete.
  for (; i < n; i++) {
    const event = events[i];
    if (event.time >= animationStart && event.time <= animationEnd) queue.event(entry, event);
  }
}

/** Collects the events of a reversed entry between `animationLast` and `animationTime`. */
export function reverseEvents(events: Event[], entry: TrackEntry, animationLast: number, animationTime: number) {
  const animation = entry.animation!;
  const duration = animation.duration,
    from = duration - animationLast,
    to = duration - animationTime;
  const timelines = animation.timelines;
  for (let i = 0, n = timelines.length; i < n; i++) {
    const eventTimeline = timelines[i];
    if (!(eventTimeline instanceof EventTimeline)) continue;
    const timelineEvents = eventTimeline.events;
    const frames = eventTimeline.frames;
    const frameCount = frames.length;
    if (from >= to) {
      // from -> to
      for (let ii = 0; ii < frameCount; ii++) {
        if (frames[ii] < to) continue;
        if (frames[ii] >= from) break;
        events.push(timelineEvents[ii]);
      }
    } else {
      let ii = 0;
      for (; ii < frameCount; ii++) {
        // from -> 0
        if (frames[ii] >= from) break;
        events.push(timelineEvents[ii]);
      }
      ii = 0; // end -> to
      for (; ii < frameCount; ii++) if (frames[ii] >= to) break;
      for (; ii < frameCount; ii++) events.push(timelineEvents[ii]);
    }
  }
}
