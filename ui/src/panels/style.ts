import { api, esc, icon, toast } from '../ui.js';
import { bindDrop } from '../views/sheet.js';

type Style = { summary: string; palette: string[]; art: string; motion: string; audio: string; avoid: string; refs: string[]; empty: boolean };

const FIELDS: [keyof Style, string, string][] = [
  ['summary', 'The game', 'Genre, mood, who it’s for. e.g. A cosy candle-maker idle game; warm, handmade, a little whimsical.'],
  ['art', 'Art', 'Rendering, outlines, shading, proportions, UI look. e.g. Soft cel shading, thick warm-brown outlines, chunky shapes.'],
  ['motion', 'Motion and feel', 'How things move and react. e.g. Bouncy, overshooting tweens; small shakes; warm glows over hard flashes.'],
  ['audio', 'Audio', 'Instruments and tone. e.g. Soft marimba and felt piano; pickups are warm wooden clicks, never harsh.'],
  ['avoid', 'Avoid', 'What would feel wrong. e.g. Neon, realistic gore, metallic sounds, screen-wide white flashes.'],
];

// The game's style guide. Every generator (Art, Feel, Audio, Characters, Studio) reads it from their prompt.
export function stylePanel(el: HTMLElement) {
  el.classList.add('view');
  let s: Style | null = null;
  let saving: Promise<unknown> = Promise.resolve();

  const save = (patch: Partial<Style>) => {
    saving = saving.then(() => api('/api/style/save', patch)).then((r: Style) => {
      s = r;
      const n = el.querySelector('[data-saved]');
      if (n) n.textContent = 'Saved';
    }).catch((e: Error) => toast(e.message, 'error'));
  };

  const swatches = () => (s!.palette.map((c, i) => `<span class="st-sw"><input type="color" value="${esc(c)}" data-sw="${i}" aria-label="Colour ${i + 1}"><button class="st-sw-x" data-sw-x="${i}" aria-label="Remove colour">${icon('x', 10)}</button></span>`).join('')
    + `<button class="st-sw st-sw-add" data-sw-add aria-label="Add colour">${icon('plus', 14)}</button>`);
  const refs = () => s!.refs.map((r) => `<figure class="st-ref"><img src="/style-ref?f=${encodeURIComponent(r)}" alt="" loading="lazy"><figcaption class="clip">${esc(r)}</figcaption><button class="icon-btn st-ref-x" data-ref-x="${esc(r)}" aria-label="Remove ${esc(r)}">${icon('trash', 13)}</button></figure>`).join('');

  function draw() {
    el.innerHTML = `<div class="page st">
      <div class="page-head"><div><h1>Style</h1><p>The game’s style guide. Art, Feel, Audio, Characters and Studio follow it, so “in the game’s style” means one thing.</p></div>
        <span class="spacer"></span><span class="faint small" data-saved></span>
        <button class="btn" data-draft>${icon('wand', 14)}${s!.empty ? 'Draft it from the game' : 'Redraft from the game'}</button></div>
      ${s!.empty ? `<div class="card card-pad st-hint">${icon('sparkles', 16)}<span>Nothing here yet. <b>Draft it from the game</b> has an agent look at the art, effects and sounds and fill this in; you edit from there.</span></div>` : ''}
      <div class="st-grid">
        <div class="st-col">
          ${FIELDS.map(([k, label, ph]) => `<label class="field"><span>${label}</span><textarea class="textarea" rows="${k === 'summary' ? 3 : 4}" data-k="${k}" placeholder="${esc(ph)}">${esc(s![k])}</textarea></label>`).join('')}
        </div>
        <div class="st-col">
          <div class="field"><span>Palette</span><div class="st-pal" data-pal>${swatches()}</div></div>
          <div class="field"><span>References</span>
            <div class="st-refs" data-refs>${refs()}</div>
            <div class="drop" data-drop tabindex="0" role="button" aria-label="Add a reference image">${icon('upload', 18)}<span>Drop an image that shows the style</span><input type="file" accept="image/png,image/jpeg,image/webp" hidden></div>
          </div>
        </div>
      </div>
    </div>`;
    bindDrop(el.querySelector('[data-drop]'), async (data: string, name: string) => {
      try {
        s = await api('/api/style/ref', { data, name });
        el.querySelector('[data-refs]')!.innerHTML = refs();
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    });
  }

  el.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.k) save({ [t.dataset.k]: t.value });
    if (t.dataset.sw) {
      s!.palette[Number(t.dataset.sw)] = t.value;
      save({ palette: s!.palette });
    }
  });
  el.addEventListener('input', (e) => {
    const n = el.querySelector('[data-saved]');
    if ((e.target as HTMLElement).dataset.k && n) n.textContent = 'Editing…';
  });
  el.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const x = t.closest<HTMLElement>('[data-sw-x]');
    if (x) {
      s!.palette.splice(Number(x.dataset.swX), 1);
      el.querySelector('[data-pal]')!.innerHTML = swatches();
      return save({ palette: s!.palette });
    }
    if (t.closest('[data-sw-add]')) {
      s!.palette.push(s!.palette.at(-1) ?? '#4c9dff');
      el.querySelector('[data-pal]')!.innerHTML = swatches();
      save({ palette: s!.palette });
      // Open the picker for the new colour straight away.
      return el.querySelector<HTMLInputElement>(`[data-sw="${s!.palette.length - 1}"]`)?.click();
    }
    const r = t.closest<HTMLElement>('[data-ref-x]');
    if (r) {
      try {
        s = await api('/api/style/ref/remove', { name: r.dataset.refX });
        el.querySelector('[data-refs]')!.innerHTML = refs();
      } catch (err) {
        toast((err as Error).message, 'error');
      }
      return;
    }
    if (t.closest('[data-draft]')) {
      // Unsaved edits first, so the agent sees them.
      (document.activeElement as HTMLElement)?.blur?.();
      await saving;
      try {
        const j = await api('/api/style/draft', {});
        (window as any).klin.showJob(j.id);
      } catch (err) {
        toast((err as Error).message, 'error');
      }
    }
  });

  const load = async () => {
    try {
      s = await api('/api/style');
      // Don't wipe what the user is typing.
      if (!el.contains(document.activeElement) || !el.querySelector('.st')) draw();
    } catch (e) {
      el.innerHTML = `<div class="page"><div class="empty">${esc((e as Error).message)}</div></div>`;
    }
  };
  void load();
  return { show: () => void load() };
}
