import type { ClipTransform } from "@/generated/ClipTransform";
import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditTrack } from "@/generated/EditTrack";
import type { ExportFit } from "@/generated/ExportFit";
import type { Keyframe } from "@/generated/Keyframe";
import { clipEnd } from "./ops";

/*
 * Smart reframe for exports (plan `studio-video`, Phase 5): the edit at another size and shape.
 * Text, stickers and anything moved keep their place and size relative to the frame. Pictures
 * at their fitted size fit the new frame the same way; with "fill", those that filled the edit's
 * frame fill the new one too, and recordings with a `focus.bin` (where the game's hero was in
 * each frame) slide so the hero stays in view — the game knows where its hero is, so no guessing
 * from pixels.
 */

/** Where the hero was in a recording: seconds from its start, and x/y from 0 to 1. */
export interface FocusPath {
  t: Float32Array;
  x: Float32Array;
  y: Float32Array;
}

/** Reads a `<clip>.focus.bin` (12 bytes a point: seconds, x, y as little-endian `f32`). */
export function parseFocus(buf: ArrayBuffer): FocusPath {
  const n = Math.floor(buf.byteLength / 12);
  const v = new DataView(buf);
  const t = new Float32Array(n);
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    t[i] = v.getFloat32(i * 12, true);
    x[i] = v.getFloat32(i * 12 + 4, true);
    y[i] = v.getFloat32(i * 12 + 8, true);
  }
  return { t, x, y };
}

/** The `focus.bin` beside a recording. */
export function focusPath(media: string): string {
  return media.replace(/\.[^./]+$/, ".focus.bin");
}

/** The hero's average place over `[s - half, s + half]` seconds (steadier than any one frame). */
export function focusAt(f: FocusPath, s: number, half = 0.6): [number, number] | null {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let i = 0; i < f.t.length; i++) {
    const t = f.t[i] as number;
    if (t < s - half) continue;
    if (t > s + half) break;
    sx += f.x[i] as number;
    sy += f.y[i] as number;
    n++;
  }
  return n ? [sx / n, sy / n] : null;
}

export interface Size {
  w: number;
  h: number;
}

/** Seconds between focus keys. */
const FOCUS_STEP = 250_000;

const scaleKeys = (keys: Keyframe[] | undefined, k: number) =>
  keys?.map((key) => ({ ...key, value: key.value * k }));

/** Whether a picture sits at its fitted size, centred and upright (the edit's base framing). */
function fitted(c: EditClip): boolean {
  const tr = c.transform;
  const k = c.keyframes;
  return (
    Math.abs(tr.scale - 1) < 0.01 &&
    Math.abs(tr.x) < 1 &&
    Math.abs(tr.y) < 1 &&
    Math.abs(tr.rotate % 360) < 0.01 &&
    !k["transform.scale"]?.length &&
    !k["transform.rotate"]?.length &&
    !k["transform.x"]?.length &&
    !k["transform.y"]?.length
  );
}

/** Whether a fitted picture covered the whole edit frame (no bars). */
function covered(src: Size, c: EditClip, w: number, h: number): boolean {
  const tr = c.transform;
  const cw = src.w * (1 - tr.crop.left - tr.crop.right);
  const ch = src.h * (1 - tr.crop.top - tr.crop.bottom);
  return Math.abs(cw / ch - w / h) < 0.02 * (w / h);
}

/**
 * The edit at `width`×`height`. `sizes` = each picture's and video's own size, `focus` = each
 * recording's hero path (by file).
 */
