type Kid = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Record<string, unknown> = {}, ...kids: Kid[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = String(v);
    else if (k === 'style') e.setAttribute('style', String(v));
    else if (k.startsWith('on') && typeof v === 'function') (e as unknown as Record<string, unknown>)[k.toLowerCase()] = v;
    else if (k in e) (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

export interface ButtonOpts { title?: string; on?: boolean; cls?: string; disabled?: boolean }

export function button(label: string | Node, onClick: (e: MouseEvent) => void, o: ButtonOpts = {}) {
  const cls = ['btn', o.cls, o.on ? 'on' : ''].filter(Boolean).join(' ');
  return el('button', { class: cls, title: o.title, disabled: o.disabled, onclick: onClick }, label);
}

/** Resizes a canvas's backing store to its CSS size times the device ratio; returns the ratio. */
export function hiDpi(canvas: HTMLCanvasElement) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.floor(canvas.clientWidth * dpr)), h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return dpr;
}

export const fmt = (v: number, d = 2) => {
  if (Math.abs(v) < 1e-9) return '0';
  const s = v.toFixed(d);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
};

/** True when the event comes from a text field, so global shortcuts should ignore it. */
export function typing(e: Event) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');
}

export function section(title: string, ...kids: Kid[]) {
  return el('div', { class: 'sect' }, el('div', { class: 'sect-head' }, title), ...kids);
}
