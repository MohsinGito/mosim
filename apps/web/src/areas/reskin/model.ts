import type { ArtRequest } from "@/generated/ArtRequest";
import type { Hardcoded } from "@/generated/Hardcoded";
import type { Skin } from "@/generated/Skin";
import type { SkinCard } from "@/generated/SkinCard";
import type { SkinChange } from "@/generated/SkinChange";

export type StepId =
  | "style"
  | "world"
  | "characters"
  | "props"
  | "screens"
  | "feel"
  | "words"
  | "sounds"
  | "pace";

/**
 * Each step of a new skin (doc 28): the style on the whole game first, then one part of the game
 * at a time. `question` is what the step asks the user; `ask` is what the agent is asked to make
 * for it; `sections` are the What the player sees sections it changes (its Today pictures).
 */
export const STEP_INFO: Record<
  StepId,
  {
    question: string;
    does: string;
    ask: string;
    sections: string[];
    picks: "pictures" | "sounds" | "words";
  }
> = {
  style: {
    question: "Which style fits your game?",
    does: "Each option is your whole game as one mock: a moment of play, a screen, a popup, the world and the main characters. Pick one. Every part after follows it.",
    ask: "Make 2–3 style options for the whole game. Each is one mock of the whole game in that style (a moment of play from its Before shot, a screen, a popup, the world and the main characters), with its palette in the Look card",
    sections: [],
    picks: "pictures",
  },
  world: {
    question: "How should the world look?",
    does: "Pick one place drawn in the new style. The other places, backgrounds and ground follow it.",
    ask: "Draw 2–3 options for one key place of the world in the chosen style, from its Before shot",
    sections: ["world"],
    picks: "pictures",
  },
  characters: {
    question: "Who are the heroes and enemies now?",
    does: "Pick the main hero and one enemy (a boss too, if you like). The rest of their families follow them.",
    ask: "Draw 2–3 options for the main hero and for the most common enemy in the chosen style, each from its old master, same size and pose",
    sections: ["pieces"],
    picks: "pictures",
  },
  props: {
    question: "How should the props look?",
    does: "Pick one or two props (a chest, a building). The other props follow them.",
    ask: "Draw 2–3 options for one or two key props in the chosen style, each from its old picture, same size",
    sections: ["pieces", "world"],
    picks: "pictures",
  },
  screens: {
    question: "How should screens and popups look?",
    does: "Pick the home screen and one popup. Every screen, popup and the HUD follow them: same layout, new look.",
    ask: "Draw 2–3 mockups of the home screen and of one popup in the chosen style, each from its Before shot as the layout",
    sections: ["screens", "popups", "hud"],
    picks: "pictures",
  },
  feel: {
    question: "How should hits, attacks and rewards feel?",
    does: "Pick how a few key moments look and feel: an attack, a hit, a reward. The other moments follow them.",
    ask: "Pick 2–3 key moments of the game (an attack, a hit, a reward) and show how each could look and feel in the new style: effect art options, and the feel (shake, flash, particles) written for each",
    sections: ["effects"],
    picks: "pictures",
  },
  words: {
    question: "What's the story now?",
    does: "Read the new story and the new names in the doc, then see it as a storyboard. Change anything you like.",
    ask: "Write the new story, the new names (characters, places, items, money) and a few real lines of text rewritten in the new tone, from the world doc and what I said",
    sections: ["words"],
    picks: "words",
  },
  sounds: {
    question: "How should it sound?",
    does: "Pick a mood, and a sample of the theme song and one sound effect. The other sounds follow them.",
    ask: "Suggest the music and sound mood for the new style, and make a sample of the theme song and of one sound effect to pick from",
    sections: ["sounds"],
    picks: "sounds",
  },
  pace: {
    question: "Should anything play differently?",
    does: "Optional. Pick a Configs preset, or say what should feel different. Leave it open to keep the game playing as it does today.",
    ask: "Suggest what could play differently with the new skin, if anything",
    sections: [],
    picks: "words",
  },
};

/** The steps in order. */
export const STEP_ORDER = Object.keys(STEP_INFO) as StepId[];