export function reframe(
  doc: EditDoc,
  out: { width: number; height: number; fit: ExportFit },
  sizes: ReadonlyMap<string, Size>,
  focus: ReadonlyMap<string, FocusPath>,
): EditDoc {
  const { width: W0, height: H0 } = doc.settings;
  const W = out.width;
  const H = out.height;
  if (W === W0 && H === H0) return doc;
  const kx = W / W0;
  const ky = H / H0;
  const k = Math.min(kx, ky);
  const mapTracks = (list: readonly EditTrack[]): EditTrack[] =>
    list.map((track) => {
      if (track.kind === "audio") return track;
      const clips = track.clips.map((c): EditClip => {
        const tr = c.transform;
        const keys = { ...c.keyframes };
        const moved = (t: ClipTransform): EditClip => ({ ...c, transform: t, keyframes: keys });
        const src = c.source.kind === "media" ? sizes.get(c.source.path) : undefined;
        // Text and color: positions follow the frame, pixel sizes keep their share of it.
        if (!src || c.source.kind !== "media") {
          const kxKeys = scaleKeys(keys["transform.x"], kx);
          const kyKeys = scaleKeys(keys["transform.y"], ky);
          const ksKeys = scaleKeys(keys["transform.scale"], k);
          if (kxKeys) keys["transform.x"] = kxKeys;
          if (kyKeys) keys["transform.y"] = kyKeys;
          if (c.source.kind === "text" && ksKeys) keys["transform.scale"] = ksKeys;
          const out = moved({
            ...tr,
            x: tr.x * kx,
            y: tr.y * ky,
            scale: c.source.kind === "text" ? tr.scale * k : tr.scale,
          });
          // A compound's inside is reframed the same way (it draws at the new frame's size).
          if (c.source.kind === "compound") {
            out.source = { ...c.source, tracks: mapTracks(c.source.tracks) };
          }
          return out;
        }
        const cw = src.w * (1 - tr.crop.left - tr.crop.right);
        const ch = src.h * (1 - tr.crop.top - tr.crop.bottom);
        const fitOld = Math.min(W0 / cw, H0 / ch);
        const fitNew = Math.min(W / cw, H / ch);
        const base = fitted(c);
        if (base && out.fit === "fill" && covered(src, c, W0, H0)) {
          // Grow to cover the new frame.
          const cover = Math.max(W / cw, H / ch) / fitNew;
          const scale = tr.scale * cover;
          const dw = cw * fitNew * scale;
          const dh = ch * fitNew * scale;
          const rangeX = Math.max(0, (dw - W) / 2);
          const rangeY = Math.max(0, (dh - H) / 2);
          const clamp = (v: number, r: number) => Math.max(-r, Math.min(r, v));
          const path = c.source.kind === "media" ? focus.get(c.source.path) : undefined;
          const centre = (f: [number, number] | null) => {
            if (!f) return [0, 0] as const;
            // The hero's offset from the picture's middle, in output pixels (crop and flips in).
            let fx = (f[0] - tr.crop.left) / (1 - tr.crop.left - tr.crop.right) - 0.5;
            let fy = (f[1] - tr.crop.top) / (1 - tr.crop.top - tr.crop.bottom) - 0.5;
            if (tr.flipX) fx = -fx;
            if (tr.flipY) fy = -fy;
            return [clamp(-fx * dw, rangeX), clamp(-fy * dh, rangeY)] as const;
          };
          delete keys["transform.x"];
          delete keys["transform.y"];
          const len = clipEnd(c) - c.start;
          const sourceSecs = (local: number) => (c.in + local * c.speed) / 1e6;
          if (path?.t.length) {
            const xs: Keyframe[] = [];
            const ys: Keyframe[] = [];
            for (let local = 0; ; local = Math.min(len, local + FOCUS_STEP)) {
              const [x, y] = centre(focusAt(path, sourceSecs(local)));
              xs.push({ t: local, value: Math.round(x), ease: "inOut" });
              ys.push({ t: local, value: Math.round(y), ease: "inOut" });
              if (local >= len) break;
            }
            keys["transform.x"] = xs;
            keys["transform.y"] = ys;
            return moved({ ...tr, scale, x: xs[0]?.value ?? 0, y: ys[0]?.value ?? 0 });
          }
          return moved({ ...tr, scale, x: 0, y: 0 });
        }
        // The edit's base framing (bars and all): fit the new frame the same way.
        if (base) return moved(tr);
        // Stickers and anything placed by hand: the same share of the frame.
        const share = (k * fitOld) / fitNew;
        const ks = scaleKeys(keys["transform.scale"], share);
        if (ks) keys["transform.scale"] = ks;
        const xk = scaleKeys(keys["transform.x"], kx);
        const yk = scaleKeys(keys["transform.y"], ky);
        if (xk) keys["transform.x"] = xk;
        if (yk) keys["transform.y"] = yk;
        return moved({ ...tr, x: tr.x * kx, y: tr.y * ky, scale: tr.scale * share });
      });
      return { ...track, clips };
    });
  const tracks = mapTracks(doc.tracks);
  return { ...doc, settings: { ...doc.settings, width: W, height: H }, tracks };
}
