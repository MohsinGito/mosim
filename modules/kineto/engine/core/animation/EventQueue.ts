import type { AnimationState } from './AnimationState';
import type { Event } from './Event';
import type { TrackEntry } from './TrackEntry';

export enum EventType {
  start = 0,
  interrupt = 1,
  end = 2,
  dispose = 3,
  complete = 4,
  event = 5,
}

/** The interface to implement for receiving TrackEntry events. It is always safe to call AnimationState methods when
 * receiving events. */
export interface AnimationStateListener {
  /** Invoked when this entry has been set as the current entry. */
  start?: (entry: TrackEntry) => void;
  /** Invoked when another entry has replaced this entry as the current entry. This entry may continue being applied
   * for mixing. */
  interrupt?: (entry: TrackEntry) => void;
  /** Invoked when this entry is no longer the current entry and will never be applied again. */
  end?: (entry: TrackEntry) => void;
  /** Invoked when this entry will be disposed. References to the entry should not be kept after this is called. */
  dispose?: (entry: TrackEntry) => void;
  /** Invoked every time this entry's animation completes a loop. */
  complete?: (entry: TrackEntry) => void;
  /** Invoked when this entry's animation triggers an event. */
  event?: (entry: TrackEntry, event: Event) => void;
}

export abstract class AnimationStateAdapter implements AnimationStateListener {
  start(_entry: TrackEntry) {}
  interrupt(_entry: TrackEntry) {}
  end(_entry: TrackEntry) {}
  dispose(_entry: TrackEntry) {}
  complete(_entry: TrackEntry) {}
  event(_entry: TrackEntry, _event: Event) {}
}

export class EventQueue {
  objects: Array<EventType | TrackEntry | Event> = [];
  drainDisabled = false;
  animState: AnimationState;
  private readonly listeners: AnimationStateListener[] = [];

  constructor(animState: AnimationState) {
    this.animState = animState;
  }

  start(entry: TrackEntry) {
    this.objects.push(EventType.start, entry);
    this.animState.animationsChanged = true;
  }

  interrupt(entry: TrackEntry) {
    this.objects.push(EventType.interrupt, entry);
  }

  end(entry: TrackEntry) {
    this.objects.push(EventType.end, entry);
    this.animState.animationsChanged = true;
  }

  dispose(entry: TrackEntry) {
    this.objects.push(EventType.dispose, entry);
  }

  complete(entry: TrackEntry) {
    this.objects.push(EventType.complete, entry);
  }

  event(entry: TrackEntry, event: Event) {
    this.objects.push(EventType.event, entry, event);
  }

  drain() {
    if (this.drainDisabled) return; // Not reentrant.
    this.drainDisabled = true;

    const objects = this.objects;
    const listeners = this.listeners;
    // Don't cache objects.length so callbacks can queue their own events.
    for (let i = 0; i < objects.length; i += 2) {
      const type = objects[i] as EventType;
      const entry = objects[i + 1] as TrackEntry;
      // Snapshot so listeners can be added or removed by callbacks.
      const stateListeners = this.animState.listeners;
      listeners.length = 0;
      for (let ii = 0, n = stateListeners.length; ii < n; ii++) listeners.push(stateListeners[ii]);
      switch (type) {
        case EventType.start:
          entry.listener?.start?.(entry);
          for (let ii = 0; ii < listeners.length; ii++) listeners[ii].start?.(entry);
          break;
        case EventType.interrupt:
          entry.listener?.interrupt?.(entry);
          for (let ii = 0; ii < listeners.length; ii++) listeners[ii].interrupt?.(entry);
          break;
        case EventType.end:
          entry.listener?.end?.(entry);
          for (let ii = 0; ii < listeners.length; ii++) listeners[ii].end?.(entry);
        // falls through
        case EventType.dispose:
          entry.listener?.dispose?.(entry);
          for (let ii = 0; ii < listeners.length; ii++) listeners[ii].dispose?.(entry);
          this.animState.trackEntryPool.free(entry);
          break;
        case EventType.complete:
          entry.listener?.complete?.(entry);
          for (let ii = 0; ii < listeners.length; ii++) listeners[ii].complete?.(entry);
          break;
        case EventType.event: {
          const event = objects[i++ + 2] as Event;
          entry.listener?.event?.(entry, event);
          for (let ii = 0; ii < listeners.length; ii++) listeners[ii].event?.(entry, event);
          break;
        }
      }
    }
    listeners.length = 0;
    this.clear();

    this.drainDisabled = false;
  }

  clear() {
    this.objects.length = 0;
  }
}