/** Where each group of What's in the game opens. */
export const GROUP_OPENS: Record<string, { area: string; label: string; bottom?: string }> = {
  art: { area: "play", label: "Art", bottom: "art" },
  characters: { area: "characters", label: "Animation" },
  kit: { area: "play", label: "Kits", bottom: "kits" },
  words: { area: "play", label: "Screens", bottom: "screens" },
  sounds: { area: "play", label: "Audio", bottom: "audio" },
  story: { area: "design", label: "Design" },
  pace: { area: "play", label: "Configs" },
  screens: { area: "play", label: "Screens", bottom: "screens" },
  actors: { area: "play", label: "Actors", bottom: "actors" },
  scenes: { area: "play", label: "Scenes", bottom: "scenes" },
  feel: { area: "play", label: "Scenarios" },
  studio: { area: "studio", label: "Studio" },
};

/** What a skin can do to each thing the player sees; restyle is the default. */
export const CHANGE_OPTIONS: readonly { value: SkinChange; label: string; hint: string }[] = [
  { value: "keep", label: "Keep", hint: "Stays as it is" },
  { value: "restyle", label: "Restyle", hint: "Same shape and place, new look" },
  { value: "replace", label: "Replace", hint: "Something new in its place" },
];

/** Each section's tab name (as the core names them). */
export const SECTION_LABEL: Record<string, string> = {
  screens: "Screens",
  popups: "Popups",
  hud: "HUD",
  pieces: "Pieces",
  world: "World",
  effects: "Effects",
  words: "Text",
  sounds: "Sounds",
  unsorted: "Unsorted",
};

/** One line under each section's tab, in tab order. */
export const SECTION_INFO: Record<string, string> = {
  screens: "Full screens: menus, map, shop",
  popups: "What opens on top: rewards, settings, win and lose",
  hud: "What sits over the action: score, health, buttons",
  pieces: "The things the game is played with",
  world: "Backgrounds, ground and props",
  effects: "Hits, sparkles, shakes",
  words: "Colours, fonts and every line of text",
  sounds: "Moments of sound, and music",
  unsorted: "Found, but not sorted into a section yet",
};

/** The Get the game ready job's task; the game skill's part of the same name has the rest. */
export const READY_TASK =
  "Get the game ready in Mosim: make everything the player sees show, by section, in the Reskin tab and the rest of Mosim, without moving anything out of the game. `mosim skin show` lists what Mosim finds and what isn't sorted yet. The `mosim-game` skill, Get the game ready, has how.";

/** Art requests drawn for a skin: under `skins/<id>/` or `--for skin:<id>`. */
export function skinRequests(arts: ArtRequest[], skin: string): ArtRequest[] {
  return arts.filter((a) => a.id.startsWith(`skins/${skin}/`) || a.slot.for === `skin:${skin}`);
}

/** The step an art request of a skin is for, from its id (`skins/winter/characters/fox`). */
export function stepOfRequest(req: ArtRequest, skin: string): StepId {
  const rest = req.id.startsWith(`skins/${skin}/`) ? req.id.slice(`skins/${skin}/`.length) : req.id;
  const first = rest.split("/")[0] ?? "";
  if (first === "look") return "style";
  return (STEP_ORDER as string[]).includes(first) ? (first as StepId) : "style";
}

/** The file name a pick gets: the request's name under its step and the picture's (`fox-v2`). */
export function pickName(req: ArtRequest, image: string): string | null {
  const parts = req.id.split("/");
  const at = parts.findIndex((p) => (STEP_ORDER as string[]).includes(p) || p === "look");
  const own = (image.split("/").pop() ?? image).replace(/\.[^.]+$/, "");
  const name = at >= 0 && parts[at + 1] ? `${parts[at + 1]}-${own}` : own;
  return name || null;
}

/** What there is to pick from for a step: the newest pictures of its art requests. */
export function candidates(
  arts: ArtRequest[],
  skin: string,
  step: StepId,
): { request: ArtRequest; image: string }[] {
  // Written steps have nothing to pick (the Story step's pictures are its storyboard).
  if (STEP_INFO[step].picks === "words") return [];
  return skinRequests(arts, skin)
    .filter((r) => stepOfRequest(r, skin) === step)
    .flatMap((r) => (r.versions[0]?.images ?? []).map((image) => ({ request: r, image })));
}

