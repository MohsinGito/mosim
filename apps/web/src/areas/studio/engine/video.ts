import type { IndexTrackView } from "@/generated/IndexTrackView";
import type { FrameCache } from "./frames";

/*
 * One video file in the engine: its sample index (from the core), byte ranges read with HTTP
 * `Range`, and a hardware `VideoDecoder` (WebCodecs). Seeking starts at the key frame before the
 * wanted frame and drops what comes before it; playing keeps decoding ahead of the playhead.
 * Frames go to the shared frame cache.
 */

/** Reads `[from, to)` of a file. */
export type RangeReader = (url: string, from: number, to: number) => Promise<Uint8Array>;

export const readRange: RangeReader = async (url, from, to) => {
  const r = await fetch(url, { headers: { Range: `bytes=${from}-${to - 1}` } });
  if (!r.ok) throw new Error(`couldn't read the video (${r.status})`);
  const buf = new Uint8Array(await r.arrayBuffer());
  // A server that ignores Range answers the whole file.
  return r.status === 206 ? buf : buf.subarray(from, to);
};

/** Samples read in one request: a key-frame group, or this many samples of a longer one. */
const BLOCK = 240;
/** Byte blocks kept per file. */
const BLOCKS_KEPT = 8;
/** Encoded chunks waiting in the decoder before feeding pauses. */
const QUEUE = 12;

interface Block {
  start: number;
  buf: Uint8Array;
}

function decoderConfig(t: IndexTrackView): VideoDecoderConfig {
  return {
    codec: t.codec,
    description: new Uint8Array(t.description),
    codedWidth: t.width,
    codedHeight: t.height,
    hardwareAcceleration: "prefer-hardware",
    optimizeForLatency: true,
  };
}

/** Whether this machine can decode a file's video (asked once per file). */
export function canDecode(t: IndexTrackView): Promise<boolean> {
  return VideoDecoder.isConfigSupported(decoderConfig(t))
    .then((r) => r.supported === true)
    .catch(() => false);
}

export class VideoSource {
  /** Sample indexes in presentation order, and their times. */
  private order: number[];
  private times: number[];
  private dec: VideoDecoder | null = null;
  /** Next sample (decode order) to feed; -1 = start over at a key frame. */
  private next = -1;
  private feedTo = -1;
  private flushAfter = false;
  private flushing = false;
  private pumping = false;
  private keepFrom = 0;
  private inflight = new Set<number>();
  private blocks = new Map<number, Promise<Block>>();
  private keySet: Set<number>;
  /** Typical frame length (µs). */
  readonly step: number;
  lastUsed = 0;
  error: string | null = null;

  constructor(
    readonly path: string,
    private url: string,
    private track: IndexTrackView,
    private cache: FrameCache<VideoFrame>,
    private onFrame: () => void,
    private read: RangeReader = readRange,
  ) {
    const n = track.pts.length;
    this.order = Array.from({ length: n }, (_, i) => i).sort(
      (a, b) => (track.pts[a] as number) - (track.pts[b] as number),
    );
    this.times = this.order.map((i) => track.pts[i] as number);
    const durs = [...track.dur].sort((a, b) => a - b);
    this.step = durs[durs.length >> 1] || 16_667;
    this.keySet = new Set(track.keys);
  }

  get width() {
    return this.track.width;
  }

  get height() {
    return this.track.height;
  }

  /** Whether it holds a decoder (the pool caps them). */
  get open() {
    return this.dec !== null;
  }

  get queue() {
    return (this.dec?.decodeQueueSize ?? 0) + this.inflight.size;
  }

