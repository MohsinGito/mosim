import type { EventData } from './EventData';

/** Stores the current pose values for an {@link Event}. */
export class Event {
  time = 0;
  readonly data: EventData;
  intValue = 0;
  floatValue = 0;
  stringValue: string | null = null;
  volume = 0;
  balance = 0;

  constructor(time: number, data: EventData) {
    if (!data) throw new Error('data cannot be null.');
    this.time = time;
    this.data = data;
  }
}
