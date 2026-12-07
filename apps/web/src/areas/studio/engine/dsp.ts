/*
 * Sound processing for the mixer (plan `studio-video`, Phase 6 item 6), shared by the live mixer
 * (`mixer.worklet.ts`) and exports (`offline.ts`) through `mix.ts`: a track's EQ (RBJ biquads),
 * compressor and the room reverb (Freeverb), and a clip's voice clean-up (noise gate and STFT
 * noise removal). Plain arrays and loops: it runs on the audio thread 375 times a second.
 */

const dbToGain = (db: number) => 10 ** (db / 20);
const gainToDb = (g: number) => 20 * Math.log10(Math.max(g, 1e-9));

/** One second-order filter (direct form I), one per channel. */
class Biquad {
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  private z = [0, 0, 0, 0, 0, 0, 0, 0];

  /** RBJ cookbook: `low` shelf, `peak`, `high` shelf at `f0` Hz with `db` gain. */
  set(kind: "low" | "peak" | "high", f0: number, db: number, rate: number) {
    const A = 10 ** (db / 40);
    const w = (2 * Math.PI * Math.min(f0, rate * 0.45)) / rate;
    const cos = Math.cos(w);
    const sin = Math.sin(w);
    let b0: number;
    let b1: number;
    let b2: number;
    let a0: number;
    let a1: number;
    let a2: number;
    if (kind === "peak") {
      const alpha = sin / (2 * 0.8);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    } else {
      // Shelf slope S = 1.
      const alpha = (sin / 2) * Math.SQRT2;
      const k = 2 * Math.sqrt(A) * alpha;
      const s = kind === "low" ? 1 : -1;
      b0 = A * (A + 1 - s * (A - 1) * cos + k);
      b1 = 2 * s * A * (A - 1 - s * (A + 1) * cos);
      b2 = A * (A + 1 - s * (A - 1) * cos - k);
      a0 = A + 1 + s * (A - 1) * cos + k;
      a1 = -2 * s * (A - 1 + s * (A + 1) * cos);
      a2 = A + 1 + s * (A - 1) * cos - k;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  /** Filters channel `ch` (0 or 1) in place. */
  run(x: Float32Array, n: number, ch: number) {
    const z = this.z;
    const o = ch * 4;
    let x1 = z[o] as number;
    let x2 = z[o + 1] as number;
    let y1 = z[o + 2] as number;
    let y2 = z[o + 3] as number;
    const { b0, b1, b2, a1, a2 } = this;
    for (let i = 0; i < n; i++) {
      const v = x[i] as number;
      const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = v;
      y2 = y1;
      y1 = Math.abs(y) < 1e-20 ? 0 : y;
      x[i] = y;
    }
    z[o] = x1;
    z[o + 1] = x2;
    z[o + 2] = y1;
    z[o + 3] = y2;
  }
}

/** Lows (120 Hz shelf), middle (1 kHz) and highs (8 kHz shelf), gains in dB. */
export class Eq {
  private bands = [new Biquad(), new Biquad(), new Biquad()];
  private key = "";

  constructor(private rate: number) {}

  run(l: Float32Array, r: Float32Array, n: number, low: number, mid: number, high: number) {
    const key = `${low}|${mid}|${high}`;
    if (key !== this.key) {
      this.key = key;
      this.bands[0]?.set("low", 120, low, this.rate);
      this.bands[1]?.set("peak", 1000, mid, this.rate);
      this.bands[2]?.set("high", 8000, high, this.rate);
    }
    const gains = [low, mid, high];
    this.bands.forEach((b, i) => {
      if (gains[i] === 0) return;
      b.run(l, n, 0);
      b.run(r, n, 1);
    });
  }
}

/**
 * A stereo-linked compressor whose one setting (`amount`, 0..1) moves threshold, ratio and
 * make-up together: 0 leaves the sound alone, 1 squeezes it hard and lifts it back up.
 */
export class Compressor {
  /** Gain reduction now (dB, ≤ 0). */
  private gr = 0;
  private att: number;
  private rel: number;

  constructor(rate: number) {
    this.att = 1 - Math.exp(-1 / (0.005 * rate));
    this.rel = 1 - Math.exp(-1 / (0.15 * rate));
  }

  run(l: Float32Array, r: Float32Array, n: number, amount: number) {
    if (amount <= 0) {
      this.gr = 0;
      return;
    }
    const thr = -6 - 24 * amount;
    const ratio = 1.5 + 4.5 * amount;
    const knee = 6;
    const makeup = dbToGain(-thr * (1 - 1 / ratio) * 0.4);
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const lvl = gainToDb(Math.max(Math.abs(a), Math.abs(b)));
      const over = lvl - thr;
      let want = 0;
      if (over > knee / 2) want = over * (1 / ratio - 1);
      else if (over > -knee / 2) want = ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
      this.gr += (want - this.gr) * (want < this.gr ? this.att : this.rel);
      const g = dbToGain(this.gr) * makeup;
      l[i] = a * g;
      r[i] = b * g;
    }
  }
}

class Comb {
  private buf: Float32Array;
  private i = 0;
  private store = 0;
  constructor(size: number) {
    this.buf = new Float32Array(Math.max(1, size));
  }
  run(x: number, feedback: number, damp: number): number {
    const out = this.buf[this.i] as number;
    this.store = out * (1 - damp) + this.store * damp;
    this.buf[this.i] = x + this.store * feedback;
    if (++this.i >= this.buf.length) this.i = 0;
    return out;
  }
}

class Allpass {
  private buf: Float32Array;
  private i = 0;
  constructor(size: number) {
    this.buf = new Float32Array(Math.max(1, size));
  }
  run(x: number): number {
    const b = this.buf[this.i] as number;
    this.buf[this.i] = x + b * 0.5;
    if (++this.i >= this.buf.length) this.i = 0;
    return b - x;
  }
}

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];
const SPREAD = 23;

