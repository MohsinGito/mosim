import { api, icon } from '../ui.js';

type Row = { id: string; label: string; icon: string; note?: string; state?: string };

// One row per tab: a tap opens the tab, which holds every option.
async function rows(): Promise<Row[]> {
  const [p, v, chars, arts, sounds, jobs] = await Promise.all([
    api('/api/project').catch(() => null),
    api('/api/state').catch(() => null),
    api('/api/characters').catch(() => []),
    api('/api/art/all').catch(() => []),
    api('/api/audio').catch(() => null),
    api('/api/jobs').catch(() => []),
  ]);
  const running = jobs.filter((j: any) => j.step === 'running').length;
  const waiting = jobs.filter((j: any) => j.step === 'waiting').length;
  return [
    { id: 'build', label: 'Versions', icon: 'layers', note: v?.version ?? '', state: v?.runner ? 'live' : '' },
    { id: 'characters', label: 'Characters', icon: 'bone', note: String(chars.length || ''), state: chars.some((c: any) => c.job) ? 'live' : '' },
    { id: 'kineto', label: 'Kineto', icon: 'bone' },
    { id: 'art', label: 'Art', icon: 'palette', note: String(arts.length || ''), state: arts.some((a: any) => a.status === 'generating') ? 'live' : '' },
    { id: 'audio', label: 'Audio', icon: 'music', note: String((sounds?.groups ?? []).reduce((n: number, g: any) => n + g.files.length, 0) || '') },
    { id: 'studio', label: 'Studio', icon: 'film' },
    { id: 'players', label: 'Players', icon: 'users' },
    { id: 'agents', label: 'Agents', icon: 'bot', note: waiting ? `${waiting} need you` : running ? `${running} working` : '', state: waiting ? 'warn' : running ? 'live' : '' },
    { id: '-', label: '', icon: '' },
    { id: 'setup', label: 'Settings', icon: 'settings', note: p?.setup?.missing ? `${p.setup.missing} to fix` : '', state: p?.setup?.missing ? 'bad' : '' },
  ];
}

export function treePanel(el: HTMLElement) {
  el.classList.add('k-tree');
  el.innerHTML = '<div class="k-tree-body"></div>';
  const draw = async () => {
    el.querySelector('.k-tree-body')!.innerHTML = (await rows()).map((r) => r.id === '-' ? '<div class="k-sep"></div>' :
      `<a class="k-row ${r.state ?? ''}${r.id === (window as any).klin?.dock?.activePanel?.id ? ' on' : ''}" href="#/${r.id}">${icon(r.icon, 14)}<span>${r.label}</span>${r.note ? `<em>${r.note}</em>` : ''}</a>`).join('');
  };
  // Tapping the row of the tab already in the hash fires no hashchange: open it anyway.
  el.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a.k-row');
    if (a && a.getAttribute('href') === location.hash) (window as any).klin.open(location.hash.slice(2));
  });
  void draw();
  const timer = setInterval(draw, 8000);
  return { dispose: () => clearInterval(timer) };
}
