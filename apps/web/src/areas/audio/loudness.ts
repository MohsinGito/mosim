/**
 * Integrated loudness (ITU-R BS.1770-4, as LUFS) and waveform peaks. Pure functions over PCM
 * channels so they run on decoded `AudioBuffer`s and in tests alike.
 */

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** The two K-weighting stages (high shelf, then high pass) for a sample rate. */
export function kWeighting(sampleRate: number): [Biquad, Biquad] {
  // Stage 1: high shelf (+4 dB above ~1.7 kHz), the head's acoustic effect.
  const g = 3.99984385397;
  const q1 = 0.7071752369554193;
  const f1 = 1681.9744509555319;
  const k1 = Math.tan((Math.PI * f1) / sampleRate);
  const vh = 10 ** (g / 20);
  const vb = vh ** 0.499666774155;
  const d1 = 1 + k1 / q1 + k1 * k1;
  const shelf: Biquad = {
    b0: (vh + (vb * k1) / q1 + k1 * k1) / d1,
    b1: (2 * (k1 * k1 - vh)) / d1,
    b2: (vh - (vb * k1) / q1 + k1 * k1) / d1,
    a1: (2 * (k1 * k1 - 1)) / d1,
    a2: (1 - k1 / q1 + k1 * k1) / d1,
  };
  // Stage 2: RLB high pass at ~38 Hz.
  const q2 = 0.5003270373253953;
  const f2 = 38.13547087613982;
  const k2 = Math.tan((Math.PI * f2) / sampleRate);
  const d2 = 1 + k2 / q2 + k2 * k2;
  const highPass: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k2 * k2 - 1)) / d2,
    a2: (1 - k2 / q2 + k2 * k2) / d2,
  };
  return [shelf, highPass];
}

function filter(input: Float32Array, f: Biquad): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i] ?? 0;
    const y = f.b0 * x + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    out[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
  return out;
}

const ABSOLUTE_GATE = -70;
const RELATIVE_GATE = -10;

/**
 * Integrated loudness in LUFS: K-weighted, 400 ms blocks with 75% overlap, gated at −70 LUFS and
 * then at 10 LU below the mean. Clips shorter than one block are measured as a single block.
 * Returns `-Infinity` for silence. Every channel is weighted 1 (mono and stereo game audio).
 */
export function integratedLoudness(channels: Float32Array[], sampleRate: number): number {
  if (channels.length === 0 || !channels[0] || channels[0].length === 0) return -Infinity;
  const [shelf, highPass] = kWeighting(sampleRate);
  const weighted = channels.map((c) => filter(filter(c, shelf), highPass));
  const length = channels[0].length;
  const block = Math.max(1, Math.round(sampleRate * 0.4));
  const step = Math.max(1, Math.round(block / 4));
  const size = Math.min(block, length);

  const powers: number[] = [];
  for (let start = 0; start + size <= length; start += step) {
    let sum = 0;
    for (const ch of weighted) {
      let ms = 0;
      for (let i = start; i < start + size; i++) {
        const v = ch[i] ?? 0;
        ms += v * v;
      }
      sum += ms / size;
    }
    powers.push(sum);
    if (size < block) break;
  }
  const lufs = (p: number) => -0.691 + 10 * Math.log10(p);
  const mean = (ps: number[]) => ps.reduce((a, b) => a + b, 0) / ps.length;

  const absolute = powers.filter((p) => p > 0 && lufs(p) > ABSOLUTE_GATE);
  if (absolute.length === 0) return -Infinity;
  const threshold = lufs(mean(absolute)) + RELATIVE_GATE;
  const relative = absolute.filter((p) => lufs(p) > threshold);
  return lufs(mean(relative.length > 0 ? relative : absolute));
}

/** Peak absolute value of every channel, in `bins` buckets (0..1), for drawing a waveform. */
export function peaks(channels: Float32Array[], bins: number): number[] {
  const length = channels[0]?.length ?? 0;
  const out = new Array<number>(bins).fill(0);
  if (length === 0) return out;
  for (let b = 0; b < bins; b++) {
    const from = Math.floor((b * length) / bins);
    const to = Math.max(from + 1, Math.floor(((b + 1) * length) / bins));
    let peak = 0;
    for (const ch of channels) {
      for (let i = from; i < to && i < length; i++) {
        const v = Math.abs(ch[i] ?? 0);
        if (v > peak) peak = v;
      }
    }
    out[b] = Math.min(1, peak);
  }
  return out;
}

/** `-14.2 LUFS`, or `silent`. */
export function formatLufs(lufs: number | undefined): string {
  if (lufs === undefined) return "–";
  return Number.isFinite(lufs) ? `${lufs.toFixed(1)} LUFS` : "silent";
}

/** `0.42 s` or `1:05`. */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
