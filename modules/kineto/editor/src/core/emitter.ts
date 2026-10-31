/** Topic-based change notifications between the editor's state and its panels. */
export class Emitter<T extends string> {
  private readonly listeners = new Map<T, Set<() => void>>();

  on(topics: T | T[], fn: () => void) {
    for (const t of Array.isArray(topics) ? topics : [topics]) {
      let s = this.listeners.get(t);
      if (!s) this.listeners.set(t, (s = new Set()));
      s.add(fn);
    }
  }

  emit(...topics: T[]) {
    const fired = new Set<() => void>();
    for (const t of topics) this.listeners.get(t)?.forEach((fn) => {
      if (fired.has(fn)) return;
      fired.add(fn);
      fn();
    });
  }
}
