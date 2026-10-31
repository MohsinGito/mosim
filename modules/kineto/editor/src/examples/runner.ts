import { host, listen } from '../core/host';
import type { App } from '../model/app';
import type { Viewport } from '../view/viewport';
import type { Example, ExampleCtx, Value } from './types';

/** Runs one example: builds its context, wires keys, pointer, pose hooks and overlay drawing. */
export class ExampleRunner {
  readonly ctx: ExampleCtx;
  private readonly keys = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly values: Record<string, Value> = {};
  private clock = 0;
  /** Called when a script changes control values, so the panel can redraw. */
  onValues: (() => void) | null = null;

  constructor(readonly example: Example, private readonly app: App, private readonly viewport: Viewport) {
    for (const c of example.controls ?? []) if ('id' in c) this.values[c.id] = c.value;
    const self = this;
    this.ctx = {
      get skeleton() { return app.skeleton; },
      get data() { return app.data; },
      get state() { return app.player.state; },
      pointer: viewport.input.pointer,
      keys: this.keys,
      pressed: this.pressed,
      values: this.values,
      get time() { return self.clock; },
      vars: {},
      log: (m) => app.player.record({ at: self.clock, track: -1, anim: 'scene', name: m, int: 0, float: 0, text: '' }),
      setSkins: (names) => { app.session.setSkins(names); app.emit('skins'); },
      fit: () => viewport.fit(),
      set: (id, v) => { self.values[id] = v; self.onValues?.(); },
      setFixedStep: (s) => { app.player.fixedStep = s; },
    };
  }

  start() {
    const app = this.app, ex = this.example;
    app.player.mode = 'animate';
    app.player.preview = true;
    for (const k of ex.keys ?? []) app.capturedKeys.add(k);
    this.viewport.input.pointerOwned = !!ex.pointer;
    app.player.hooks = { afterApply: () => ex.afterApply?.(this.ctx) };
    this.viewport.drawExtra = (d) => ex.draw?.(this.ctx, d);
    listen(window, 'keydown', (e) => host.active() && this.key(e, true));
    listen(window, 'keyup', (e) => this.key(e, false));
    Object.assign(app.debug, ex.debug);
    app.emit('view');
    ex.setup(this.ctx);
    app.setTab(ex.tab ?? 'tracks');
  }

  private key(e: KeyboardEvent, down: boolean) {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!this.app.capturedKeys.has(k)) return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'SELECT') return;
    e.preventDefault();
    if (down && !this.keys.has(k)) this.pressed.add(k);
    if (down) this.keys.add(k); else this.keys.delete(k);
  }

  update(dt: number) {
    this.clock += dt;
    this.example.update?.(this.ctx, dt);
    this.pressed.clear();
  }

  setValue(id: string, v: Value) { this.values[id] = v; }
}
