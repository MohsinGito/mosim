import { type Meters, type MixClip, Mixer, type MixTrack, type Seg } from "./mix";

/*
 * The sound mixer (an `AudioWorklet`, plan `studio-video` Phase 3). The engine worker sends
 * decoded sound (already at this rate and speed) with the timeline time it starts at; this mixes
 * every clip through its track's channel (`mix.ts`, shared with exports). Its clock is the edit's
 * master clock: the editor reads the time from the audio context, and pictures follow. About 20
 * times a second it sends the editor the levels for the meters.
 */

/** What the mixer sends the editor. */
export type MixerReport = { type: "meters"; meters: Meters };

/** Blocks between meter reports (≈ 50 ms at 48 kHz). */
const METER_EVERY = 18;

declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

export type { Meters, MixClip, MixTrack } from "./mix";

export type MixerMessage =
  | { type: "port"; port: MessagePort }
  | { type: "play"; epoch: number; t: number; at: number }
  | { type: "pause"; epoch: number }
  | { type: "clips"; clips: MixClip[]; tracks: MixTrack[] }
  | { type: "pcm"; epoch: number; clip: string; t0: number; ch: Float32Array[] };

class MixerNode extends AudioWorkletProcessor {
  private epoch = 0;
  private playing = false;
  private t0 = 0;
  private startFrame = 0;
  private segs: Seg[] = [];
  private mixer = new Mixer(sampleRate);
  private blocks = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<MixerMessage>) => this.message(e.data);
  }

  private message(m: MixerMessage) {
    switch (m.type) {
      case "port":
        m.port.onmessage = (e: MessageEvent<MixerMessage>) => this.message(e.data);
        return;
      case "play":
        this.epoch = m.epoch;
        this.t0 = m.t;
        this.startFrame = Math.round(m.at * sampleRate);
        this.playing = true;
        // Sound for this play may already be here (it comes on another port).
        this.segs = this.segs.filter((s) => s.epoch === m.epoch);
        return;
      case "pause":
        this.epoch = m.epoch;
        this.playing = false;
        this.segs = [];
        this.port.postMessage({
          type: "meters",
          meters: { tracks: {}, master: [0, 0] },
        } satisfies MixerReport);
        return;
      case "clips":
        this.mixer.setClips(m.clips);
        this.mixer.setTracks(m.tracks);
        return;
      case "pcm":
        if (m.epoch >= this.epoch && m.ch.length) {
          this.segs.push({ epoch: m.epoch, clip: m.clip, t0: m.t0, ch: m.ch });
        }
        return;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out?.[0];
    if (!out || !left || !this.playing) return true;
    const right = out[1] ?? left;
    const n = left.length;
    const rel = currentFrame - this.startFrame;
    if (rel + n <= 0) return true;
    const t = this.t0 + (rel / sampleRate) * 1e6;
    this.segs = this.mixer.block(this.segs, this.epoch, t, left, right, n, Math.max(0, -rel));
    if (++this.blocks >= METER_EVERY) {
      this.blocks = 0;
      this.port.postMessage({ type: "meters", meters: this.mixer.meters() } satisfies MixerReport);
    }
    return true;
  }
}

registerProcessor("mosim-mixer", MixerNode);
