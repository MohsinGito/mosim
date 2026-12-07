import { create } from "zustand";

export type Theme = "dark" | "light" | "system";
export type Density = "comfortable" | "compact";
/** User-action colour; AI stays iris whatever this is. */
export type Accent = "mint" | "coral" | "amber" | "teal" | "blue" | "rose";
export type FontSize = "small" | "default" | "large" | "larger";

interface Preferences {
  theme: Theme;
  density: Density;
  reduceMotion: boolean;
  accent: Accent;
  fontSize: FontSize;
  set: (patch: Partial<Omit<Preferences, "set">>) => void;
}

const KEY = "mosim.preferences";

/** Bumped when a default changes; older saves drop the values that were only the old default. */
const VERSION = 2;

function load(): Partial<Preferences> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Preferences> & {
      v?: number;
    };
    // v1 saved coral as the default accent with every change; the default is mint now.
    if ((saved.v ?? 1) < 2 && saved.accent === "coral") delete saved.accent;
    delete saved.v;
    return saved;
  } catch {
    return {};
  }
}

/** Appearance preferences: per machine, kept in local storage. */
export const usePreferences = create<Preferences>()((set, get) => ({
  theme: "dark",
  density: "comfortable",
  reduceMotion: false,
  accent: "mint",
  fontSize: "default",
  ...load(),
  set: (patch) => {
    set(patch);
    const { theme, density, reduceMotion, accent, fontSize } = get();
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({ v: VERSION, theme, density, reduceMotion, accent, fontSize }),
      );
    } catch {
      // storage unavailable
    }
  },
}));

/** Applies preferences to `<html>` (theme tokens, motion). */
export function applyPreferences(
  p: Pick<Preferences, "theme" | "density" | "reduceMotion"> &
    Partial<Pick<Preferences, "accent" | "fontSize">>,
) {
  const root = document.documentElement;
  const dark =
    p.theme === "dark" ||
    (p.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  root.classList.toggle("dark", dark);
  root.dataset.density = p.density;
  root.dataset.reduceMotion = String(p.reduceMotion);
  root.dataset.accent = p.accent ?? "mint";
  root.dataset.fontSize = p.fontSize ?? "default";
  // The desktop window's controls are drawn by the OS over the header: match the theme.
  const css = getComputedStyle(root);
  const chrome = css.getPropertyValue("--chrome").trim();
  const muted = css.getPropertyValue("--muted").trim();
  if (chrome && muted) void window.mosim?.setTitleBar(chrome, muted).catch(() => {});
}
