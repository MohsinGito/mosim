/// <reference lib="webworker" />
import type { IndexTrackView } from "@/generated/IndexTrackView";
import { type DeriveKind, deriveSize, groups } from "./cache-data";
import { avcCodec, bytesOf, chunkFrame } from "./encode";
import { readRange } from "./video";

/*
 * Makes a copy of a video with the machine's video chip and streams it into the media cache:
 * - `proxy`: 540 pixels tall, a key frame every 0.5 s, for smooth scrubbing of big clips;
 * - `reverse`: the frames back to front (up to 1080p), for clips that play backwards.
 * Reversing decodes one key-frame group at a time from the end, in slices, so only a few frames
 * are ever held. Timestamps of the reversed copy are `end − pts − duration`.
 */

export interface DeriveRequest {
  url: string;
  track: IndexTrackView;
  /** File length (µs). */
  duration: number;
  kind: DeriveKind;
  /** `POST` here with `step=` appended (`start`, `chunks`, `done`, `cancel`). */
  post: string;
}

export type DeriveReply = { type: "progress"; done: number } | { type: "end"; error?: string };

/** Frames held at once while reversing. */
const SLICE = 12;
/** Bytes per chunk batch sent to the core. */
const BATCH = 4 * 1024 * 1024;

async function run(r: DeriveRequest, report: (m: DeriveReply) => void) {
  const t = r.track;
  const [w, h] = deriveSize(t.width, t.height, r.kind);
  const n = t.pts.length;
  const frameDur = n > 1 ? r.duration / n : 33_333;
  const fps = Math.min(120, Math.max(1, Math.round(1e6 / frameDur)));
  const end = Math.max(...t.pts.map((p, i) => p + (t.dur[i] as number)));
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("no 2D canvas");

  // Encoder → batches → core.
  let batch: Uint8Array[] = [];
  let batchBytes = 0;
  let started: Promise<void> | null = null;
  let sending: Promise<void> = Promise.resolve();
  let failed: Error | null = null;
  const post = async (step: string, body?: BodyInit) => {
    const res = await fetch(`${r.post}${r.post.includes("?") ? "&" : "?"}step=${step}`, {
      method: "POST",
      body: body ?? null,
    });
    if (!res.ok) throw new Error((await res.text()) || `the copy wasn't saved (${res.status})`);
  };
  const send = () => {
    if (!batchBytes) return;
    const parts = batch;
    batch = [];
    batchBytes = 0;
    const blob = new Blob(parts as BlobPart[]);
    sending = sending
      .then(() => post("chunks", blob))
      .catch((e: Error) => {
        failed ??= e;
      });
  };
  const keyEvery = r.kind === "proxy" ? 500_000 : 1_000_000;
  let lastKey = Number.NEGATIVE_INFINITY;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      if (!started && meta?.decoderConfig) {
        const description = bytesOf(meta.decoderConfig.description);
        const tracks = [
          { kind: "video", codec: meta.decoderConfig.codec, width: w, height: h, description },
        ];
        started = post("start", JSON.stringify(tracks));
        sending = started;
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const f = chunkFrame(0, chunk.type === "key", chunk.timestamp, chunk.duration ?? 0, data);
      batch.push(f);
      batchBytes += f.length;
      if (batchBytes >= BATCH) send();
    },
    error: (e) => {
      failed ??= e instanceof Error ? e : new Error(String(e));
    },
  });
  const config: VideoEncoderConfig = {
    codec: avcCodec(w, h, fps),
    width: w,
    height: h,
    bitrate: r.kind === "proxy" ? 1_500_000 : Math.round(w * h * fps * 0.12),
    framerate: fps,
    avc: { format: "avc" },
    latencyMode: "quality",
    hardwareAcceleration: "prefer-hardware",
  };
  const supported = await VideoEncoder.isConfigSupported(config).catch(() => null);
  enc.configure(
    supported?.supported ? config : { ...config, hardwareAcceleration: "no-preference" },
  );

  const encode = async (src: VideoFrame, ts: number, dur: number) => {
    g.drawImage(src, 0, 0, w, h);
    const out = new VideoFrame(canvas, { timestamp: ts, duration: dur });
    const key = ts - lastKey >= keyEvery;
    if (key) lastKey = ts;
    while (enc.encodeQueueSize > 6) await new Promise((res) => setTimeout(res, 2));
    enc.encode(out, { keyFrame: key });
    out.close();
  };

  // Decoder: frames in presentation order come to `onFrame`.
  let onFrame: (f: VideoFrame) => void = (f) => f.close();
  const makeDecoder = () => {
    const dec = new VideoDecoder({
      output: (f) => onFrame(f),
      error: (e) => {
        failed ??= e instanceof Error ? e : new Error(String(e));
      },
    });
    dec.configure({
      codec: t.codec,
      description: new Uint8Array(t.description),
      codedWidth: t.width,
      codedHeight: t.height,
      hardwareAcceleration: "prefer-hardware",
    });
    return dec;
  };
  const feed = async (dec: VideoDecoder, list: number[]) => {
    const first = list[0] as number;
    let from = Number.POSITIVE_INFINITY;
    let to = 0;
    for (const i of list) {
      from = Math.min(from, t.offset[i] as number);
      to = Math.max(to, (t.offset[i] as number) + (t.size[i] as number));
    }
    // One read for the group (other tracks' bytes between its samples come along).
    const bytes = to - from < 64 * 1024 * 1024 ? await readRange(r.url, from, to) : null;
    for (const i of list) {
      const off = t.offset[i] as number;
      const size = t.size[i] as number;
      const data = bytes
        ? bytes.subarray(off - from, off - from + size)
        : await readRange(r.url, off, off + size);
      while (dec.decodeQueueSize > 8) await new Promise((res) => setTimeout(res, 2));
      if (failed) return;
      dec.decode(
        new EncodedVideoChunk({
          type: i === first ? "key" : "delta",
          timestamp: t.pts[i] as number,
          duration: t.dur[i] as number,
          data,
        }),
      );
    }
  };

  const gs = groups(t);
  let done = 0;
  if (r.kind === "proxy") {
    const dec = makeDecoder();
    // One frame at a time, in order (the canvas is shared).
    let chain: Promise<void> = Promise.resolve();
    onFrame = (f) => {
      chain = chain
        .then(() => encode(f, f.timestamp, f.duration ?? frameDur))
        .finally(() => f.close());
    };
    for (const list of gs) {
      await feed(dec, list);
      if (failed) break;
      done += list.length;
      report({ type: "progress", done: done / n });
    }
    await dec.flush().catch(() => {});
    await chain;
    dec.close();
  } else {
    // Back to front: each group from its end, `SLICE` frames at a time.
    for (let gi = gs.length - 1; gi >= 0 && !failed; gi--) {
      const list = gs[gi] as number[];
      const times = list.map((i) => t.pts[i] as number).sort((a, b) => a - b);
      for (let hi = times.length; hi > 0 && !failed; hi -= SLICE) {
        const lo = Math.max(0, hi - SLICE);
        const keep = new Set(times.slice(lo, hi));
        const held: VideoFrame[] = [];
        const dec = makeDecoder();
        onFrame = (f) => {
          if (keep.has(f.timestamp)) held.push(f);
          else f.close();
        };
        await feed(dec, list);
        await dec.flush().catch(() => {});
        dec.close();
        held.sort((a, b) => b.timestamp - a.timestamp);
        for (const f of held) {
          const dur = f.duration ?? frameDur;
          await encode(f, end - f.timestamp - dur, dur);
          f.close();
        }
        done += hi - lo;
        report({ type: "progress", done: done / n });
      }
    }
  }
  if (!failed) await enc.flush().catch((e: Error) => (failed ??= e));
  enc.close();
  send();
  await sending;
  if (failed || !started) {
    await post("cancel").catch(() => {});
    throw failed ?? new Error("nothing was encoded");
  }
  await post("done");
}

self.onmessage = (e: MessageEvent<DeriveRequest>) => {
  const reply = (m: DeriveReply) => self.postMessage(m);
  void run(e.data, reply).then(
    () => reply({ type: "end" }),
    (err: Error) => reply({ type: "end", error: err.message }),
  );
};
