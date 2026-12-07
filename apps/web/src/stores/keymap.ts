import { create } from "zustand";

/** App-wide actions that can be rebound (Settings · Shortcuts). */
export type ActionId = "palette" | "items" | "dock" | "comment" | "open";

export const ACTIONS: { id: ActionId; title: string; hint: string; combo: string }[] = [
  {
    id: "palette",
    title: "Command palette",
    hint: "Everything: areas, items, actions",
    combo: "Mod+K",
  },
  { id: "items", title: "Go to item", hint: "Screens, actors, moments, cards", combo: "Mod+P" },
  {
    id: "dock",
    title: "Toggle the agent dock",
    hint: "Agent sessions and terminals",
    combo: "Mod+J",
  },
  {
    id: "comment",
    title: "Comment",
    hint: "Draw a box on anything; it goes to the agent",
    combo: "Mod+Shift+M",
  },
  { id: "open", title: "Open a project", hint: "", combo: "Mod+O" },
];

const DEFAULTS = Object.fromEntries(ACTIONS.map((a) => [a.id, a.combo])) as Record<
  ActionId,
  string
>;
const KEY = "mosim.keymap";

/** A key event as a combo string: `Mod+Shift+K` (Mod is ⌘ or Ctrl). Null for bare modifiers. */
export function comboOf(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): string | null {
  if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return null;
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  parts.push(key === " " ? "Space" : key);
  return parts.join("+");
}

/** Combos that stay reserved: area switching, undo/redo, send, new window. */
export function reserved(combo: string): boolean {
  return (
    /^Mod\+[1-9]$/.test(combo) ||
    ["Mod+Z", "Mod+Shift+Z", "Mod+Y", "Mod+Enter", "Mod+Shift+N"].includes(combo)
  );
}

function load(): Partial<Record<ActionId, string>> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<ActionId, string>>;
  } catch {
    return {};
  }
}

interface Keymap {
  bindings: Record<ActionId, string>;
  bind: (id: ActionId, combo: string) => void;
  reset: (id?: ActionId) => void;
}

function save(bindings: Record<ActionId, string>) {
  const changed = Object.fromEntries(
    Object.entries(bindings).filter(([id, c]) => DEFAULTS[id as ActionId] !== c),
  );
  try {
    localStorage.setItem(KEY, JSON.stringify(changed));
  } catch {
    // storage unavailable
  }
}

/** Shortcut bindings: per machine, in local storage; only changes from the defaults are kept. */
export const useKeymap = create<Keymap>()((set, get) => ({
  bindings: { ...DEFAULTS, ...load() },
  bind: (id, combo) => {
    // A combo belongs to one action: taking it unbinds the other.
    const bindings = { ...get().bindings };
    for (const other of Object.keys(bindings) as ActionId[])
      if (other !== id && bindings[other] === combo) bindings[other] = "";
    bindings[id] = combo;
    set({ bindings });
    save(bindings);
  },
  reset: (id) => {
    const bindings = id ? { ...get().bindings, [id]: DEFAULTS[id] } : { ...DEFAULTS };
    set({ bindings });
    save(bindings);
  },
}));

/** The action bound to a key event, if any. */
export function actionFor(e: KeyboardEvent): ActionId | undefined {
  const combo = comboOf(e);
  if (!combo) return undefined;
  const { bindings } = useKeymap.getState();
  return (Object.keys(bindings) as ActionId[]).find((id) => bindings[id] === combo);
}
