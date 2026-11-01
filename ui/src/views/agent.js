import { icon } from '../ui.js';

export const STEP = {
  queued: ['todo', 'Queued'], running: ['active', 'Working'], waiting: ['wait', 'Needs you'], done: ['done', 'Done'], failed: ['failed', 'Stopped'],
};
export const KIND = { character: 'Character', animation: 'Animation', studio: 'Studio', ask: 'Ask', audio: 'Audio', players: 'Players', terminal: 'Terminal' };
// A plain terminal waiting for you isn't asking anything: it's ready.
export const stepChip = (s, kind) => {
  const [cls, label] = kind === 'terminal' && s === 'waiting' ? ['todo', 'Ready'] : STEP[s] ?? ['todo', s];
  return `<span class="chip chip-${cls}">${s === 'running' ? icon('loader', 11, 'spin') : ''}${label}</span>`;
};

// Other views open an agent with these: it shows in the right dock.
export const openDrawer = (id) => window.klin.showJob(id);
export const closeDrawer = () => window.klin.showJob(null);
