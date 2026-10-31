import { api, esc, icon, toast } from '../ui.js';

const KINDS = [['sfx', 'Sound effect'], ['ui', 'UI sound'], ['music', 'Music'], ['ambience', 'Ambience'], ['voice', 'Voice line']];

// The game's sounds by folder, with a player, plus "make a sound" as an agent job.
export function audioPanel(el: HTMLElement) {
  el.classList.add('view');
  const draw = async () => {
    const a = await api('/api/audio').catch((e: Error) => ({ error: e.message }));
    el.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>Audio</h1><p>${a.dir ? `<span class="mono">${esc(a.dir)}</span> · ` : ''}ElevenLabs makes takes; you pick by ear.</p></div></div>
      <div class="card card-pad">
        <div class="row wrap">
          <select class="select" data-kind style="max-width:180px">${KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
          <input class="input grow" data-ask placeholder="What should it sound like? e.g. a soft wax coin pickup, bright, 0.4 s" />
          <button class="btn btn-brand" data-make>${icon('wand', 14)}Make it</button>
        </div>
        <div class="faint small" style="margin-top:8px">An agent writes the prompt, makes several takes, builds an audition page, then wires your pick into the game.</div>
      </div>
      ${a.error ? `<div class="empty">${esc(a.error)}</div>` : (a.groups ?? []).map((g: any) => `
        <div class="section-h"><h2>${esc(g.name)}</h2><span class="faint small">${g.files.length}</span></div>
        <div class="k-sounds">${g.files.map((f: any) => `<div class="k-sound"><span class="clip mono">${esc(f.name)}</span><audio controls preload="none" src="/audio-file?f=${encodeURIComponent(f.path)}"></audio></div>`).join('')}</div>`).join('') || '<div class="empty">No sounds yet.</div>'}
    </div>`;
  };
  el.addEventListener('click', async (e) => {
    if (!(e.target as HTMLElement).closest('[data-make]')) return;
    const ask = (el.querySelector('[data-ask]') as HTMLInputElement).value.trim();
    const kind = (el.querySelector('[data-kind]') as HTMLSelectElement).value;
    if (!ask) return (el.querySelector('[data-ask]') as HTMLElement).focus();
    try {
      const j = await api('/api/audio/new', { kind, ask });
      (window as any).klin.showJob(j.id);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  });
  void draw();
}
