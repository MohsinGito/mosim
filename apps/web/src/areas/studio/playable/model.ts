import type { PackedFile } from "@/generated/PackedFile";
import type { PlayableDoc } from "@/generated/PlayableDoc";
import type { PlayKnob } from "@/generated/PlayKnob";
import type { PlayStep } from "@/generated/PlayStep";
import type { PlayStepKind } from "@/generated/PlayStepKind";

/*
 * The playable editor's changes to a playable's document (plan `studio-content`, Phase 6): pure,
 * so the editor keeps one copy, sends it to the live view at once and saves it.
 */

export const STEP_NAMES: Record<PlayStepKind, string> = {
  intro: "Intro",
  play: "Play",
  moment: "Moment",
  end: "End card",
};

/** The line under a step's name: what it's set to. */
export function stepLine(s: PlayStep): string {
  if (s.note) return s.note;
  const parts = [
    s.kind === "play" ? s.level : null,
    s.seconds ? `${Math.round(s.seconds)}s` : null,
    s.difficulty ?? null,
    s.text ? `“${s.text}”` : null,
    s.hint ? "hand" : null,
    s.picture ? "picture" : null,
  ].filter(Boolean);
  return parts.join(" · ") || "Not set";
}

/** A step with a free id after `after` (else at the end). */
export function addStep(doc: PlayableDoc, kind: PlayStepKind, after?: string): PlayableDoc {
  let n = 1;
  while (doc.steps.some((s) => s.id === `${kind}${n === 1 ? "" : `-${n}`}`)) n++;
  const step: PlayStep = {
    id: `${kind}${n === 1 ? "" : `-${n}`}`,
    kind,
    name: STEP_NAMES[kind],
    note: "",
    hint: false,
    knobs: [],
    ...(kind === "play" ? { seconds: 20, difficulty: "easy", ends: "time-or-fail" } : {}),
    ...(kind === "moment" ? { seconds: 3 } : {}),
  };
  const at = after ? doc.steps.findIndex((s) => s.id === after) + 1 : doc.steps.length;
  const steps = [...doc.steps];
  steps.splice(at > 0 ? at : steps.length, 0, step);
  return { ...doc, steps };
}

/** Takes a step out; steps that went to it go to the next one. */
export function removeStep(doc: PlayableDoc, id: string): PlayableDoc {
  if (doc.steps.length <= 1) return doc;
  return {
    ...doc,
    steps: doc.steps
      .filter((s) => s.id !== id)
      .map((s) => {
        if (s.next !== id) return s;
        const { next: _, ...rest } = s;
        return rest;
      }),
  };
}

/** Moves a step one place earlier (`-1`) or later (`1`). */
export function moveStep(doc: PlayableDoc, id: string, by: -1 | 1): PlayableDoc {
  const i = doc.steps.findIndex((s) => s.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= doc.steps.length) return doc;
  const steps = [...doc.steps];
  const [s] = steps.splice(i, 1);
  if (s) steps.splice(j, 0, s);
  return { ...doc, steps };
}

/** A change to a step; a value of `undefined` takes the setting out. */
export type StepPatch = { [K in keyof PlayStep]?: PlayStep[K] | undefined };

export function patchStep(doc: PlayableDoc, id: string, patch: StepPatch): PlayableDoc {
  return {
    ...doc,
    steps: doc.steps.map((s) => {
      if (s.id !== id) return s;
      const out: Record<string, unknown> = { ...s, ...patch };
      for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
      return out as PlayStep;
    }),
  };
}

/** The store links with one set (or taken out when empty). */
export function withStore(doc: PlayableDoc, key: "ios" | "android", link: string): PlayableDoc {
  const store = { ...doc.store };
  if (link.trim()) store[key] = link.trim();
  else delete store[key];
  return { ...doc, store };
}

/** Where a setting is: a step's, a thing's or the whole ad's. */
export type KnobScope = { step: string } | { thing: string } | "ad";

const setIn = (list: readonly PlayKnob[], id: string, value: PlayKnob["value"]) =>
  list.map((k) => (k.id === id ? { ...k, value } : k));

export function setKnob(
  doc: PlayableDoc,
  scope: KnobScope,
  id: string,
  value: PlayKnob["value"],
): PlayableDoc {
  if (scope === "ad") return { ...doc, knobs: setIn(doc.knobs, id, value) };
  if ("step" in scope)
    return {
      ...doc,
      steps: doc.steps.map((s) =>
        s.id === scope.step ? { ...s, knobs: setIn(s.knobs, id, value) } : s,
      ),
    };
  return {
    ...doc,
    things: doc.things.map((t) =>
      t.id === scope.thing ? { ...t, knobs: setIn(t.knobs, id, value) } : t,
    ),
  };
}

/** How a network's last packed file did: fits, too big (or another rule broken), or not packed. */
export function networkState(file: PackedFile | undefined): "ok" | "bad" | "none" {
  if (!file) return "none";
  return file.checks.every((c) => c.ok) ? "ok" : "bad";
}

/** The first broken rule's short words ("too big", "loads from the internet"). */
export function networkProblem(file: PackedFile | undefined): string | undefined {
  const bad = file?.checks.find((c) => !c.ok);
  if (!bad) return undefined;
  if (bad.label.startsWith("File ")) return "too big";
  if (bad.label.includes("files")) return "too many files";
  return "uses the internet";
}

/** `2.1 MB`, `340 KB`. */
export function mb(bytes: number): string {
  return bytes >= 100 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${bytes ? Math.max(1, Math.round(bytes / 1024)) : 0} KB`;
}

/** The task "Shrink to fit" sends: the measured file and the limit it must get under. */
export function shrinkTask(id: string, file: PackedFile, max: number, network: string): string {
  const p = file.parts;
  return [
    `Make the playable in .mosim/studio/${id}/ small enough for ${network}: it is ${mb(file.bytes)} and the most ${network} takes is ${mb(max)}.`,
    `Measured inside it: pictures ${mb(p.pictures)}, sound ${mb(p.sound)}, video ${mb(p.video)}, fonts ${mb(p.fonts)}, code ${mb(p.code)}.`,
    `Keep how it plays and looks. Check with \`mosim playable pack ${id}\`.`,
  ].join("\n");
}
