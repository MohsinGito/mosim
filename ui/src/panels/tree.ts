import { api, icon } from '../ui.js';
import { projectHeader } from './projects';

type Row = { id: string; label: string; icon: string; note?: string; state?: string };

// Tabs by what they're for: run and build the game, make its content, grow its players.
async function rows(): Promise<{ p: any; groups: [string, Row[]][]; foot: Row[] }> {
  const [p, v, chars, arts, sounds, feels, style, jobs] = await Promise.all([
    api('/api/project').catch(() => null),
    api('/api/state').catch(() => null),
    api('/api/characters').catch(() => []),
    api('/api/art/all').catch(() => []),
    api('/api/audio').catch(() => null),
    api('/api/feel').catch(() => []),
    api('/api/style').catch(() => null),
    api('/api/jobs').catch(() => []),
  ]);
  const running = jobs.filter((j: any) => j.step === 'running').length;
  const waiting = jobs.filter((j: any) => j.step === 'waiting').length;
  const busy = (kind: string) => jobs.some((j: any) => j.kind === kind && j.step === 'running');
  return { p, groups: [
    ['Game', [
      { id: 'play', label: 'Play', icon: 'gamepad' },
      { id: 'build', label: 'Versions', icon: 'branch', note: v?.version ?? '', state: v?.runner ? 'live' : '' },
    ]],
    ['Make', [
      { id: 'style', label: 'Style', icon: 'book', note: style?.empty ? 'not set' : '', state: busy('style') ? 'live' : '' },
      { id: 'characters', label: 'Characters', icon: 'bone', note: String(chars.length || ''), state: chars.some((c: any) => c.job) ? 'live' : '' },
      { id: 'art', label: 'Art', icon: 'palette', note: String(arts.length || ''), state: arts.some((a: any) => a.status === 'generating') ? 'live' : '' },
      { id: 'feel', label: 'Feel', icon: 'sparkles', note: String(feels.length || ''), state: busy('feel') ? 'live' : '' },
      { id: 'audio', label: 'Audio', icon: 'music', note: String((sounds?.groups ?? []).reduce((n: number, g: any) => n + g.files.length, 0) || '') },
    ]],
    ['Grow', [
      { id: 'studio', label: 'Studio', icon: 'film' },
      { id: 'players', label: 'Players', icon: 'users' },
    ]],
  ], foot: [
    { id: 'agent', label: 'Agents', icon: 'bot', note: waiting ? `${waiting} need you` : running ? `${running} working` : '', state: waiting ? 'warn' : running ? 'live' : '' },
    { id: 'setup', label: 'Settings', icon: 'settings', note: p?.setup?.missing ? `${p.setup.missing} to fix` : '', state: p?.setup?.missing ? 'bad' : '' },
  ] };
}

const row = (r: Row) =>
  `<a class="k-row ${r.state ?? ''}${r.id === (window as any).klin?.dock?.activePanel?.id ? ' on' : ''}" href="#/${r.id}">${icon(r.icon, 14)}<span>${r.label}</span>${r.note ? `<em>${r.note}</em>` : ''}</a>`;

export function treePanel(el: HTMLElement) {
  el.classList.add('k-tree');
  el.innerHTML = `<button class="k-ask" type="button">${icon('wand', 14)}<span>Ask Klin</span><kbd>⌘K</kbd></button><div class="k-tree-body"></div>`;
  const head = projectHeader();
  el.prepend(head.el);
  const draw = async () => {
    const { p, groups, foot } = await rows();
    head.update(p);
    el.querySelector('.k-tree-body')!.innerHTML =
      groups.map(([name, list]) => `<div class="k-group">${name}</div>${list.map(row).join('')}`).join('') + `<div class="k-sep"></div>${foot.map(row).join('')}`;
  };
  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.k-ask')) return void (window as any).klin.ask();
    // Tapping the row of the tab already in the hash fires no hashchange: open it anyway.
    const a = t.closest<HTMLAnchorElement>('a.k-row');
    if (a && a.getAttribute('href') === location.hash) (window as any).klin.open(location.hash.slice(2));
  });
  void draw();
  const timer = setInterval(draw, 8000);
  return { dispose: () => clearInterval(timer) };
}
