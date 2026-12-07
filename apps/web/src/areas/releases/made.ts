import type { Board } from "@/generated/Board";
import type { ItemSummary } from "@/generated/ItemSummary";
import type { Scenario } from "@/generated/Scenario";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import { type ScenarioKind, scenarioKind } from "../play/scenarios/model";
import type { Visual } from "./visuals";

/** A screen a task made, as its plan picture and each state the game drew. */
export type MadeScreen = {
  ref: string;
  title: string;
  /** The plan board's picture of it, when there is one. */
  plan: Visual | null;
  /** Each state the game has drawn (project-relative thumbnails), in the screen's order. */
  states: { state: string; path: string }[];
  /** The Scenario that shows it in the game. */
  see: string | null;
};

/** What a task made, for its Made tab. */
export type Made = {
  /** Screens with something to look at (a plan picture or a drawn state). */
  screens: MadeScreen[];
  /** Its Scenarios by kind (screens, gameplay, feel), kinds with none left out. */
  scenarios: { kind: ScenarioKind; items: Scenario[] }[];
  /** Pictures and sounds its sessions wrote or generated (project-relative), art aside. */
  images: string[];
  sounds: string[];
};

const PICTURES = new Set(["mockup", "image", "sketch"]);
const KINDS: ScenarioKind[] = ["screens", "gameplay", "feel"];
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const SOUND = /\.(mp3|ogg|wav|m4a|aac|flac)$/i;

/**
 * What a task made, from what it names and what its agents wrote: the screens it touches that
 * have pictures, the Scenarios its sessions wrote or its touches name (by kind), and the
 * pictures and sounds its sessions made.
 */
export function taskMade(
  task: Task,
  ctx: {
    content: readonly ItemSummary[];
    scenarios: readonly Scenario[];
    sessions: readonly SessionRecord[];
    board: Board | undefined;
    thumbs: { shots: Record<string, number | undefined>; dir: string } | undefined;
  },
): Made {
  const screens: MadeScreen[] = [];
  for (const ref of task.touches) {
    if (!ref.startsWith("ui:")) continue;
    const item = ctx.content.find((i) => i.ref === ref);
    const id = ref.slice(3);
    const shown = ctx.board?.items.find(
      (i) => i.src && PICTURES.has(i.type) && i.shows?.split("@")[0] === ref,
    );
    const plan: Visual | null =
      shown?.src && ctx.board
        ? {
            key: `board:${shown.id}`,
            title: shown.title ?? ref,
            from: "board",
            path: `${ctx.board.dir}/${shown.src}`,
            item: shown,
          }
        : null;
    // One thumbnail per state (the first device drawn), in the screen's own state order.
    const drawn = new Map<string, string>();
    for (const key of Object.keys(ctx.thumbs?.shots ?? {}).sort()) {
      if (!key.startsWith(`${id}@`)) continue;
      const state = key.slice(id.length + 1).split(".")[0] ?? "";
      if (state && !drawn.has(state)) drawn.set(state, `${ctx.thumbs?.dir}/${key}.png`);
    }
    const order = item?.states ?? [];
    const states = [...drawn.entries()]
      .sort(([a], [b]) => rank(order, a) - rank(order, b))
      .map(([state, path]) => ({ state, path }));
    if (!plan && states.length === 0) continue;
    screens.push({ ref, title: item?.title ?? id, plan, states, see: item?.see ?? null });
  }

  const written = [...new Set(ctx.sessions.flatMap((s) => (s.task === task.id ? s.touched : [])))];
  const wrote = new Set(written);
  const named = new Set(
    task.touches.filter((r) => r.startsWith("scenario:")).map((r) => r.slice(9)),
  );
  const mine = ctx.scenarios.filter((s) => wrote.has(s.path) || named.has(s.id));
  const scenarios = KINDS.map((kind) => ({
    kind,
    items: mine.filter((s) => scenarioKind(s) === kind),
  })).filter((g) => g.items.length > 0);

  const ours = written.filter((f) => !f.startsWith(".mosim/art/"));
  return {
    screens,
    scenarios,
    images: ours.filter((f) => IMAGE.test(f)),
    sounds: ours.filter((f) => SOUND.test(f)),
  };
}

function rank(order: readonly string[], state: string) {
  const i = order.indexOf(state);
  return i < 0 ? order.length : i;
}
