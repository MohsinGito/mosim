import type { PicDoc } from "@/generated/PicDoc";
import type { Urls } from "../doc";
import type {
  BrushSettings,
  FromWorker,
  Reply,
  Request,
  SelectOp,
  Stats,
  StrokePoint,
  StrokeTarget,
  TileChange,
  ToWorker,
} from "./protocol";
import PictureWorker from "./worker.ts?worker";

export type Selection = {
  box: { x: number; y: number; w: number; h: number };
  ants: ImageBitmap;
} | null;

export interface EngineEvents {
  /** A stroke ended: the tiles it changed (on every layer it touched), to keep. */
  onStrokeTiles?: (sets: TileChange[]) => void;
  onSelection?: (s: Selection) => void;
  onStats?: (s: Stats) => void;
  onError?: (message: string) => void;
}

/**
 * The picture editor's drawing engine, seen from the UI thread: it makes the canvas, hands it to
 * the worker and talks to it. Everything that touches pixels happens in the worker.
 */
export class PictureEngine {
  readonly canvas: HTMLCanvasElement;
  private worker: Worker;
  private next = 1;
  private waiting = new Map<number, { ok: (r: Reply) => void; fail: (e: Error) => void }>();
  events: EngineEvents = {};

  constructor(prefer: "auto" | "webgl2" = "auto") {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "block size-full";
    const off = this.canvas.transferControlToOffscreen();
    this.worker = new PictureWorker();
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.message(e.data);
    this.post({ t: "init", canvas: off, prefer }, [off]);
  }

  private post(m: ToWorker, transfer: Transferable[] = []) {
    this.worker.postMessage(m, transfer);
  }

  private message(m: FromWorker) {
    switch (m.t) {
      case "ready":
        return;
      case "error":
        this.events.onError?.(m.message);
        return;
      case "stats":
        this.events.onStats?.(m.stats);
        return;
      case "strokeTiles":
        this.events.onStrokeTiles?.(m.sets);
        return;
      case "selection":
        this.events.onSelection?.(m.box && m.ants ? { box: m.box, ants: m.ants } : null);
        return;
      case "reply": {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) w?.fail(new Error(m.error));
        else w?.ok(m.reply);
      }
    }
  }

  setDoc(doc: PicDoc, urls: Urls) {
    this.post({ t: "doc", doc, urls });
  }

  /** Canvas pixels drawn per document pixel (zoom × screen density, at most 1). */
  setScale(scale: number) {
    this.post({ t: "view", scale });
  }

  stroke(
    phase: "start" | "move" | "end",
    targets: StrokeTarget[],
    brush: BrushSettings,
    points: StrokePoint[],
    offset?: [number, number],
  ) {
    this.post({
      t: "stroke",
      phase,
      targets,
      brush,
      points,
      ...(offset ? { offset } : {}),
    });
  }

  select(op: SelectOp) {
    this.post({ t: "select", op });
  }

  ask<T extends Reply["t"]>(req: Request): Promise<Extract<Reply, { t: T }>> {
    const id = this.next++;
    return new Promise((ok, fail) => {
      this.waiting.set(id, { ok: ok as (r: Reply) => void, fail });
      this.post({ t: "request", id, req });
    });
  }

  destroy() {
    this.worker.terminate();
    for (const w of this.waiting.values()) w.fail(new Error("closed"));
    this.waiting.clear();
  }
}
