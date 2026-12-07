import { topics, useProjectId } from "@/data/project";
import { useTopic } from "@/data/topics";
import type { Scenario } from "@/generated/Scenario";
import type { ScenariosState } from "@/generated/ScenariosState";
import type { Tone } from "@/kit/Status";
import { fileUrl } from "@/lib/core";

const _PLAY: Record<Scenario["play"], { label: string; tone: Tone }> = {
  works: { label: "works", tone: "ok" },
  broken: { label: "broken", tone: "bad" },
  "looks-different": { label: "looks different", tone: "warn" },
  "not-checked": { label: "not checked", tone: "neutral" },
};

const withQuery = (url: string, q: string) => `${url}${url.includes("?") ? "&" : "?"}${q}`;

/** The game's Scenarios topic. */
export function useScenariosState(): ScenariosState | undefined {
  const projectId = useProjectId();
  return useTopic<ScenariosState>(projectId ? topics.part(projectId, "scenarios") : null);
}

/** A Scenario's picture URL (cache-busted by its last check), when it has one. */
export function scenarioPicture(projectId: string, s: Scenario | undefined): string | undefined {
  if (!s?.picture) return undefined;
  return withQuery(fileUrl(projectId, s.picture), `t=${s.pictureAt ?? 0}`);
}

/** What to ask the agent for a broken Scenario: what Mosim found, where. */
export function fixPrompt(s: Scenario): string {
  const lines = [
    ...s.problems.map((p) => `${p.path}${p.line ? `:${p.line}` : ""}: ${p.message}`),
    ...s.playProblems,
  ];
  return `The Scenario "${s.name ?? s.id}" (${s.path}) is broken. Make it work again:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

export { type ScenarioKind, scenarioDirs, scenarioKind } from "./scenarios/model";
