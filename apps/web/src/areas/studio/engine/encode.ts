/*
 * Small pure pieces of exporting (plan `studio-video`, Phase 5): the H.264 codec string for a
 * size, and the binary frames encoded chunks travel to the core in.
 */

/** H.264 levels: (level, largest frame in 16×16 blocks, blocks a second). */
const LEVELS: readonly [number, number, number][] = [
  [30, 1620, 40_500],
  [31, 3600, 108_000],
  [32, 5120, 216_000],
  [40, 8192, 245_760],
  [42, 8704, 522_240],
  [50, 22_080, 589_824],
  [51, 36_864, 983_040],
  [52, 36_864, 2_073_600],
];

/** The lowest H.264 High level that fits a size and frame rate, as a `WebCodecs` codec string. */
export function avcCodec(width: number, height: number, fps: number): string {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const rate = blocks * Math.ceil(fps);
  const level =
    LEVELS.find(([, fs, mbps]) => blocks <= fs && rate <= mbps)?.[0] ??
    (LEVELS[LEVELS.length - 1] as [number, number, number])[0];
  return `avc1.6400${level.toString(16).padStart(2, "0")}`;
}

/** Bytes of a header in the chunk frame (`crates/media/src/chunk.rs`). */
export const CHUNK_HEADER = 16;

/**
 * One encoded chunk as the core reads it in an export batch: a little-endian `u32` length, then
 * the chunk frame (`M`, track, key flag, 0, timestamp `i64` µs, duration `u32` µs, bytes).
 */
export function chunkFrame(
  track: number,
  key: boolean,
  ts: number,
  dur: number,
  data: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(4 + CHUNK_HEADER + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, CHUNK_HEADER + data.length, true);
  out[4] = 77; // 'M'
  out[5] = track;
  out[6] = key ? 1 : 0;
  v.setBigInt64(8, BigInt(Math.round(ts)), true);
  v.setUint32(16, Math.max(0, Math.min(0xffff_ffff, Math.round(dur))), true);
  out.set(data, 4 + CHUNK_HEADER);
  return out;
}

/** Stereo planes → interleaved samples. */
export function interleave(left: Float32Array, right: Float32Array): Float32Array {
  const out = new Float32Array(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    out[i * 2] = left[i] as number;
    out[i * 2 + 1] = right[i] as number;
  }
  return out;
}

/** dB → linear gain. */
export const dbToGain = (db: number) => 10 ** (db / 20);

/**
 * The gain (dB) that brings a mix measured at `measured` LUFS to `target`, capped so quiet
 * mixes aren't pushed up past +20 dB (the limiter keeps the peaks under the ceiling).
 */
export function evenGain(measured: number | null, target: number | null): number {
  if (measured === null || target === null) return 0;
  return Math.max(-30, Math.min(20, target - measured));
}

/** An encoder's `decoderConfig.description` as plain bytes (for the core). */
export function bytesOf(d: AllowSharedBufferSource | undefined): number[] {
  if (!d) return [];
  const u = ArrayBuffer.isView(d)
    ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
    : new Uint8Array(d);
  return [...u];
}
