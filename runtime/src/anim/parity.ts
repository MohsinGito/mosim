/**
 * Parity jobs (doc 19, engine split): runs a TypeScript builder job on the inputs the Rust builder gets,
 * so `crates/engine` tests can compare both (`anim_tool::parity`). Each job leaves with its
 * TypeScript code once the Rust version has replaced it; what is left is the PNG reader and the
 * opaque bounds the player and the editor still use.
 */
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { opaqueBox } from "../core/rig/geom";
import { decodePng } from "../core/rig/png";
import type { Bitmap } from "../core/rig/raster";

const zlib = {
  inflate: (d: Uint8Array) => new Uint8Array(inflateSync(d)),
  deflate: () => {
    throw new Error("parity jobs only read");
  },
};

export type ParityJob =
  | { job: "png"; path: string }
  | { job: "opaqueBox"; path: string; threshold?: number };

/** FNV-1a over the pixels (the Rust side hashes the same way). */
function pixelHash(img: Bitmap): number {
  let h = 0x811c9dc5;
  for (const b of img.data) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h;
}

const read = (path: string) => decodePng(new Uint8Array(readFileSync(path)), zlib);

function run(j: ParityJob): unknown {
  switch (j.job) {
    case "png": {
      const img = read(j.path);
      return { width: img.width, height: img.height, hash: pixelHash(img) };
    }
    case "opaqueBox":
      return opaqueBox(read(j.path), j.threshold);
  }
}

/** Runs each job; a job that throws answers `{ error }`. */
export function parity(jobs: ParityJob[]): unknown[] {
  return jobs.map((j) => {
    try {
      return run(j);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
}
