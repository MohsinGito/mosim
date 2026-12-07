import { describe, expect, it } from "vitest";
import type { TrackMix } from "@/generated/TrackMix";
import { CLEAN_DELAY, Cleaner, Compressor, Eq, Fft } from "./dsp";
import { BLOCK, type MixClip, Mixer, type Seg } from "./mix";
import { PLAIN_MIX } from "./ops";

const RATE = 48_000;

const tone = (hz: number, n: number, amp = 0.5) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE));

/** A repeatable noise (no `Math.random`). */
function noise(n: number, amp: number, seed = 1) {
  let s = seed;
  return Float32Array.from({ length: n }, () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 2 ** 32 - 0.5) * 2 * amp;
  });
}

const rms = (x: Float32Array, from = 0, to = x.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (x[i] as number) ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
};

const clip = (over: Partial<MixClip> = {}): MixClip => ({
  id: "a",
  track: "t1",
  start: 0,
  end: 2_000_000,
  volume: 1,
  keys: undefined,
  fadeIn: 0,
  fadeOut: 0,
  duck: 0,
  clean: { gate: 0, denoise: 0 },
  ...over,
});

/** Mixes `src` (mono, from time 0) through one track for `n` frames. */
function mixOf(src: Float32Array, mix: Partial<TrackMix> = {}, c: Partial<MixClip> = {}) {
  const m = new Mixer(RATE);
  m.setClips([clip(c)]);
  m.setTracks([{ id: "t1", mix: { ...PLAIN_MIX, ...mix } }]);
  let segs: Seg[] = [{ epoch: 0, clip: "a", t0: 0, ch: [src, src] }];
  const n = src.length;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let at = 0; at < n; at += BLOCK) {
    const k = Math.min(BLOCK, n - at);
    segs = m.block(
      segs,
      0,
      (at / RATE) * 1e6,
      l.subarray(at, at + k),
      r.subarray(at, at + k),
      k,
      0,
    );
  }
  return { l, r, meters: m.meters() };
}

describe("the mixer", () => {
  it("leaves sound as it is on a plain channel", () => {
    const src = tone(440, RATE / 2, 0.5);
    const { l, r } = mixOf(src);
    for (let i = 0; i < src.length; i += 97) {
      expect(l[i]).toBeCloseTo(src[i] as number, 5);
      expect(r[i]).toBeCloseTo(src[i] as number, 5);
    }
  });

  it("pans and sets the level", () => {
    const src = tone(440, RATE / 4, 0.4);
    const { l, r } = mixOf(src, { pan: 1, volume: 0.5 });
    expect(rms(l)).toBeLessThan(1e-6);
    expect(rms(r)).toBeCloseTo(rms(src) * 0.5, 3);
  });

  it("meters each track and the master", () => {
    const { meters } = mixOf(tone(440, RATE / 4, 0.4), { volume: 0.5 });
    expect(meters.tracks.t1).toBeCloseTo(0.2, 2);
    expect(meters.master[0]).toBeCloseTo(0.2, 2);
  });

  it("keeps the master under the limiter's ceiling", () => {
    const { l } = mixOf(tone(440, RATE / 4, 0.9), { volume: 2 });
    expect(Math.max(...l.map(Math.abs))).toBeLessThanOrEqual(0.981);
  });

  it("adds a reverb tail after the sound stops", () => {
    const n = RATE;
    const src = new Float32Array(n);
    src.set(tone(440, RATE / 10, 0.5));
    const dry = mixOf(src);
    const wet = mixOf(src, { reverb: 1 });
    const after = [RATE / 5, RATE / 2] as const;
    expect(rms(dry.l, ...after)).toBeLessThan(1e-6);
    expect(rms(wet.l, ...after)).toBeGreaterThan(1e-3);
  });

  it("lines cleaned sound up with the picture", () => {
    // A gate that never closes and no noise removal: the same sound, at the same time.
    const src = tone(300, RATE / 2, 0.5);
    const plain = mixOf(src);
    const cleaned = mixOf(src, {}, { clean: { gate: 0.0001, denoise: 0 } });
    for (let i = BLOCK * 8; i < src.length - CLEAN_DELAY; i += 101) {
      expect(cleaned.l[i]).toBeCloseTo(plain.l[i] as number, 3);
    }
  });
});

describe("the channel's EQ and compressor", () => {
  it("lifts the lows and cuts the highs", () => {
    const run = (hz: number, low: number, high: number) => {
      const eq = new Eq(RATE);
      const l = tone(hz, RATE / 4);
      const r = l.slice();
      eq.run(l, r, l.length, low, 0, high);
      return rms(l, RATE / 8) / rms(tone(hz, RATE / 4), RATE / 8);
    };
    expect(20 * Math.log10(run(50, 12, 0))).toBeGreaterThan(10);
    expect(20 * Math.log10(run(15_000, 0, -12))).toBeLessThan(-10);
    expect(run(1000, 12, -12)).toBeGreaterThan(0.7);
  });

  it("squeezes loud sound closer to quiet sound", () => {
    const level = (amp: number) => {
      const c = new Compressor(RATE);
      const l = tone(200, RATE / 2, amp);
      const r = l.slice();
      c.run(l, r, l.length, 1);
      return rms(l, RATE / 4);
    };
    const inRatio = 0.9 / 0.09;
    expect(level(0.9) / level(0.09)).toBeLessThan(inRatio / 3);
  });
});

describe("voice clean-up", () => {
  it("brings steady hiss down and keeps the voice", () => {
    const n = RATE * 2;
    const hiss = noise(n, 0.05);
    // Words: a tone on for 250 ms, off for 150 ms.
    const voice = tone(220, n, 0.3).map((v, i) => ((i / RATE) % 0.4 < 0.25 ? v : 0));
    const mixed = voice.map((v, i) => v + (hiss[i] as number));
    const out = (src: Float32Array) => {
      const k = new Cleaner(RATE);
      const l = new Float32Array(n);
      const r = new Float32Array(n);
      for (let at = 0; at < n; at += BLOCK) {
        const s = src.subarray(at, at + BLOCK);
        k.run(s, s, l.subarray(at, at + BLOCK), r.subarray(at, at + BLOCK), s.length, 1, 0);
      }
      return l;
    };
    // Hiss alone: much quieter once the floor is learned.
    expect(rms(out(hiss), RATE) / rms(hiss, RATE)).toBeLessThan(0.35);
    // The voice comes through.
    const kept = rms(out(mixed), RATE) / rms(voice, RATE);
    expect(kept).toBeGreaterThan(0.8);
    expect(kept).toBeLessThan(1.15);
  });

  it("closes the gate between words", () => {
    const n = RATE;
    const src = noise(n, 0.002);
    src.set(tone(220, RATE / 4, 0.4), 0);
    const k = new Cleaner(RATE);
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let at = 0; at < n; at += BLOCK) {
      const s = src.subarray(at, at + BLOCK);
      k.run(s, s, l.subarray(at, at + BLOCK), r.subarray(at, at + BLOCK), s.length, 0, 1);
    }
    expect(rms(l, RATE / 10, RATE / 5)).toBeGreaterThan(0.2);
    expect(rms(l, (RATE * 17) / 20)).toBeLessThan(1e-4);
  });
});

describe("the FFT", () => {
  it("round-trips", () => {
    const f = new Fft(64);
    const x = noise(64, 1);
    const re = x.slice();
    const im = new Float32Array(64);
    f.run(re, im);
    f.run(re, im, true);
    for (let i = 0; i < 64; i++) expect((re[i] as number) / 64).toBeCloseTo(x[i] as number, 4);
  });
});
