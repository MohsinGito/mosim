// The page's own clock, held for Mosim's `show` (put in the page before any of its code runs).
// Timers, animation frames, `performance.now()` and `Date.now()` stand still from the start and
// only move when `__mosimClock.step(ms)` moves them, so each frame is drawn and shot at an exact
// time and the same run gives the same frames. Nothing in the game changes; the browser still
// draws on its own clock, so pictures can be taken at any point.
(() => {
  if (globalThis.__mosimClock) return;
  const g = globalThis;
  const real = {
    setTimeout: g.setTimeout.bind(g),
    now: performance.now.bind(performance),
    dateNow: Date.now,
  };
  let now = real.now();
  const dateAt = real.dateNow() - now;
  let next = 1;
  const timers = new Map();
  const frames = new Map();
  const call = (fn, args) => {
    try {
      // A timer given code as a string (long out of use) is skipped.
      if (typeof fn === "function") fn(...args);
    } catch (e) {
      real.setTimeout(() => {
        throw e;
      }, 0);
    }
  };
  const add = (fn, ms, args, repeat) => {
    const id = next++;
    const d = Math.max(0, Number(ms) || 0);
    timers.set(id, { fn, args, due: now + d, every: repeat ? Math.max(1, d) : null });
    return id;
  };
  const clear = (id) => timers.delete(id);
  g.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  g.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  g.clearTimeout = clear;
  g.clearInterval = clear;
  g.requestAnimationFrame = (fn) => {
    const id = next++;
    frames.set(id, fn);
    return id;
  };
  g.cancelAnimationFrame = (id) => frames.delete(id);
  performance.now = () => now;
  Date.now = () => Math.round(dateAt + now);
  // Lets the page's promises and events run between timers.
  const breathe = () => new Promise((r) => real.setTimeout(r, 0));
  g.__mosimClock = {
    now: () => now,
    /** Moves the clock `ms` forward: the timers due run in order, then one animation frame. */
    async step(ms) {
      const end = now + ms;
      for (;;) {
        let id;
        let t;
        for (const [k, v] of timers) if (v.due <= end && (!t || v.due < t.due)) [id, t] = [k, v];
        if (!t) break;
        now = Math.max(now, t.due);
        if (t.every === null) timers.delete(id);
        else t.due += t.every;
        call(t.fn, t.args);
        await breathe();
      }
      now = end;
      const due = [...frames.values()];
      frames.clear();
      for (const fn of due) call(fn, [now]);
      await breathe();
      return now;
    },
  };
})();
