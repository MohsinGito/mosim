import type { Channel, Layer } from './spec';

/** Additive offsets: f(frame) per bone/channel. */
export type Additive = (frame: number) => number;

const TAU = Math.PI * 2;

export function bump(frame: number, center: number, width: number) {
  const x = (frame - center) / width;
  return Math.abs(x) >= 1 ? 0 : 0.5 * (1 + Math.cos(Math.PI * x));
}

/** Smooth deterministic noise in -1..1. */
export function noise(x: number, seed: number) {
  const h = (i: number) => {
    const s = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
    return (s - Math.floor(s)) * 2 - 1;
  };
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}

export function waveFn(l: Extract<Layer, { type: 'wave' }>, index: number): Additive {
  const amp = l.amp * Math.pow(l.gain ?? 1, index);
  const lag = (l.lag ?? 0) * index;
  return (f) => {
    if ((l.from !== undefined && f < l.from) || (l.to !== undefined && f > l.to)) return 0;
    return amp * Math.sin((TAU * (f - lag)) / l.period + ((l.phase ?? 0) * Math.PI) / 180);
  };
}

export function squashFns(l: Extract<Layer, { type: 'squash' }>): { sx: Additive; sy: Additive } {
  // Volume kept: sx * sy stays ~1.
  const amt = (f: number) => l.at.reduce((s, a) => s + a.amount * bump(f, a.frame, a.width ?? 4), 0);
  return { sx: (f) => 1 / (1 - amt(f)) - 1, sy: (f) => -amt(f) };
}

export function settleFn(l: Extract<Layer, { type: 'settle' }>, fps: number): Additive {
  const freq = l.freq ?? 3, decay = l.decay ?? 6;
  return (f) => {
    if (f < l.frame) return 0;
    const t = (f - l.frame) / fps;
    return l.amp * Math.exp(-decay * t) * Math.sin(TAU * freq * t);
  };
}

export function shakeFn(l: Extract<Layer, { type: 'shake' }>, ch: Channel, fps: number): Additive {
  const seed = (l.seed ?? 1) + ch.length * 13;
  const span = Math.max(1, l.to - l.from);
  return (f) => {
    if (f < l.from || f > l.to) return 0;
    const fall = 1 - (f - l.from) / span;
    return l.amp * fall * noise((f * 30) / fps, seed);
  };
}

export function driftFn(l: Extract<Layer, { type: 'drift' }>, index: number, ch: Channel, frames: number): Additive {
  const amp = (l.amp ?? 1) * (ch === 'rotate' ? 1 : 0.6);
  const from = l.from ?? 0, to = l.to ?? frames;
  return (f) => {
    if (f < from || f > to) return 0;
    const edge = Math.min(1, (f - from) / 4, (to - f) / 4);
    return amp * edge * noise(f / 9, (l.seed ?? 7) + index * 31 + ch.length);
  };
}
