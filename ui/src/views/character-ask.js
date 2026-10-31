import { api, esc, icon, toast } from '../ui.js';

const PRESETS = {
  idle: 'Breathing idle with a small fidget. Loops.',
  walk: 'Walk cycle in place. Loops.',
  run: 'Run cycle in place, leaning in. Loops.',
  attack: 'Wind up, strike, hold the hit, recover.',
  hit: 'Gets hit: snap back, wobble, settle.',
  death: 'Falls and stays down.',
  jump: 'Crouch, jump, hang, land with squash.',
  cast: 'Gathers power, then releases a spell.',
  victory: 'Happy win pose with a little bounce.',
  talk: 'Talks: mouth and head bob, small gestures. Loops.',
};
const LOOPS = ['idle', 'walk', 'run', 'talk'];
const FEEL = ['Snappy', 'Heavy', 'Bouncy', 'Floaty', 'Cute', 'Menacing', 'Sneaky', 'Proud'];
// The Kineto feedback table, in the user's words.
const FIXES = ['Floaty', 'Stiff', 'Weak', 'Too busy', 'Twitchy', 'Not in character', 'Boring'];

const chips = (list) => list.map((v) => `<button type="button" class="pick" data-v="${esc(v)}" aria-pressed="false">${esc(v)}</button>`).join('');

export function animateCard(d, busy) {
  const have = new Set(d.anims.map((a) => a.name));
  return `<form class="card side-card ask-card" data-ask="new">
    <div class="section-h tight"><h2>${icon('sparkles', 15)} New animation</h2></div>
    <div class="picks sm" data-preset>${Object.keys(PRESETS).map((p) => `<button type="button" class="pick" data-v="${p}" aria-pressed="false" ${have.has(p) ? 'title="Exists: this makes a new take"' : ''}>${p}${have.has(p) ? ' ·' : ''}</button>`).join('')}</div>
    <label class="field"><span>Name</span><input class="input mono" name="anim" placeholder="e.g. spin_attack" pattern="[a-z][a-z0-9_-]*" required></label>
    <label class="field"><span>What it does</span><textarea class="textarea" name="ask" rows="3" placeholder="Big overhead swing, a tiny hop before the hit, sparks on impact…" required></textarea></label>
    <div class="field"><span>Feel</span><div class="picks sm" data-feel>${chips(FEEL)}</div></div>
    <label class="switch"><input type="checkbox" name="loop">Loops</label>
    <button class="btn btn-brand full" type="submit" ${busy || !d.source && !d.shipped ? 'disabled' : ''}>${icon('wand', 14)}Animate</button>
    ${busy ? '<p class="faint small">An agent is working on this character. Wait for it first.</p>' : ''}
  </form>`;
}

export function reviseCard(anim, busy) {
  return `<form class="card side-card ask-card" data-ask="revise" data-anim-name="${esc(anim)}">
    <div class="section-h tight"><h2>${icon('pencil', 15)} Change <span class="mono">${esc(anim)}</span></h2></div>
    <div class="field"><span>What feels off?</span><div class="picks sm" data-feel>${chips(FIXES)}</div></div>
    <label class="field"><span>Notes</span><textarea class="textarea" name="ask" rows="2" placeholder="The sword should land a beat later…"></textarea></label>
    <button class="btn full" type="submit" ${busy ? 'disabled' : ''}>${icon('refresh', 14)}Send to the animator</button>
  </form>`;
}

// Delegated: chips toggle, presets fill the form, submit starts a Kineto agent.
export function bindAsk(root, name, onStarted) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('.ask-card [data-v]');
    if (!b) return;
    const form = b.closest('form');
    if (b.closest('[data-preset]')) {
      form.querySelectorAll('[data-preset] [data-v]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      form.elements.anim.value = b.dataset.v;
      form.elements.ask.value = PRESETS[b.dataset.v];
      form.elements.loop.checked = LOOPS.includes(b.dataset.v);
      return;
    }
    b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  });
  root.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-ask]');
    if (!form) return;
    e.preventDefault();
    const feel = [...form.querySelectorAll('[data-feel] [aria-pressed="true"]')].map((x) => x.dataset.v);
    const revise = form.dataset.ask === 'revise';
    const ask = form.elements.ask.value.trim() || (revise && feel.length ? `It feels: ${feel.join(', ')}. Fix that.` : '');
    const body = { name: name(), anim: revise ? form.dataset.animName : form.elements.anim.value.trim(), ask, feel: revise ? [] : feel, loop: revise ? undefined : form.elements.loop.checked, revise };
    if (revise && feel.length && form.elements.ask.value.trim()) body.ask = `It feels: ${feel.join(', ')}.\n\n${body.ask}`;
    try {
      const j = await api('/api/characters/animate', body);
      toast(`Animator started: ${body.anim}`);
      onStarted(j);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}
