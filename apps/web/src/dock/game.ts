import type { DirectionCard } from "@/generated/DirectionCard";
import type { DocEntry } from "@/generated/DocEntry";

/** What an ask from Roadmap, Docs, Economy or Progression is about: the job it runs and the words Mosim adds to it. */
export interface GameAsk {
  /** The chat's item ref: one conversation per card, doc or view. */
  item: string;
  /** Shown above the input ("Direction › Look"). */
  where: string;
  section: string;
  job: string;
  targets: string[];
  attachments: string[];
  /** Added to the request after what the user typed. */
  note: string;
  /** The Direction card a taste line from here belongs on. */
  card?: string;
}

const ECONOMY_VIEWS: Record<string, string> = {
  overview: "Overview",
  currencies: "Currencies",
  sources: "Earn",
  sinks: "Spend",
  knobs: "Knobs",
  tables: "Tables",
};

/**
 * The Game path for an area that `gameAsk` knows: Roadmap's own path, or Docs, Economy and
 * Progression (areas of their own) as `[area, ...path]`. Anything else has no Game ask.
 */
export function gameRoute(area: string, path: string[]): string[] | undefined {
  if (area === "economy" || area === "progression") return [area, ...path];
  const [first, ...rest] = path;
  // Design: a doc, else the docs.
  if (area === "design") return first === "doc" ? ["docs", ...rest] : ["docs"];
  // Directions: a direction and its recipe.
  if (area !== "directions") return undefined;
  if (first === undefined) return ["docs"];
  return ["direction", first, ...rest];
}

/**
 * The ask for a Game route (`["direction", "look"]`, `["docs", "gdd", "combat"]`…). Start has no
 * dock; any other path is the Roadmap.
 */
export function gameAsk(
  path: string[],
  { cards = [], docs = [] }: { cards?: DirectionCard[]; docs?: DocEntry[] },
): GameAsk {
  const [tab, ...rest] = path;
  if (tab === "direction") {
    const card = cards.find((c) => c.id === rest[0]) ?? cards[0];
    if (!card) return roadmap();
    if (rest[1]) {
      const key = `${card.id}/${rest[1]}`;
      return {
        item: `recipe:${key}`,
        where: `Directions › ${card.title} › ${rest[1]}`,
        section: "game",
        job: "explore",
        targets: [`direction:${card.id}`],
        attachments: [`.mosim/direction/recipes/${key}.recipe.json`],
        note: `Where: the recipe \`${key}\` (\`.mosim/direction/recipes/${key}.recipe.json\`, its board \`mosim board status recipe:${key}\`).`,
        card: card.id,
      };
    }
    return {
      item: `direction:${card.id}`,
      where: `Directions › ${card.title}`,
      section: "game",
      job: "write",
      targets: [`direction:${card.id}`],
      attachments: [],
      note: `Where: Directions › ${card.title}. The card \`${card.path}\` is in every agent's brief: under ${card.limit} words, the basic idea only. Detail goes in \`${card.fullPath}\`${card.full ? "" : " (not written yet)"}.`,
      card: card.id,
    };
  }
  if (tab === "docs" && rest.length > 0) {
    const id = rest.join("/");
    const doc = docs.find((d) => d.id === id);
    const file = doc?.path ?? `docs/${id}.md`;
    return {
      item: `doc:${id}`,
      where: `Design › ${doc?.title ?? id}`,
      section: "game",
      job: "write",
      targets: [`doc:${id}`],
      attachments: [file],
      note: `Where: Design › ${doc?.title ?? id} (\`${file}\`).`,
    };
  }
  if (tab === "docs") {
    return {
      item: "area:game.docs",
      where: "Design",
      section: "game",
      job: "write",
      targets: [],
      attachments: [],
      note: "Where: Design (the game's design docs in `docs/`).",
    };
  }
  if (tab === "economy") {
    const view = ECONOMY_VIEWS[rest[0] ?? ""] ?? "Overview";
    return {
      item: "area:game.economy",
      where: `Economy › ${view}`,
      section: "economy",
      job: "balance",
      targets: [],
      attachments: [],
      note: `Where: Economy › ${view}. Change the economy data in \`.mosim/content/economy/\`, then say in one line what changes for the player.`,
    };
  }
  if (tab === "progression") {
    const open = rest[0];
    const curve = open && open !== "all" && open !== "unlocks" ? open : undefined;
    return {
      item: curve ? `curve:${curve}` : "area:game.progression",
      where: curve
        ? `Progression › ${curve}`
        : open === "unlocks"
          ? "Progression › Unlocks"
          : "Progression",
      section: "economy",
      job: "balance",
      targets: curve ? [`curve:${curve}`] : [],
      attachments: [],
      note: `Where: Progression${curve ? ` › curve \`${curve}\` (\`.mosim/content/economy/curves/${curve}.csv\`)` : open === "unlocks" ? " › Unlocks (`.mosim/content/economy/unlocks.json`)" : ""}. Change curves and unlocks, then say in one line what changes for the player.`,
    };
  }
  return roadmap();
}

function roadmap(): GameAsk {
  return {
    item: "area:game.roadmap",
    where: "Design",
    section: "game",
    job: "roadmap",
    targets: [],
    attachments: [],
    note: "Where: Design (the board). Phases and the release order are in `.mosim/roadmap.json`, each release in `.mosim/releases/<id>/release.md`.",
  };
}
