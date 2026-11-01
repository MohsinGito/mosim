import { host, listen } from './core/host';
import { typing } from './core/dom';
import type { App, Tool } from './model/app';
import { copyKeys, deleteKeys, pasteKeys, type Clip } from './model/keys';
import { goToStart, stepFrame, togglePlay } from './model/transport';
import { keyAll } from './panels/inspector/bone';
import type { Fields } from './panels/inspector/common';
import { save } from './panels/topbar';
import type { Viewport } from './view/viewport';

const TOOL_KEYS: Record<string, Tool> = { v: 'pose', r: 'rotate', t: 'translate', s: 'scale', h: 'shear' };

/** Global keyboard shortcuts. Keys an example captures are left to it. */
export function bindShortcuts(app: App, view: Viewport, fields: Fields) {
  let clipboard: { clips: Clip[] } | null = null;
  const input = view.input;
  listen(window, 'keydown', (e) => {
    if (!host.active() || typing(e)) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod && app.capturedKeys.has(key)) return;
    if (mod) {
      if (key === 'z') { e.preventDefault(); if (e.shiftKey) app.redo(); else app.undo(); }
      else if (key === 'y') { e.preventDefault(); app.redo(); }
      else if (key === 's') { e.preventDefault(); void save(app); }
      else if (key === 'c') clipboard = copyKeys(app.selectedKeys);
      else if (key === 'v') paste();
      return;
    }
    switch (key) {
      case ' ':
        e.preventDefault();
        if (!e.repeat) { input.spaceHeld = true; input.usedSpace = false; }
        return;
      case ',': stepFrame(app, -1); return;
      case '.': stepFrame(app, 1); return;
      case 'Home': goToStart(app); return;
      case 'Tab': e.preventDefault(); if (app.layout === 'simple') return; app.setMode(app.player.mode === 'setup' ? 'animate' : 'setup'); return;
      case 'Escape': app.select(null); app.selectedKeys = []; app.emit('keys'); return;
      case 'Delete': case 'Backspace': removeKeys(); return;
      case 'f': view.fit(); return;
      case 'k': { const b = app.selectedBone(); if (b) keyAll(fields, b); return; }
      case 'b': toggle('bones'); return;
      case 'o': toggle('onion'); return;
    }
    if (TOOL_KEYS[key]) { app.tool = TOOL_KEYS[key]; app.emit('tool'); }
  });
  listen(window, 'keyup', (e) => {
    if (e.key !== ' ' || !host.active()) return;
    input.spaceHeld = false;
    if (!input.usedSpace && !typing(e) && !app.capturedKeys.has(' ')) togglePlay(app);
  });

  const toggle = (k: 'bones' | 'onion') => { app.debug[k] = !app.debug[k]; app.emit('view'); };
  const paste = () => {
    const anim = app.docAnim();
    if (!clipboard || !anim) return;
    app.session.checkpoint();
    pasteKeys(anim, clipboard, app.player.time, (t) => app.player.snap(t));
    app.selectedKeys = [];
    app.edited(true, 'keys');
  };
  const removeKeys = () => {
    const anim = app.docAnim();
    if (!anim || !app.selectedKeys.length) return;
    app.session.checkpoint();
    deleteKeys(anim, app.selectedKeys);
    app.selectedKeys = [];
    app.edited(true, 'keys');
  };
}
