import { rpc } from "@/data/core";
import type { EditDoc } from "@/generated/EditDoc";
import type { ExportFit } from "@/generated/ExportFit";
import type { ExportJob } from "@/generated/ExportJob";
import type { ExportRequest } from "@/generated/ExportRequest";
import type { MediaIndexView } from "@/generated/MediaIndexView";
import type { RpcMethod } from "@/generated/rpc";
import { coreUrls, fileUrl } from "@/lib/core";
import { derived } from "./derive";
import { lutsOf } from "./effects/luts";
import { textPicture } from "./engine";
import ExportWorker from "./export.worker.ts?worker";
import type { ExportInput, ExportMedia, FromExport, ToExport } from "./export-protocol";
import { mediaUrl } from "./media-cache";
import { allClips, fillDoc } from "./ops";
import { textKey } from "./protocol";
import { focusPath } from "./reframe";

/*
 * The export queue on the editor's side (plan `studio-video`, Phase 5). Jobs are made and kept
 * by the core; this renders them one after another in the export worker. It lives with the app,
 * not the editor, so exports keep going after the editor closes. Also draws the stills the
 * export screen shows for each shape (in a worker of its own).
 */

const PICTURE = /\.(png|jpe?g|webp|gif)$/i;
const indexes = new Map<string, Promise<MediaIndexView>>();

/** What the worker needs to draw `doc`: its files (with sample indexes) and its titles. */
export async function exportInput(
  project: string,
  doc: EditDoc,
  skipTexts: ReadonlySet<string> = new Set(),
): Promise<ExportInput> {
  const paths = new Set<string>();
  const reversed = new Set<string>();
  for (const c of allClips(doc)) {
    if (c.source.kind !== "media") continue;
    paths.add(c.source.path);
    if (c.reverse) reversed.add(c.source.path);
  }
  const media: ExportMedia[] = await Promise.all(
    [...paths].map(async (path): Promise<ExportMedia> => {
      const url = fileUrl(project, path);
      if (PICTURE.test(path)) return { path, url, picture: true };
      const k = `${project}|${path}`;
      let ix = indexes.get(k);
      if (!ix) {
        ix = rpc("studio.mediaIndex", { project, path });
        ix.catch(() => indexes.delete(k));
        indexes.set(k, ix);
      }
      const index = await ix;
      return {
        path,
        url: mediaUrl(project, path, index),
        index,
        focusUrl: fileUrl(project, focusPath(path)),
      };
    }),
  );
  // Clips that play backwards read the file's reversed copy (made once, kept in the cache).
  for (const path of reversed) {
    const index = await derived(project, path, "reverse");
    if (!index) throw new Error(`${path}: its reversed copy couldn't be made.`);
    media.push({ path: `${path}#reverse`, url: mediaUrl(project, path, index), index });
  }
  const h = doc.settings.height;
  const texts: ExportInput["texts"] = [];
  const done = new Set<string>(skipTexts);
  for (const c of allClips(doc)) {
    if (c.source.kind !== "text") continue;
    const key = textKey(c, h);
    if (done.has(key)) continue;
    done.add(key);
    const bitmap = await textPicture(c.source, (p) => fileUrl(project, p));
    if (bitmap) texts.push({ key, bitmap });
  }
  return { project, doc, media, texts, textHeight: h, luts: await lutsOf(project, doc) };
}

/** Answers the worker's calls to the core. */
function answer(worker: Worker, m: Extract<FromExport, { type: "rpc" }>) {
  const reply = (r: Omit<Extract<ToExport, { type: "reply" }>, "type">) =>
    worker.postMessage({ type: "reply", ...r } satisfies ToExport);
  (rpc as (method: RpcMethod, params: unknown) => Promise<unknown>)(
    m.method as RpcMethod,
    m.params,
  ).then(
    (result) => reply({ id: m.id, result }),
    (e: Error) => reply({ id: m.id, error: e.message }),
  );
}

interface Queued {
  project: string;
  job: ExportJob;
}

const queue: Queued[] = [];
let running: Queued | null = null;
let worker: Worker | null = null;

/** Starts exporting an edit to these places; answers the jobs (the core lists them too). */
export async function startExports(
  project: string,
  id: string,
  outputs: ExportRequest[],
  save?: { save: string; saveAs?: string },
): Promise<ExportJob[]> {
  const jobs = await rpc("studio.exportStart", { project, id, outputs, ...save });
  for (const job of jobs) queue.push({ project, job });
  void pump();
  return jobs;
}

/** Agent jobs this window has taken (or seen taken), so each renders once. */
const taken = new Set<string>();

/**
 * Renders the exports an agent asked for (`mosim video export`): they wait in the core until a
 * window takes them, as if the user had pressed Export.
 */