  /** The presentation index shown at `t`. */
  private present(t: number): number {
    const a = this.times;
    let lo = 0;
    let hi = a.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((a[mid] as number) <= t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  /** The time of the frame shown at `t`. */
  frameTime(t: number): number {
    return this.times[this.present(t)] ?? 0;
  }

  /** The last key frame at or before sample `d` (decode order). */
  private keyBefore(d: number): number {
    const k = this.track.keys;
    let lo = 0;
    let hi = k.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((k[mid] as number) <= d) {
        found = k[mid] as number;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  private nextKey(d: number): number {
    for (const k of this.track.keys) if (k > d) return k;
    return this.track.pts.length;
  }

  /**
   * Asks for the frame at source time `t` and, when `ahead` > 0, the frames up to `t + ahead`.
   * Answers whether the frame at `t` is in the cache now.
   */
  want(t: number, ahead: number, playing: boolean): boolean {
    this.lastUsed = performance.now();
    if (this.error || !this.times.length) return false;
    const p = this.present(t);
    const pts = this.times[p] as number;
    const end = this.present(t + ahead);
    const ready = this.cache.has(this.path, pts);
    if (ready && (ahead <= 0 || this.cache.has(this.path, this.times[end] as number))) return true;
    const target = this.order[p] as number;
    let feedTo = target;
    for (let i = p; i <= end; i++) feedTo = Math.max(feedTo, this.order[i] as number);
    // B-frames come out after later samples: a few more let the decoder release them.
    if (playing) feedTo = Math.min(this.order.length - 1, feedTo + 4);
    const from = this.keyBefore(target);
    // The decoder is pushing out its last frames and the wanted one is among them: wait for it
    // (starting over would throw that work away, and asking again soon would never let it end).
    if (this.flushing && this.inflight.has(pts)) return ready;
    if (!this.dec || this.next < 0 || this.flushing) this.restart(from);
    else if (this.next > target) {
      if (!ready && !this.inflight.has(pts)) this.restart(from);
    } else if (from > this.next + 8) this.restart(from);
    this.feedTo = Math.max(this.feedTo, feedTo);
    if (this.feedTo > feedTo + 600) this.feedTo = feedTo;
    this.keepFrom = playing ? pts : pts - 500_000;
    this.flushAfter = !playing;
    void this.pump();
    return ready;
  }

  private config(): VideoDecoderConfig {
    return decoderConfig(this.track);
  }

  private restart(from: number) {
    if (!this.dec) {
      this.dec = new VideoDecoder({
        output: (f) => this.output(f),
        error: (e) => {
          this.error = `The video couldn't be decoded: ${e.message}`;
          this.close();
        },
      });
      this.dec.ondequeue = () => void this.pump();
    }
    if (this.dec.state !== "unconfigured") this.dec.reset();
    this.dec.configure(this.config());
    this.inflight.clear();
    this.flushing = false;
    this.next = from;
    this.feedTo = from;
  }

  private output(frame: VideoFrame) {
    const pts = frame.timestamp;
    this.inflight.delete(pts);
    if (pts < this.keepFrom) {
      frame.close();
      return;
    }
    this.cache.put(this.path, pts, frame, frame.codedWidth * frame.codedHeight * 1.5);
    this.onFrame();
  }

  /** The bytes of sample `i`. */
  private async sample(i: number): Promise<Uint8Array> {
    const key = this.keyBefore(i);
    const first = key + Math.floor((i - key) / BLOCK) * BLOCK;
    let block = this.blocks.get(first);
    if (!block) {
      const last = Math.min(this.nextKey(i), first + BLOCK) - 1;
      const t = this.track;
      let a = Number.POSITIVE_INFINITY;
      let b = 0;
      for (let j = first; j <= last; j++) {
        a = Math.min(a, t.offset[j] as number);
        b = Math.max(b, (t.offset[j] as number) + (t.size[j] as number));
      }
      block = this.read(this.url, a, b).then((buf) => ({ start: a, buf }));
      block.catch(() => this.blocks.delete(first));
      this.blocks.set(first, block);
      if (this.blocks.size > BLOCKS_KEPT) {
        const oldest = this.blocks.keys().next().value as number;
        this.blocks.delete(oldest);
      }
    }
    const { start, buf } = await block;
    const off = (this.track.offset[i] as number) - start;
    return buf.subarray(off, off + (this.track.size[i] as number));
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.dec && this.next >= 0 && this.next <= this.feedTo) {
        if (this.dec.decodeQueueSize >= QUEUE) return;
        const i = this.next;
        const dec = this.dec;
        const data = await this.sample(i);
        // A restart while reading: its own feed takes over.
        if (this.dec !== dec || this.next !== i || dec.state !== "configured") continue;
        const pts = this.track.pts[i] as number;
        const isKey = this.keySet.has(i);
        dec.decode(
          new EncodedVideoChunk({
            type: isKey ? "key" : "delta",
            timestamp: pts,
            duration: this.track.dur[i] as number,
            data,
          }),
        );
        this.inflight.add(pts);
        this.next = i + 1;
      }
      // Paused, or the whole file is fed (it holds its last frames until told it's the end):
      // push the last frames out. The decoder then wants a key frame, so the next request
      // starts over.
      const dec = this.dec;
      if (
        dec &&
        (this.flushAfter || this.next >= this.track.pts.length) &&
        this.next > this.feedTo &&
        !this.flushing &&
        this.inflight.size
      ) {
        this.flushing = true;
        await dec.flush().catch(() => {});
        if (this.dec === dec) {
          this.flushing = false;
          this.next = -1;
          this.inflight.clear();
        }
      }
    } catch (e) {
      this.error = `The video couldn't be read: ${(e as Error).message}`;
    } finally {
      this.pumping = false;
    }
  }

  /** Frees the decoder (frames stay in the cache). */
  close() {
    if (this.dec && this.dec.state !== "closed") this.dec.close();
    this.dec = null;
    this.next = -1;
    this.inflight.clear();
    this.flushing = false;
  }

  destroy() {
    this.close();
    this.blocks.clear();
  }
}

/** Caps how many decoders are open; the least recently used one closes first, idle ones too. */
export class DecoderPool {
  constructor(
    public cap = 4,
    public idleMs = 5000,
  ) {}

  /** Keeps at most `cap` sources holding decoders, `using` included. */
  admit(sources: Iterable<VideoSource>, using: VideoSource) {
    const open = [...sources].filter((s) => s.open && s !== using);
    open.sort((a, b) => a.lastUsed - b.lastUsed);
    while (open.length >= this.cap) open.shift()?.close();
  }

  sweep(sources: Iterable<VideoSource>, now = performance.now()) {
    for (const s of sources) if (s.open && now - s.lastUsed > this.idleMs) s.close();
  }
}