/** Freeverb (Jezar's public-domain room): 8 combs and 4 all-passes per side, wet only. */
export class Reverb {
  private combs: [Comb[], Comb[]];
  private passes: [Allpass[], Allpass[]];
  /** Blocks left before the tail has died away (no input since). */
  tail = 0;
  private tailBlocks: number;

  constructor(rate: number) {
    const k = rate / 44_100;
    const side = (extra: number) => ({
      c: COMBS.map((s) => new Comb(Math.round((s + extra) * k))),
      a: ALLPASSES.map((s) => new Allpass(Math.round((s + extra) * k))),
    });
    const l = side(0);
    const r = side(SPREAD);
    this.combs = [l.c, r.c];
    this.passes = [l.a, r.a];
    this.tailBlocks = Math.ceil((rate * 4) / 128);
  }

  /** Adds the room's answer to `inL`/`inR` (the sends) into `outL`/`outR`. */
  run(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    n: number,
    fed: boolean,
  ) {
    if (fed) this.tail = this.tailBlocks;
    else if (this.tail <= 0) return;
    else this.tail--;
    const [cl, cr] = this.combs;
    const [al, ar] = this.passes;
    for (let i = 0; i < n; i++) {
      const x = ((inL[i] as number) + (inR[i] as number)) * 0.015;
      let l = 0;
      let r = 0;
      for (let j = 0; j < 8; j++) {
        l += (cl[j] as Comb).run(x, 0.84, 0.2);
        r += (cr[j] as Comb).run(x, 0.84, 0.2);
      }
      for (let j = 0; j < 4; j++) {
        l = (al[j] as Allpass).run(l);
        r = (ar[j] as Allpass).run(r);
      }
      outL[i] = (outL[i] as number) + l * 3;
      outR[i] = (outR[i] as number) + r * 3;
    }
  }
}

/** In-place radix-2 complex FFT of size `n` (a power of two). */
export class Fft {
  private cos: Float32Array;
  private sin: Float32Array;
  private rev: Uint16Array;

  constructor(readonly n: number) {
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint16Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  /** `inverse` leaves the result unscaled (divide by `n` yourself). */
  run(re: Float32Array, im: Float32Array, inverse = false) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i] as number;
      if (j > i) {
        const tr = re[i] as number;
        re[i] = re[j] as number;
        re[j] = tr;
        const ti = im[i] as number;
        im[i] = im[j] as number;
        im[j] = ti;
      }
    }
    const sign = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step] as number;
          const wi = sign * (this.sin[k * step] as number);
          const a = start + k;
          const b = a + half;
          const xr = re[b] as number;
          const xi = im[b] as number;
          const tr = xr * wr - xi * wi;
          const ti = xr * wi + xi * wr;
          re[b] = (re[a] as number) - tr;
          im[b] = (im[a] as number) - ti;
          re[a] = (re[a] as number) + tr;
          im[a] = (im[a] as number) + ti;
        }
      }
    }
  }
}

/** STFT frame and hop of the clean-up (75% overlap). */
const N = 512;
const H = 128;
/** Samples the clean-up delays sound by; the mixer reads that far ahead to stay in sync. */
export const CLEAN_DELAY = N - H;
/** Frames per stretch of the noise floor's memory, and stretches kept (≈ 1 s at 48 kHz). */
const SPAN = 48;
const SPANS = 8;

