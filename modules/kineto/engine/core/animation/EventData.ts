import { Event } from './Event';

/** Stores the setup pose values for an {@link Event}. */
export class EventData {
  name: string;
  _audioPath: string | null = null;

  get audioPath(): string | null {
    return this._audioPath;
  }

  set audioPath(audioPath: string | null) {
    if (audioPath == null) throw new Error('audioPath cannot be null.');
    this._audioPath = audioPath;
  }

  readonly setupPose: Event = new Event(-1, this);

  constructor(name: string) {
    this.name = name;
  }
}
