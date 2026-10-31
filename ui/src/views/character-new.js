import { $, api, esc, icon, toast } from '../ui.js';
import { bindDrop, bindPicks, closeSheet, openSheet, picked } from './sheet.js';

// Default sets from the Kineto skill, by role.
const ROLES = {
  hero: ['user', 'Player hero', ['idle', 'run', 'jump', 'attack', 'hit', 'death', 'victory']],
  enemy: ['ghost', 'Enemy', ['idle', 'walk', 'attack', 'hit', 'death']],
  boss: ['shield', 'Boss', ['arrive', 'idle', 'walk', 'light_attack', 'heavy_attack', 'special', 'hit', 'death']],
  npc: ['chat', 'NPC, shopkeeper', ['idle', 'talk', 'happy', 'react']],
  mascot: ['sparkles', 'Menu mascot', ['idle', 'blink', 'happy', 'tap_react']],
  prop: ['coins', 'Prop, pickup', ['idle_bob', 'pop_in', 'collect']],
};
const ALL = [...new Set(Object.values(ROLES).flatMap((r) => r[2]))];

export function openWizard(onStarted) {
  const f = { step: 0, name: '', role: 'enemy', look: '', personality: '', size: '', anims: [...ROLES.enemy[2]], art: 'codex', image: null };

  function body() {
    if (f.step === 0) return `
      <label class="field"><span>Name</span><input class="input mono" id="cw-name" value="${esc(f.name)}" placeholder="forest_boss" autocomplete="off"><em>Lowercase, digits and _. It becomes the folder and the code key.</em></label>
      <div class="field"><span>Role</span><div class="tiles" id="cw-role">${Object.entries(ROLES).map(([k, [ic, label, set]]) => `<button type="button" class="tile" data-v="${k}" aria-pressed="${f.role === k}">${icon(ic, 18)}<b>${label}</b><em>${set.slice(0, 4).join(', ')}…</em></button>`).join('')}</div></div>`;
    if (f.step === 1) return `
      <label class="field"><span>Look</span><textarea class="textarea" id="cw-look" rows="4" placeholder="A chubby forest spirit with leaf ears, huge round eyes, a tiny wooden staff…">${esc(f.look)}</textarea><em>Shape, colours, outfit, props. Codex draws from this and the game's style.</em></label>
      <label class="field"><span>Personality</span><input class="input" id="cw-pers" value="${esc(f.personality)}" placeholder="Grumpy but proud; puffs up before it attacks"></label>
      <label class="field"><span>Size on screen</span><input class="input" id="cw-size" value="${esc(f.size)}" placeholder="About a third of the screen height on the road"></label>
      <div class="field"><span>Concept image (optional)</span>
        <div class="drop" id="cw-drop" tabindex="0" role="button" aria-label="Add a concept image">${f.image ? `<img src="${f.image}" alt="">` : icon('upload', 22)}<span>${f.image ? 'Concept added. Click to replace.' : 'Drop a sketch or reference, or click to pick one'}</span><input type="file" accept="image/png,image/jpeg,image/webp" hidden></div></div>`;
    return `
      <div class="field"><span>Animations</span><div class="picks" id="cw-anims">${ALL.map((a) => `<button type="button" class="pick" data-v="${a}" aria-pressed="${f.anims.includes(a)}">${a}</button>`).join('')}</div><em>Picked from the role. The agent can add a signature move.</em></div>
      <div class="field"><span>Art</span><div class="tiles" id="cw-art">
        <button type="button" class="tile" data-v="codex" aria-pressed="${f.art === 'codex'}">${icon('wand', 18)}<b>Codex draws it</b><em>Rig-ready parts in the game's style</em></button>
        <button type="button" class="tile" data-v="mine" aria-pressed="${f.art === 'mine'}">${icon('upload', 18)}<b>I bring the art</b><em>Klin writes the art request and waits</em></button></div></div>
      <div class="summary card card-pad small">
        <div><b>${esc(f.name)}</b> · ${ROLES[f.role][1]}</div>
        <div class="faint">Saves to <code>art-source/anim/${esc(f.name)}</code>, ships to <code>public/assets/anim/${esc(f.name)}</code>.</div></div>`;
  }

  function foot() {
    return `<div class="steps-dots">${[0, 1, 2].map((i) => `<i class="${i <= f.step ? 'on' : ''}"></i>`).join('')}</div><span class="spacer"></span>
      ${f.step ? `<button class="btn btn-ghost" id="cw-back">${icon('left', 14)}Back</button>` : `<button class="btn btn-ghost" id="cw-cancel">Cancel</button>`}
      ${f.step < 2 ? `<button class="btn btn-brand" id="cw-next">Next${icon('right', 14)}</button>` : `<button class="btn btn-brand" id="cw-go">${icon('sparkles', 14)}Create character</button>`}`;
  }

  function save() {
    if (f.step === 0) f.name = $('#cw-name').value.trim();
    if (f.step === 1) Object.assign(f, { look: $('#cw-look').value.trim(), personality: $('#cw-pers').value.trim(), size: $('#cw-size').value.trim() });
    if (f.step === 2) (f.anims = picked($('#cw-anims'))), (f.art = picked($('#cw-art'))[0] ?? 'codex');
  }

  function valid() {
    if (f.step === 0 && !/^[a-z][a-z0-9_]{1,30}$/.test(f.name)) return toast('Name: lowercase letters, digits or _', 'error'), $('#cw-name').focus(), false;
    if (f.step === 1 && !f.look) return toast('Describe the look', 'error'), $('#cw-look').focus(), false;
    return true;
  }

  function draw() {
    openSheet({ title: 'New character', sub: ['Who is it?', 'How does it look?', 'Motion and art'][f.step], html: body(), foot: foot() });
    if (f.step === 0) {
      bindPicks($('#cw-role'), true);
      $('#cw-role').addEventListener('change', () => {
        f.role = picked($('#cw-role'))[0];
        f.anims = [...ROLES[f.role][2]];
      });
      $('#cw-name').focus();
    }
    if (f.step === 1) bindDrop($('#cw-drop'), (data) => ((f.image = data), save(), draw()));
    if (f.step === 2) bindPicks($('#cw-anims')), bindPicks($('#cw-art'), true);
    $('#cw-cancel')?.addEventListener('click', closeSheet);
    $('#cw-back')?.addEventListener('click', () => (save(), f.step--, draw()));
    $('#cw-next')?.addEventListener('click', () => (save(), valid() && (f.step++, draw())));
    $('#cw-go')?.addEventListener('click', async (e) => {
      save();
      e.target.disabled = true;
      try {
        const j = await api('/api/characters/new', { ...f });
        closeSheet();
        toast(`Started ${f.name}`);
        onStarted(j, f.name);
      } catch (err) {
        e.target.disabled = false;
        toast(err.message, 'error');
      }
    });
  }
  draw();
}
