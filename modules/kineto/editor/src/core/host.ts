/** Where the editor lives: its own page (defaults) or a panel inside Klin (set by mountEditor). */
export const host = {
  root: null as HTMLElement | null,
  /** Prefix for API calls: '' on its own page, '/kineto' inside Klin. */
  base: '',
  params: new URLSearchParams(location.search),
  /** Opens another character, sample or example (a query string). */
  navigate: (query: string) => { location.search = query; },
  /** True when keys should go to this editor. */
  active: () => true,
};

const offs: (() => void)[] = [];

/** addEventListener that dispose() undoes. */
export function listen<K extends keyof WindowEventMap>(target: Window, type: K, fn: (e: WindowEventMap[K]) => void) {
  target.addEventListener(type, fn);
  offs.push(() => target.removeEventListener(type, fn));
}

export const disposeListeners = () => offs.splice(0).forEach((off) => off());
