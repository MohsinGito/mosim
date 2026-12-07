/**
 * Plays sound events (`.mosim/content/audio/events.json`) with Web Audio: no engine needed. Picks the clip
 * (pitch range, cooldown, bus volume) through the core's `SoundEvents`, loads and decodes it on
 * first use, ducks buses, and cross-fades music. The context starts on the first user gesture.
 */
import type { SoundPlay } from "../core/audio";
import { audioUrl } from "../core/content";
import type { MosimRuntime } from "../core/runtime";

export class SoundPlayer {
  private ctx: AudioContext | undefined;
  private master: GainNode | undefined;
  private buses = new Map<string, GainNode>();
  private buffers = new Map<string, Promise<AudioBuffer | undefined>>();
  private music:
    | { id: string; gain: GainNode; source: AudioBufferSourceNode; level: number }
    | undefined;
  private muted = false;

  constructor(private readonly runtime: MosimRuntime) {
    if (typeof window === "undefined") return;
    const unlock = () => {
      void this.context()?.resume();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
  }

  private context(): AudioContext | undefined {
    if (this.ctx) return this.ctx;
    if (typeof AudioContext === "undefined") return undefined;
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(this.ctx.destination);
    return this.ctx;
  }

  /** The gain node of a bus (event volume already includes the bus level; this one ducks). */
  private bus(name: string): GainNode | undefined {
    const ctx = this.context();
    if (!ctx || !this.master) return undefined;
    let g = this.buses.get(name);
    if (!g) {
      g = ctx.createGain();
      g.connect(this.master);
      this.buses.set(name, g);
    }
    return g;
  }

  private buffer(clip: string): Promise<AudioBuffer | undefined> {
    const url = audioUrl(this.runtime.content, clip);
    let p = this.buffers.get(url);
    if (!p) {
      p = fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then((data) => (this.context() as AudioContext).decodeAudioData(data))
        .catch((err: unknown) => {
          console.warn(
            `[mosim] could not load sound ${clip} (${url}): ${err instanceof Error ? err.message : String(err)}`,
          );
          return undefined;
        });
      this.buffers.set(url, p);
    }
    return p;
  }

  /** Mutes everything (Mosim's mute button). */
  mute(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx)
      this.master.gain.setValueAtTime(muted ? 0 : 1, this.ctx.currentTime);
  }

  /** Plays a one-shot sound event. Unknown events warn in dev (and show in Mosim's checks). */
  play(id: string): void {
    if (!this.runtime.sounds.has(id)) {
      this.runtime.warn(`no sound event "${id}" in audio/events.json`);
      return;
    }
    const play = this.runtime.sounds.pick(id);
    if (play) void this.start(play, false);
  }

  /** Starts a looping music event, replacing the current one with a cross-fade. */
  playMusic(id: string): void {
    if (this.music?.id === id) return;
    if (!this.runtime.sounds.has(id)) {
      this.runtime.warn(`no music event "${id}" in audio/events.json`);
      return;
    }
    const play = this.runtime.sounds.pick(id);
    if (!play) return;
    this.stopMusic(play.fade || 400);
    void this.start({ ...play, loop: true }, true);
  }

  stopMusic(fade = 400): void {
    const m = this.music;
    this.music = undefined;
    if (!m || !this.ctx) return;
    const t = this.ctx.currentTime;
    m.gain.gain.cancelScheduledValues(t);
    m.gain.gain.setValueAtTime(m.gain.gain.value, t);
    m.gain.gain.linearRampToValueAtTime(0, t + fade / 1000);
    m.source.stop(t + fade / 1000 + 0.05);
  }

  /** Re-applies bus levels to the playing music (after `volume()`). */
  refreshMusic(): void {
    const m = this.music;
    if (!m || !this.ctx) return;
    const level = this.runtime.sounds.busLevel("music") * this.runtime.sounds.busLevel("master");
    m.gain.gain.setTargetAtTime(level, this.ctx.currentTime, 0.05);
    m.level = level;
  }

  private async start(play: SoundPlay, isMusic: boolean): Promise<void> {
    const ctx = this.context();
    const out = this.bus(play.bus);
    if (!ctx || !out) return;
    const buf = await this.buffer(play.clip);
    if (!buf) return;
    if (isMusic && this.music) return; // another track started while this one loaded
    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.loop = play.loop;
    source.playbackRate.value = play.rate;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    if (play.fade > 0) {
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(play.volume, t + play.fade / 1000);
    } else gain.gain.value = play.volume;
    source.connect(gain).connect(out);
    source.start();
    if (isMusic) this.music = { id: play.event, gain, source, level: play.volume };
    this.duck(play.bus, source);
  }

  /** Lowers buses that duck under `bus` while `source` plays. */
  private duck(bus: string, source: AudioBufferSourceNode): void {
    const rules = this.runtime.sounds.duckedBy(bus);
    const ctx = this.ctx;
    if (rules.length === 0 || !ctx) return;
    for (const r of rules)
      this.bus(r.bus)?.gain.setTargetAtTime(r.amount, ctx.currentTime, r.fade / 3000);
    source.addEventListener("ended", () => {
      for (const r of rules)
        this.bus(r.bus)?.gain.setTargetAtTime(1, ctx.currentTime, r.fade / 3000);
    });
  }
}
