import { button, el } from '../core/dom';
import { check, select, slider } from '../core/fields';
import type { ExampleRunner } from './runner';
import type { Control } from './types';

/** The running example's title, notes and controls. */
export function examplePanel(r: ExampleRunner, onClose: () => void): HTMLElement {
  const ex = r.example, ctx = r.ctx;
  const ctl = (c: Control): HTMLElement => {
    switch (c.type) {
      case 'button': return button(c.label, () => c.run(ctx), { cls: 'ex-btn' });
      case 'hint': return el('div', { class: 'ex-hint' }, c.text);
      case 'slider': return el('div', { class: 'ex-row' }, el('label', {}, c.label),
        slider(Number(ctx.values[c.id]), c.min, c.max, (v) => { r.setValue(c.id, v); c.change?.(ctx, v); }, { step: c.step }));
      case 'toggle': return el('div', { class: 'ex-row' },
        check(Boolean(ctx.values[c.id]), (v) => { r.setValue(c.id, v); c.change?.(ctx, v); }, c.label));
      case 'select': {
        const opts = typeof c.options === 'function' ? c.options(ctx) : c.options;
        return el('div', { class: 'ex-row' }, el('label', {}, c.label),
          select(opts, String(ctx.values[c.id]), (v) => { r.setValue(c.id, v); c.change?.(ctx, v); }));
      }
    }
  };
  const controls = ex.controls ?? [];
  const buttons = controls.filter((c) => c.type === 'button').map(ctl);
  const rest = controls.filter((c) => c.type !== 'button').map(ctl);
  return el('div', { class: 'example' },
    el('div', { class: 'ex-head' }, el('span', { class: 'ex-group' }, ex.group), el('span', { class: 'ex-title' }, ex.title),
      button('✕', onClose, { cls: 'icon-btn', title: 'Close the example' })),
    el('div', { class: 'ex-about' }, ex.about),
    buttons.length ? el('div', { class: 'ex-buttons' }, ...buttons) : null,
    ...rest);
}