/** The Story step's storyboard: one panel per request under `words/storyboard/`, in story order. */
export function storyboard(
  arts: ArtRequest[],
  skin: string,
): { request: ArtRequest; image: string | null }[] {
  return skinRequests(arts, skin)
    .filter((r) => r.id.includes("/words/storyboard/"))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((request) => ({ request, image: request.versions[0]?.images[0] ?? null }));
}

/** One thing to pick for a step (the hero, a boss): its options and which of them is picked. */
export interface OptionGroup {
  key: string;
  title: string;
  options: { file: string; name: string | null; request: ArtRequest | null; pick: string | null }[];
  /** Picks that match none of the options (their request is gone). */
  loose: string[];
}

/**
 * A step's options, one group per art request (each request is one thing to pick), with the
 * user's picks matched back to the option they were copied from. Plain option files share a group.
 */
export function optionGroups(
  arts: ArtRequest[],
  skin: string,
  step: StepId,
  card: SkinCard,
): OptionGroup[] {
  // Picks are saved under a slug of their name (`hero-hero_a` → `hero-hero-a.png`).
  const stem = (f: string) => slug((f.split("/").pop() ?? f).replace(/\.[^.]+$/, ""));
  const picks = new Map(card.picks.map((f) => [stem(f), f]));
  const used = new Set<string>();
  const take = (name: string) => {
    const f = picks.get(name);
    if (f) used.add(f);
    return f ?? null;
  };
  const groups: OptionGroup[] = [];
  for (const c of candidates(arts, skin, step)) {
    let g = groups.find((x) => x.key === c.request.id);
    if (!g) {
      g = { key: c.request.id, title: groupTitle(c.request.title), options: [], loose: [] };
      groups.push(g);
    }
    const name = pickName(c.request, c.image);
    g.options.push({
      file: c.image,
      name,
      request: c.request,
      pick: take(slug(name ?? stem(c.image))),
    });
  }
  if (card.options.length > 0) {
    groups.push({
      key: "options",
      title: groups.length > 0 ? "More options" : "Options",
      options: card.options.map((file) => ({
        file,
        name: null,
        request: null,
        pick: take(stem(file)),
      })),
      loose: [],
    });
  }
  const loose = card.picks.filter((f) => !used.has(f));
  if (loose.length > 0) groups.push({ key: "picked", title: "Picked", options: [], loose });
  return groups;
}

/** Like the core's `slug`: lowercase letters and digits, dashes between. */
function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

/** A request's title as a heading: `World: the main road, 3 options` → `The main road`. */
function groupTitle(title: string): string {
  // No title of its own: the request id's last part (`skins/w/characters/big-boss` → `Big boss`).
  const own = /^[\w./-]+$/.test(title)
    ? (title.split("/").pop() ?? title).replace(/-/g, " ")
    : title;
  const t = own
    .replace(/^[^:]{1,24}:\s*/, "")
    .replace(/,?\s*\d+\s+options?$/i, "")
    .trim();
  return t ? t[0]?.toUpperCase() + t.slice(1) : title;
}

/** The step by id. */
export function cardOf(skin: Skin, id: StepId): SkinCard | undefined {
  return skin.cards.find((c) => c.id === id);
}

/** Finishing the skin needs its style decided. */
export function canApprove(skin: Skin): boolean {
  return cardOf(skin, "style")?.state === "approved";
}

/** Steps nobody has decided yet. */
export function openSteps(skin: Skin): StepId[] {
  return skin.cards.filter((c) => c.state === "open").map((c) => c.id as StepId);
}

/** The step to do next: the style until it's decided, then the first part still open. */
export function nextStep(skin: Skin): StepId | undefined {
  if (!canApprove(skin)) return "style";
  return openSteps(skin)[0];
}

