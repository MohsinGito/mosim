import { el, fmt } from './dom';

export interface NumOpts {
  step?: number;
  digits?: number;
  min?: number;
  max?: number;
  /** Called once before a drag or typed change (undo checkpoint). */
  onStart?: () => void;
  onEnd?: () => void;
}

const clamp = (v: number, o: NumOpts) => Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, v));

/** Numeric field: drag horizontally to scrub (Shift x10, Alt x0.1), or click to type. */
export function numField(value: number, onChange: (v: number) => void, o: NumOpts = {}) {
  const step = o.step ?? 0.1, digits = o.digits ?? 2;
  const inp = el('input', { type: 'text', class: 'num', value: fmt(value, digits), spellcheck: false });
  let startX = 0, startV = 0, moved = false;
  inp.addEventListener('mousedown', (e) => {
    if (document.activeElement === inp) return;
    e.preventDefault();
    moved = false; startX = e.clientX; startV = parseFloat(inp.value) || 0;
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) { moved = true; o.onStart?.(); }
      const v = clamp(startV + dx * step * (ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1), o);
      inp.value = fmt(v, digits);
      onChange(v);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (moved) o.onEnd?.();
      else { inp.focus(); inp.select(); }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  const commit = () => {
    const v = parseFloat(inp.value);
    if (Number.isFinite(v)) { o.onStart?.(); onChange(clamp(v, o)); o.onEnd?.(); }
    inp.blur();
  };
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') commit();
    if (e.key === 'Escape') inp.blur();
  });
  inp.addEventListener('change', commit);
  return inp;
}

/** Range slider with a numeric readout. */
export function slider(value: number, min: number, max: number, onChange: (v: number) => void, o: NumOpts = {}) {
  const step = o.step ?? (max - min) / 100;
  const out = numField(value, (v) => { range.value = String(v); onChange(v); }, { ...o, step, min, max });
  const range = el('input', { type: 'range', min, max, step, value });
  range.addEventListener('pointerdown', () => o.onStart?.());
  range.addEventListener('pointerup', () => o.onEnd?.());
  range.addEventListener('input', () => {
    const v = Number(range.value);
    out.value = fmt(v, o.digits ?? 2);
    onChange(v);
  });
  return el('div', { class: 'slider' }, range, out);
}

export function check(value: boolean, onChange: (v: boolean) => void, label?: string, title?: string) {
  const box = el('input', { type: 'checkbox', checked: value, onchange: () => onChange(box.checked) });
  return el('label', { class: 'check', title }, box, label ?? '');
}

export function select(options: (string | [string, string])[], value: string, onChange: (v: string) => void, cls = '') {
  const s = el('select', { class: cls, onchange: () => onChange(s.value) },
    ...options.map((o) => {
      const [v, label] = Array.isArray(o) ? o : [o, o];
      return el('option', { value: v, selected: v === value }, label);
    }));
  return s;
}

export type RGBA = [number, number, number, number];

const hex2 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');

/** Colour swatch plus alpha field. */
export function colorField(c: RGBA, onChange: (c: RGBA) => void, o: { alpha?: boolean; onStart?: () => void } = {}) {
  const cur: RGBA = [...c];
  const pick = el('input', { type: 'color', class: 'swatch', value: `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}` });
  pick.addEventListener('pointerdown', () => o.onStart?.());
  pick.addEventListener('input', () => {
    const h = pick.value;
    for (let i = 0; i < 3; i++) cur[i] = parseInt(h.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    onChange([...cur]);
  });
  if (o.alpha === false) return el('div', { class: 'color' }, pick);
  const a = numField(c[3], (v) => { cur[3] = v; onChange([...cur]); }, { step: 0.01, min: 0, max: 1, onStart: o.onStart });
  return el('div', { class: 'color' }, pick, a);
}

/** Label + control row for inspector grids. */
export function row(label: string, ...controls: HTMLElement[]) {
  return el('div', { class: 'frow' }, el('label', {}, label), el('div', { class: 'fctl' }, ...controls));
}
