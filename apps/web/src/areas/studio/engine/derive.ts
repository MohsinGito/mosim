import { rpc } from "@/data/core";
import type { MediaIndexView } from "@/generated/MediaIndexView";
import { coreUrls, fileUrl } from "@/lib/core";
import type { DeriveKind } from "./cache-data";
import type { DeriveReply, DeriveRequest } from "./derive.worker";
import DeriveWorker from "./derive.worker.ts?worker";

/*
 * Proxy and reversed copies of a video (made once per file by `derive.worker.ts`, kept in the
 * media cache). Asking twice for one copy shares the work.
 */

const made = new Map<string, Promise<MediaIndexView | null>>();

/** Whether a video is big enough that scrubbing should use a proxy (over 1080p or 2 minutes). */
export function wantsProxy(index: MediaIndexView): boolean {
  const v = index.tracks.find((t) => t.kind === "video");
  return !!v && (v.height > 1080 || index.duration > 120_000_000);
}

/**
 * The index of a file's copy, made first if needed (`onProgress` hears 0..1 while it's made).
 * `null` when it can't be made here.
 */
export function derived(
  project: string,
  path: string,
  kind: DeriveKind,
  onProgress?: (done: number) => void,
): Promise<MediaIndexView | null> {
  const k = `${project}|${path}|${kind}`;
  let p = made.get(k);
  if (!p) {
    p = make(project, path, kind, onProgress).catch(() => null);
    made.set(k, p);
    // A failed copy is tried again next time.
    void p.then((ix) => {
      if (!ix) made.delete(k);
    });
  }
  return p;
}

async function make(
  project: string,
  path: string,
  kind: DeriveKind,
  onProgress?: (done: number) => void,
): Promise<MediaIndexView | null> {
  const have = await rpc("studio.derived", { project, path, kind });
  if (have.index) return have.index;
  if (typeof VideoEncoder === "undefined") return null;
  const index = await rpc("studio.mediaIndex", { project, path });
  const track = index.tracks.find((t) => t.kind === "video");
  if (!track) return null;
  const q = coreUrls.token ? `?token=${encodeURIComponent(coreUrls.token)}` : "";
  const req: DeriveRequest = {
    url: fileUrl(project, path),
    track,
    duration: index.duration,
    kind,
    post: `${coreUrls.http}/studio-derive/${have.key}/${kind}${q}`,
  };
  const worker = new DeriveWorker();
  try {
    const error = await new Promise<string | undefined>((resolve) => {
      worker.onmessage = (e: MessageEvent<DeriveReply>) => {
        if (e.data.type === "progress") onProgress?.(e.data.done);
        else resolve(e.data.error);
      };
      worker.onerror = () => resolve("the copy couldn't be made");
      worker.postMessage(req);
    });
    if (error) throw new Error(error);
  } finally {
    worker.terminate();
  }
  return (await rpc("studio.derived", { project, path, kind })).index ?? null;
}
