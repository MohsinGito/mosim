import { api, esc, icon, toast } from '../ui.js';

const QUESTIONS = ['How many players this week, and is it growing?', 'Do new players come back on day 1 and day 7?', 'Where do players get stuck?', 'How much money this week?'];

// Live-ops questions run as an agent job with the game's live-ops adapter. Save writes always ask first.
export function playersPanel(el: HTMLElement) {
  el.classList.add('view');
  el.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Players</h1><p>Ask about live players, or fix one player's save. Writes are dry runs until you say yes.</p></div></div>
    <div class="card card-pad">
      <label class="field"><span>Question or task</span><textarea class="textarea" rows="3" data-ask placeholder="e.g. What happened to player 123? / Give my dev account 500 gems"></textarea></label>
      <div class="picks">${QUESTIONS.map((q) => `<button type="button" class="pick" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      <div class="row" style="margin-top:14px"><span class="spacer"></span><button class="btn btn-brand" data-go>${icon('wand', 14)}Ask</button></div>
    </div>
  </div>`;
  el.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const q = t.closest<HTMLElement>('[data-q]');
    const box = el.querySelector('[data-ask]') as HTMLTextAreaElement;
    if (q) box.value = q.dataset.q!;
    if (!t.closest('[data-go]')) return;
    if (!box.value.trim()) return box.focus();
    try {
      const j = await api('/api/players/ask', { text: box.value.trim() });
      (window as any).klin.showJob(j.id);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  });
}