/** Whether a file is a sound (a pick of the Sounds step). */
export function isSound(path: string): boolean {
  return /\.(mp3|ogg|wav|m4a)$/i.test(path);
}

/**
 * What the skin's agent is asked for a step: make its options in the skin's folder, reading the
 * skin doc for what's already decided.
 */
export function stepTask(skin: Skin, step: StepId, extra = ""): string {
  const info = STEP_INFO[step];
  const title = cardOf(skin, step)?.title ?? step;
  const where =
    info.picks === "words"
      ? `Write it into \`## ${title}\` of \`${skin.path}\` for the user to read.`
      : `Ask for pictures with ids under \`skins/${skin.id}/${step === "style" ? "look" : step}/\`${info.picks === "sounds" ? " (sounds go in its `options/` folder)" : ""}, so they show in the Reskin tab for the user to pick from. One request per thing to pick (the user picks each on its own), never two things in one request.`;
  return [
    `Skin "${skin.title}" (\`.mosim/skins/${skin.id}/\`), step ${title}: ${info.ask}.`,
    where,
    "`skin.md` is the skin's doc: follow what is already decided there.",
    extra.trim(),
  ]
    .filter(Boolean)
    .join(" ");
}

/** What the agent is asked for the Story step's storyboard, drawn from its doc. */
export function storyboardTask(skin: Skin, extra = ""): string {
  return [
    `Skin "${skin.title}" (\`.mosim/skins/${skin.id}/\`), step Story: draw a storyboard of the new story in \`## Story\` of \`${skin.path}\`.`,
    `A few panels in story order, in the chosen style. One picture request per panel, ids \`skins/${skin.id}/words/storyboard/01-<beat>\`, \`02-<beat>\`…, each titled with one short line of what happens, so they show in the Reskin tab.`,
    "`skin.md` is the skin's doc: follow what is already decided there.",
    extra.trim(),
  ]
    .filter(Boolean)
    .join(" ");
}

/** The first steps of a new skin: set it up from the user's words and make the style options. */
export function setupTask(skin: Skin): string {
  return [
    `The user started a new skin, "${skin.title}" (\`.mosim/skins/${skin.id}/\`): "${skin.sentence}".`,
    "Set it up and make its first step ready to pick.",
    stepTask(skin, "style"),
  ].join(" ");
}

/** `6 colours and 11 words`. */
export function hardcodedSummary(list: Hardcoded[]): string {
  const colours = list.filter((h) => h.kind === "colour").length;
  const words = list.filter((h) => h.kind === "word").length;
  const part = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    colours > 0 ? part(colours, "colour", "colours") : null,
    words > 0 ? part(words, "word", "words") : null,
  ]
    .filter(Boolean)
    .join(" and ");
}

/** What "Fix it" asks: move one colour into the theme, or one line of words into a screen. */
export function fixTask(h: Hardcoded): string {
  return h.kind === "colour"
    ? `\`${h.path}:${h.line}\` writes the colour \`${h.text}\` straight in code, so a reskin of the theme won't reach it. Move it into the game's theme (a colour in its \`theme.json\`, or \`kit/tokens.json\` in a game on @mosim/runtime; reuse one that matches) and read it from there.`
    : `\`${h.path}:${h.line}\` writes the words "${h.text}" straight in code, so a reskin won't reach them. Move them into the screen file that shows them (or the theme's text) and read them from there.`;
}

/** Fix all: one agent moves every colour and word written in code. */
export const FIX_ALL_TASK =
  "Colours and words are written straight in the game's code, so a reskin of the theme and screens won't reach them. `mosim skin show` lists them under \"Won't change with a reskin\". Move the colours into the game's theme (its `theme.json`, or `kit/tokens.json` in a game on @mosim/runtime, reusing a colour that matches) and the words into the screen file that shows them (or the theme's text), and read them from there. Nothing may look different afterwards. Leave what isn't seen by the player (editor and debug code).";

/** Where a whole skin stands. */
export const STEPS = [
  { id: "draft", label: "Deciding" },
  { id: "approved", label: "Decided" },
  { id: "building", label: "Reskinning" },
  { id: "shipped", label: "Shipped" },
] as const;
