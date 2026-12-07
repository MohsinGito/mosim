/*
 * The decoded-frame cache (plan `studio-video`, Phase 3): frames by (file, presentation time),
 * budgeted by their size in memory, least recently used first out. Every frame that leaves is
 * closed, so the GPU memory comes back at once.
 */

export interface Closable {
  close(): void;
}

interface Entry<F> {
  frame: F;
  bytes: number;
}

export class FrameCache<F extends Closable> {
  /** Insertion order = use order (a hit moves the entry to the end). */
  private map = new Map<string, Entry<F>>();
  /** Per file: cached presentation times, ascending. */
  private times = new Map<string, number[]>();
  bytes = 0;

  constructor(public budget: number) {}

  private static key(path: string, pts: number) {
    return `${pts}|${path}`;
  }

  get size() {
    return this.map.size;
  }

  has(path: string, pts: number) {
    return this.map.has(FrameCache.key(path, pts));
  }

  /** The frame shown at `t`: the latest one at or before it (and its time). */
  at(path: string, t: number): { frame: F; pts: number } | undefined {
    const list = this.times.get(path);
    if (!list?.length) return undefined;
    let lo = 0;
    let hi = list.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((list[mid] as number) <= t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (found < 0) return undefined;
    const pts = list[found] as number;
    const k = FrameCache.key(path, pts);
    const e = this.map.get(k);
    if (!e) return undefined;
    this.map.delete(k);
    this.map.set(k, e);
    return { frame: e.frame, pts };
  }

  /** Any frame of the file, nearest to `t` (something to show while the right one decodes). */
  near(path: string, t: number): F | undefined {
    const list = this.times.get(path);
    if (!list?.length) return undefined;
    let best = list[0] as number;
    for (const p of list) if (Math.abs(p - t) < Math.abs(best - t)) best = p;
    return this.map.get(FrameCache.key(path, best))?.frame;
  }

  /** Is there a frame for every time in `[from, to]` given the frame spacing? (`to` excluded.) */
  covered(path: string, from: number, to: number, step: number): boolean {
    const list = this.times.get(path);
    if (!list?.length) return false;
    let at = from;
    for (const p of list) {
      if (p > at + step * 1.5) return false;
      if (p >= at) at = p;
      if (at + step >= to) return true;
    }
    return at + step >= to;
  }

  put(path: string, pts: number, frame: F, bytes: number): void {
    const k = FrameCache.key(path, pts);
    // Two decoders of one file can make the same frame: keep the one already there.
    if (this.map.has(k)) {
      frame.close();
      return;
    }
    const list = this.times.get(path) ?? [];
    let i = list.length;
    while (i > 0 && (list[i - 1] as number) > pts) i--;
    list.splice(i, 0, pts);
    this.times.set(path, list);
    this.map.set(k, { frame, bytes });
    this.bytes += bytes;
    this.evict();
  }

  private remove(k: string, e: Entry<F>) {
    e.frame.close();
    this.bytes -= e.bytes;
    this.map.delete(k);
    const bar = k.indexOf("|");
    const pts = Number(k.slice(0, bar));
    const path = k.slice(bar + 1);
    const list = this.times.get(path);
    if (list) {
      const i = list.indexOf(pts);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) this.times.delete(path);
    }
  }

  /** Drops the least recently used frames until the cache fits its budget. */
  evict(): void {
    for (const [k, e] of this.map) {
      if (this.bytes <= this.budget) break;
      this.remove(k, e);
    }
  }

  /** Drops a file's frames outside `[from, to]`. */
  trim(path: string, from: number, to: number): void {
    this.dropWhere(path, (pts) => pts < from || pts > to);
  }

  /** Drops a file's frames whose time `drop` says. */
  dropWhere(path: string, drop: (pts: number) => boolean): void {
    const list = this.times.get(path);
    if (!list) return;
    for (const pts of [...list]) {
      if (!drop(pts)) continue;
      const k = FrameCache.key(path, pts);
      const e = this.map.get(k);
      if (e) this.remove(k, e);
    }
  }

  clear(path?: string): void {
    for (const [k, e] of [...this.map]) {
      if (path === undefined || k.endsWith(`|${path}`)) this.remove(k, e);
    }
  }
}
