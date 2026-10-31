import { mountEditor } from './mount';
import './style.css';

// The editor on its own page (`kineto editor`). Klin mounts it as a panel instead.
mountEditor(document.getElementById('app')!).then((ed) => {
  document.title = `Kineto · ${ed.name}`;
  window.addEventListener('beforeunload', (e) => { if (ed.dirty()) e.preventDefault(); });
  (window as unknown as Record<string, unknown>).kineto = { app: ed.app, view: ed.view };
}).catch((e) => console.warn(e));
