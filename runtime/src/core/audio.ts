/**
 * Sound events (`.mosim/content/audio/events.json`) and buses (`audio/buses.json`). Engine-free: this
 * picks the clip, volume and rate for a play, honouring cooldowns; adapters do the playing.
 */
import type { JsonObject } from "./json";
import { num, obj, pair, str } from "./json";

export interface SoundPlay {
  event: string;
  clip: string;
  bus: string;
  /** Event volume × bus volume × master. */
  volume: number;
  /** Playback rate from the event's pitch range. */
  rate: number;
  loop: boolean;
  /** Fade-in for music, ms. */
  fade: number;
}

export class SoundEvents {
  private last = new Map<string, number>();
  private busVolume = new Map<string, number>();

  constructor(
    private readonly events: () => Record<string, JsonObject>,
    private readonly buses: () => Record<string, JsonObject>,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = () => performance.now(),
  ) {}

  has(id: string): boolean {
    return id in this.events();
  }

  /** Overrides a bus volume at runtime (settings sliders). */
  setBusVolume(bus: string, volume: number): void {
    this.busVolume.set(bus, Math.min(1, Math.max(0, volume)));
  }

  busLevel(bus: string): number {
    const set = this.busVolume.get(bus);
    if (set !== undefined) return set;
    return num(obj(this.buses()[bus])?.volume) ?? 1;
  }

  /** What to play for `id` now, or undefined when the event is unknown or cooling down. */
  pick(id: string): SoundPlay | undefined {
    const e = this.events()[id];
    if (!e) return undefined;
    const clips = Array.isArray(e.clips)
      ? e.clips.flatMap((c) => (typeof c === "string" ? [c] : []))
      : [];
    if (clips.length === 0) return undefined;
    const t = this.now();
    const cooldown = num(e.cooldown) ?? 0;
    const prev = this.last.get(id);
    if (cooldown > 0 && prev !== undefined && t - prev < cooldown) return undefined;
    this.last.set(id, t);
    const clip = clips[Math.floor(this.random() * clips.length)] ?? clips[0] ?? "";
    const [lo, hi] = pair(e.pitch) ?? [1, 1];
    const bus = str(e.bus) ?? "sfx";
    return {
      event: id,
      clip,
      bus,
      volume: (num(e.volume) ?? 1) * this.busLevel(bus) * this.busLevel("master"),
      rate: lo + (hi - lo) * this.random(),
      loop: e.loop === true,
      fade: num(e.fade) ?? 0,
    };
  }

  /** Buses that duck while `bus` plays: `[{ bus, amount, fade }]`. */
  duckedBy(bus: string): { bus: string; amount: number; fade: number }[] {
    const out: { bus: string; amount: number; fade: number }[] = [];
    for (const [name, def] of Object.entries(this.buses())) {
      const duck = obj(def.duck);
      const by = Array.isArray(duck?.by) ? duck.by : [];
      if (by.includes(bus)) {
        out.push({ bus: name, amount: num(duck?.amount) ?? 0.5, fade: num(duck?.fade) ?? 200 });
      }
    }
    return out;
  }
}