export function takeAgentJobs(project: string, jobs: readonly ExportJob[]) {
  let added = false;
  for (const job of jobs) {
    if (!job.agent || job.state !== "waiting" || taken.has(job.id)) continue;
    taken.add(job.id);
    if (running?.job.id === job.id || queue.some((q) => q.job.id === job.id)) continue;
    queue.push({ project, job });
    added = true;
  }
  if (added) void pump();
}

/** Waiting for a job to end: resolved when its file is in, rejected with why it wasn't. */
const waiting = new Map<string, { done: () => void; failed: (e: Error) => void }>();

/**
 * A quick editor's save: the edit rendered as one video (its own size) into Studio, over the
 * file it was opened from or, with `saveAs`, as a new file beside it. Answers the file's path
 * once it's written.
 */
export async function saveVideo(
  project: string,
  id: string,
  from: string,
  saveAs?: string,
): Promise<string> {
  const [job] = await startExports(project, id, [{ destination: "master" }], {
    save: from,
    ...(saveAs ? { saveAs } : {}),
  });
  const path = job?.save?.path;
  if (!job || !path) throw new Error("The video couldn't be saved.");
  // Its render can't end before this runs (the worker answers in a later task).
  await new Promise<void>((done, failed) => waiting.set(job.id, { done, failed }));
  // The file at that path is new now: read it afresh.
  indexes.delete(`${project}|${path}`);
  return path;
}

/** Stops an export (running or waiting). */
export async function cancelExport(project: string, job: string) {
  const i = queue.findIndex((q) => q.job.id === job);
  if (i >= 0) queue.splice(i, 1);
  if (running?.job.id === job) worker?.postMessage({ type: "cancel" } satisfies ToExport);
  await rpc("studio.exportCancel", { project, job });
}

async function pump() {
  if (running) return;
  const next = queue.shift();
  if (!next) {
    worker?.terminate();
    worker = null;
    return;
  }
  running = next;
  const { project, job } = next;
  try {
    const state = await rpc("studio.edit", { project, id: job.edit });
    const input = await exportInput(project, fillDoc(state.doc));
    worker ??= new ExportWorker();
    const w = worker;
    await new Promise<void>((resolve) => {
      w.onmessage = (e: MessageEvent<FromExport>) => {
        const m = e.data;
        if (m.type === "rpc") answer(w, m);
        else if (m.type === "done" && m.job === job.id) {
          waiting.get(job.id)?.done();
          resolve();
        } else if (m.type === "failed" && m.job === job.id) {
          waiting.get(job.id)?.failed(new Error(m.cancelled ? "Stopped." : m.error));
          // Another window took it first: that one carries on.
          if (!m.cancelled && !/started already/.test(m.error)) {
            void rpc("studio.exportCancel", { project, job: job.id, error: m.error }).catch(
              () => {},
            );
          }
          resolve();
        }
      };
      const msg: ToExport = {
        type: "render",
        job,
        base: coreUrls.http,
        token: coreUrls.token,
        ...input,
      };
      w.postMessage(
        msg,
        input.texts.map((t) => t.bitmap),
      );
    });
  } catch (e) {
    waiting.get(job.id)?.failed(e as Error);
    await rpc("studio.exportCancel", { project, job: job.id, error: (e as Error).message }).catch(
      () => {},
    );
  } finally {
    waiting.delete(job.id);
    running = null;
    void pump();
  }
}

/** Draws the stills of each shape for the export screen. */
export class ExportPreviewer {
  private worker = new ExportWorker();
  private id = 0;
  private sent = new Set<string>();
  private waiting = new Map<number, { ok: (b: Blob) => void; fail: (e: Error) => void }>();

  constructor() {
    this.worker.onmessage = (e: MessageEvent<FromExport>) => {
      const m = e.data;
      if (m.type !== "preview") return;
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.blob) w?.ok(m.blob);
      else w?.fail(new Error(m.error ?? "The picture couldn't be drawn."));
    };
  }

  /** The edit at `t` as it'll look at this size. */
  async still(
    project: string,
    doc: EditDoc,
    output: { width: number; height: number; fit: ExportFit },
    t: number,
    maxWidth: number,
  ): Promise<Blob> {
    const input = await exportInput(project, doc, this.sent);
    for (const x of input.texts) this.sent.add(x.key);
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.waiting.set(id, { ok, fail });
      const msg: ToExport = { type: "preview", id, ...input, output, t, maxWidth };
      this.worker.postMessage(
        msg,
        input.texts.map((x) => x.bitmap),
      );
    });
  }

  destroy() {
    this.worker.terminate();
    for (const w of this.waiting.values()) w.fail(new Error("closed"));
    this.waiting.clear();
  }
}

// The benchmark and tests drive exports through this.
(globalThis as { __mosimExport?: unknown }).__mosimExport = {
  ExportPreviewer,
  exportInput,
  startExports,
  cancelExport,
};
