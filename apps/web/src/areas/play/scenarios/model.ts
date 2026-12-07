import type { ConfigFile } from "@/generated/ConfigFile";
import type { Knob } from "@/generated/Knob";
import type { Scenario } from "@/generated/Scenario";
import type { ScenarioTrace } from "@/generated/ScenarioTrace";
import { isCell } from "../configs/model";

/** Where a Scenario shows, by its top folder: `feel/`, `gameplay/`, else a screen. */
export type ScenarioKind = "screens" | "feel" | "gameplay";

export function scenarioKind(s: Scenario): ScenarioKind {
  const top = s.group?.split("/")[0];
  return top === "feel" || top === "gameplay" ? top : "screens";
}

/** Its folders inside where it shows: `gameplay/fights` → `["fights"]`, `store` → `["store"]`. */
export function scenarioDirs(s: Scenario): string[] {
  const d = s.group ? s.group.split("/") : [];
  return d[0] === "feel" || d[0] === "gameplay" || d[0] === "screens" ? d.slice(1) : d;
}

export type ScenarioFilter = "all" | ScenarioKind;

export interface ScenarioGroup {
  name: string;
  items: Scenario[];
}

/** A Scenario's name for people: its `name`, else its id. */
export function scenarioName(s: Pick<Scenario, "id" | "name">): string {
  return s.name ?? s.id;
}

/**
 * The cards Play's Scenarios tab shows: one per Scenario file (its chapters are in the
 * inspector), filtered by kind and words (a chapter's name finds its Scenario), grouped by the
 * first folder inside where each shows (`gameplay/fights/boss` → "fights"), groups and items by
 * name.
 */
export function groupScenarios(
  list: readonly Scenario[],
  filter: ScenarioFilter,
  query: string,
): ScenarioGroup[] {
  const q = query.trim().toLowerCase();
  const hit = (s: Scenario) =>
    s.id.toLowerCase().includes(q) || (s.name ?? "").toLowerCase().includes(q);
  const groups = new Map<string, Scenario[]>();
  for (const s of list) {
    if (s.chapterOf) continue;
    if (filter !== "all" && scenarioKind(s) !== filter) continue;
    if (q && !hit(s) && !chaptersOf(list, s.id).some(hit)) continue;
    const kind = scenarioKind(s);
    const name =
      scenarioDirs(s)[0] ??
      (kind === "gameplay" ? "Gameplay" : kind === "feel" ? "Feel" : "Screens");
    groups.set(name, [...(groups.get(name) ?? []), s]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, items]) => ({
      name,
      items: items.sort((a, b) => scenarioName(a).localeCompare(scenarioName(b))),
    }));
}

/** Scenario `id`'s chapters, in the order its file lists them. */
export function chaptersOf(list: readonly Scenario[], id: string): Scenario[] {
  return list.filter((s) => s.chapterOf === id);
}

/** The knobs that name Scenario `id` as where they show (`see`), in the order the files list them. */
export function knobsUsed(files: readonly ConfigFile[], id: string | undefined): Knob[] {
  if (!id) return [];
  return files.flatMap((f) => f.knobs.filter((k) => !isCell(k) && k.see === id));
}

/**
 * Where old and new values of `knobs` show: the Scenarios they name (`see`), the one most of them
 * name first.
 */
export function scenariosFor(
  list: readonly Scenario[],
  knobs: readonly Pick<Knob, "see">[],
): Scenario[] {
  const named = (s: Scenario) => knobs.filter((k) => k.see === s.id).length;
  return list
    .map((s) => ({ s, n: named(s) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((x) => x.s);
}

/** The Scenario `knob` names as where it shows (`see`), when it exists. */
export function scenarioOf(
  list: readonly Scenario[],
  knob: Pick<Knob, "see"> | undefined,
): Scenario | undefined {
  return knob?.see ? list.find((s) => s.id === knob.see) : undefined;
}

/** Its own short note: the `start` steps it named ("Level 1 · Full health"). */
export function noteOf(trace: ScenarioTrace | undefined): string | undefined {
  const start = (trace?.steps ?? []).filter((s) => s.kind === "start");
  return start.length > 0 ? start.map((s) => s.label).join(" · ") : undefined;
}
