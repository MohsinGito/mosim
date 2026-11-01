import { el } from '../../core/dom';
import { check, colorField, numField, row, select, slider, type NumOpts, type RGBA } from '../../core/fields';
import type { App, Topic } from '../../model/app';

/**
 * Field factory for inspector sections. Each change runs `set`, then records the edit. `structural` edits rebuild
 * the runtime from the doc; live ones already wrote the runtime value themselves.
 */
export class Fields {
  /** > 0 while a field is being dragged, so the inspector doesn't re-render under the mouse. */
  busy = 0;

  constructor(readonly app: App) {}

  private hooks(structural: boolean, topics: Topic[]) {
    return {
      onStart: () => { this.busy++; this.app.session.checkpoint(); },
      onEnd: () => { this.busy = Math.max(0, this.busy - 1); this.app.edited(structural, ...topics); },
    };
  }

  num(label: string, value: number, set: (v: number) => void, o: NumOpts & { structural?: boolean } = {}) {
    const h = this.hooks(!!o.structural, []);
    return row(label, numField(value, (v) => { set(v); this.app.edited(!!o.structural); }, { ...o, ...h }));
  }

  pair(label: string, a: number, b: number, set: (a: number, b: number) => void, o: NumOpts & { structural?: boolean } = {}) {
    let x = a, y = b;
    const h = this.hooks(!!o.structural, []);
    const fx = numField(a, (v) => { x = v; set(x, y); this.app.edited(!!o.structural); }, { ...o, ...h });
    const fy = numField(b, (v) => { y = v; set(x, y); this.app.edited(!!o.structural); }, { ...o, ...h });
    return row(label, fx, fy);
  }

  slide(label: string, value: number, min: number, max: number, set: (v: number) => void, o: NumOpts & { structural?: boolean } = {}) {
    const h = this.hooks(!!o.structural, []);
    return row(label, slider(value, min, max, (v) => { set(v); this.app.edited(!!o.structural); }, { ...o, ...h }));
  }

  toggle(label: string, value: boolean, set: (v: boolean) => void, structural = false) {
    return row(label, check(value, (v) => { this.app.session.checkpoint(); set(v); this.app.edited(structural, 'values'); }));
  }

  choice(label: string, options: (string | [string, string])[], value: string, set: (v: string) => void, structural = true) {
    return row(label, select(options, value, (v) => {
      this.app.session.checkpoint(); set(v); this.app.edited(structural, 'values');
    }));
  }

  color(label: string, c: RGBA, set: (c: RGBA) => void, structural = false) {
    const onStart = () => this.app.session.checkpoint();
    return row(label, colorField(c, (v) => { set(v); this.app.edited(structural); }, { onStart }));
  }

  info(label: string, value: string) {
    return row(label, el('span', { class: 'info' }, value));
  }
}

export function head(kind: string, name: string, badge?: string) {
  return el('div', { class: 'insp-head' }, el('span', { class: 'insp-kind' }, kind), el('span', { class: 'insp-name' }, name),
    badge ? el('span', { class: 'badge' }, badge) : null);
}

export function group(title: string, ...rows: (HTMLElement | null)[]) {
  return el('div', { class: 'insp-group' }, el('div', { class: 'insp-title' }, title), ...rows);
}