const sqrtHann = (() => {
  const w = new Float32Array(N);
  for (let i = 0; i < N; i++) w[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  return w;
})();
let sharedFft: Fft | null = null;

/**
 * Voice clean-up for one clip's sound: spectral noise removal (a slowly learned noise floor per
 * frequency, subtracted Wiener-style with a floor so voices stay natural) then a noise gate that
 * closes between words. Fed `CLEAN_DELAY` samples ahead, so what comes out lines up with the
 * timeline; the gate uses that look-ahead to open before a word starts.
 */
export class Cleaner {
  private fft = sharedFft ?? new Fft(N);
  /** Last `N` input samples per channel (oldest first). */
  private hist = [new Float32Array(N), new Float32Array(N)];
  /** Overlap-add sums per channel. */
  private acc = [new Float32Array(N), new Float32Array(N)];
  /** Processed sound waiting to go out, per channel. */
  private out = [new Float32Array(N * 2), new Float32Array(N * 2)];
  private outLen = 0;
  /** New input since the last frame. */
  private pending = 0;
  /** Smoothed power per frequency, and its lowest values over the last second or so. */
  private power = new Float32Array(N / 2 + 1);
  private lowNow = new Float32Array(N / 2 + 1).fill(Number.POSITIVE_INFINITY);
  private lows = Array.from({ length: SPANS }, () =>
    new Float32Array(N / 2 + 1).fill(Number.POSITIVE_INFINITY),
  );
  private frames = 0;
  private gains = new Float32Array(N / 2 + 1).fill(1);
  private re = new Float32Array(N);
  private im = new Float32Array(N);
  private re2 = new Float32Array(N);
  private im2 = new Float32Array(N);
  // Gate.
  private env = 0;
  private hold = 0;
  private g = 1;
  /** Look-ahead input levels (for the gate), aligned with `out`. */
  private ahead = new Float32Array(N * 2);
  private aheadLen = 0;

  constructor(private rate: number) {
    sharedFft = this.fft;
  }

  /**
   * Takes `n` new samples (`inL`/`inR`, `CLEAN_DELAY` ahead of the output) and writes `n`
   * cleaned samples into `outL`/`outR`.
   */
  run(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    n: number,
    denoise: number,
    gate: number,
  ) {
    for (let i = 0; i < n; i++) {
      this.push(inL[i] as number, inR[i] as number, denoise);
    }
    // Pop `n`.
    const take = Math.min(n, this.outLen);
    const [ol, or] = this.out as [Float32Array, Float32Array];
    for (let i = 0; i < n; i++) {
      outL[i] = i < take ? (ol[i] as number) : 0;
      outR[i] = i < take ? (or[i] as number) : 0;
    }
    ol.copyWithin(0, take, this.outLen);
    or.copyWithin(0, take, this.outLen);
    if (gate > 0) this.gate(outL, outR, take, gate);
    this.ahead.copyWithin(0, take, this.aheadLen);
    this.aheadLen -= take;
    this.outLen -= take;
  }

  private push(l: number, r: number, denoise: number) {
    const [hl, hr] = this.hist as [Float32Array, Float32Array];
    const at = N - H + this.pending;
    hl[at] = l;
    hr[at] = r;
    if (++this.pending < H) return;
    this.pending = 0;
    this.frame(denoise);
    hl.copyWithin(0, H);
    hr.copyWithin(0, H);
  }

  private frame(denoise: number) {
    const [hl, hr] = this.hist as [Float32Array, Float32Array];
    const [al, ar] = this.acc as [Float32Array, Float32Array];
    if (denoise > 0) {
      this.spectral(hl, hr, al, ar, denoise);
    } else {
      // No noise removal: the same delay, so turning it on and off doesn't jump. The windows'
      // squares sum to 2 at this overlap.
      for (let i = 0; i < N; i++) {
        const w = (sqrtHann[i] as number) ** 2 * 0.5;
        al[i] = (al[i] as number) + (hl[i] as number) * w;
        ar[i] = (ar[i] as number) + (hr[i] as number) * w;
      }
    }
    // The first `H` of the sums are done.
    const [ol, or] = this.out as [Float32Array, Float32Array];
    if (this.outLen + H > ol.length) this.outLen = ol.length - H;
    ol.set(al.subarray(0, H), this.outLen);
    or.set(ar.subarray(0, H), this.outLen);
    // Each output block's look-ahead level is the loudest input of the newest hop.
    let peak = 0;
    for (let i = N - H; i < N; i++) {
      peak = Math.max(peak, Math.abs(hl[i] as number), Math.abs(hr[i] as number));
    }
    this.ahead.fill(peak, this.aheadLen, this.aheadLen + H);
    this.aheadLen += H;
    this.outLen += H;
    al.copyWithin(0, H);
    ar.copyWithin(0, H);
    al.fill(0, N - H);
    ar.fill(0, N - H);
  }

  private spectral(
    hl: Float32Array,
    hr: Float32Array,
    al: Float32Array,
    ar: Float32Array,
    amount: number,
  ) {
    const { re, im, re2, im2 } = this;
    // Both channels in one complex FFT: left real, right imaginary.
    for (let i = 0; i < N; i++) {
      const w = sqrtHann[i] as number;
      re[i] = (hl[i] as number) * w;
      im[i] = (hr[i] as number) * w;
    }
    this.fft.run(re, im);
    const bins = N / 2 + 1;
    const over = 1 + 3 * amount;
    const floor = dbToGain(-24 * amount);
    for (let k = 0; k < bins; k++) {
      const j = (N - k) % N;
      // Split the two channels' spectra, power of their sum.
      const lr = ((re[k] as number) + (re[j] as number)) / 2;
      const li = ((im[k] as number) - (im[j] as number)) / 2;
      const rr = ((im[k] as number) + (im[j] as number)) / 2;
      const ri = ((re[j] as number) - (re[k] as number)) / 2;
      const p = (lr * lr + li * li + rr * rr + ri * ri) / 2 + 1e-12;
      // Minimum statistics: the noise floor is the lowest the smoothed power went lately (words
      // come and go, steady hiss and hum stay).
      const ps = this.frames ? (this.power[k] as number) * 0.8 + p * 0.2 : p;
      this.power[k] = ps;
      if (this.frames >= N / H) this.lowNow[k] = Math.min(this.lowNow[k] as number, ps);
      let nz = this.lowNow[k] as number;
      for (const low of this.lows) nz = Math.min(nz, low[k] as number);
      nz = Number.isFinite(nz) ? nz * 1.6 : 0;
      const g = Math.max(floor, 1 - (over * nz) / p);
      const gs = this.gains[k] as number;
      this.gains[k] = g > gs ? g : gs * 0.6 + g * 0.4;
    }
    this.frames++;
    if (this.frames % SPAN === 0) {
      const oldest = this.lows.shift() as Float32Array<ArrayBuffer>;
      oldest.set(this.lowNow);
      this.lows.push(oldest);
      this.lowNow.fill(Number.POSITIVE_INFINITY);
    }
    // A little smoothing across frequencies keeps it from warbling.
    for (let k = 0; k < bins; k++) {
      const a = this.gains[Math.max(0, k - 1)] as number;
      const b = this.gains[k] as number;
      const c = this.gains[Math.min(bins - 1, k + 1)] as number;
      re2[k] = (a + 2 * b + c) / 4;
    }
    for (let k = 0; k < N; k++) {
      const g = re2[k <= N / 2 ? k : N - k] as number;
      im2[k] = g;
    }
    for (let k = 0; k < N; k++) {
      const g = im2[k] as number;
      re[k] = (re[k] as number) * g;
      im[k] = (im[k] as number) * g;
    }
    this.fft.run(re, im, true);
    for (let i = 0; i < N; i++) {
      const w = ((sqrtHann[i] as number) * 0.5) / N;
      al[i] = (al[i] as number) + (re[i] as number) * w;
      ar[i] = (ar[i] as number) + (im[i] as number) * w;
    }
  }

  private gate(l: Float32Array, r: Float32Array, n: number, amount: number) {
    const thr = dbToGain(-60 + 25 * amount);
    const floor = dbToGain(-60 * amount);
    const rel = Math.exp(-1 / (0.05 * this.rate));
    const open = 1 - Math.exp(-1 / (0.002 * this.rate));
    const close = 1 - Math.exp(-1 / (0.12 * this.rate));
    const holdFor = 0.08 * this.rate;
    for (let i = 0; i < n; i++) {
      const lvl = Math.max(
        this.ahead[i] as number,
        Math.abs(l[i] as number),
        Math.abs(r[i] as number),
      );
      this.env = Math.max(lvl, this.env * rel);
      if (this.env > thr) this.hold = holdFor;
      else if (this.hold > 0) this.hold--;
      const want = this.hold > 0 ? 1 : floor;
      this.g += (want - this.g) * (want > this.g ? open : close);
      l[i] = (l[i] as number) * this.g;
      r[i] = (r[i] as number) * this.g;
    }
  }
}
