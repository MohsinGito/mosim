import {
  type Analysis,
  analyze,
  type CalibrationProposal,
  type Overrides,
  type RetentionInput,
  type Row,
} from "@mosim/runtime/retention";
import { useDeferredValue, useMemo } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { askMosim } from "@/dock/ask";
import type { RetentionFiles } from "@/generated/RetentionFiles";
import type { RetentionState } from "@/generated/RetentionState";
import type { TestAction } from "@/generated/TestAction";
import type { Job } from "../shared/JobDialog";

export const SCHEMA = "https://mosim.dev/schema/retention.json";
export const PLAYER_SCHEMA = "https://mosim.dev/schema/retention-player.json";

/** The tab's state as the retention core reads it. */
export function inputOf(
  state: RetentionState,
  files: RetentionFiles = state.files,
): RetentionInput {
  return {
    files: {
      steps: files.steps as Row[],
      levels: files.levels as Row[],
      sets: files.sets as Row[],
      players: files.players as Row[],
    },
    traces: state.traces.map((t) => ({ ...t, at: t.at ?? null })),
    bots: state.bots.runs.map((r) => ({ ...r, firstRewardMs: r.firstRewardMs ?? null })),
    calibrated: state.calibrated?.current ? { players: state.calibrated.players } : null,
  };
}

/** Whose plays to measure: real players, your dev plays, or the default (real when any). */
export type Origin = "real" | "dev" | undefined;

/**
 * The funnel, simulation and leaks for the current files and plays. Recomputed when they change
 * (deferred, so typing in a field never waits for it); 0 tokens.
 */
export function useAnalysis(
  state: RetentionState | undefined,
  set: string | undefined,
  overrides?: Overrides,
  origin?: Origin,
): Analysis | undefined {
  const deferred = useDeferredValue(state);
  const deferredOverrides = useDeferredValue(overrides);
  return useMemo(() => {
    if (!deferred) return undefined;
    return analyze(
      { ...inputOf(deferred), ...(origin ? { origin } : {}) },
      {
        now: Date.now(),
        ...(set ? { set } : {}),
        ...(deferredOverrides ? { overrides: deferredOverrides } : {}),
      },
    );
  }, [deferred, set, deferredOverrides, origin]);
}

async function call<T>(p: Promise<T>, ok?: string): Promise<T | null> {
  try {
    const out = await p;
    if (ok) toast.success(ok);
    return out;
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}

type Op = { op: "add" | "replace" | "remove"; path: string; value?: unknown };

/** Two decimals: a 0.05 step never writes `0.30000000000000004`. */
export const round2 = (v: number) => Math.round(v * 100) / 100;

/** A live edit to one retention file (undo per file, like every content edit). */
export function patch(project: string, file: string, ops: Op[], label: string) {
  return call(rpc("content.patch", { project, file, ops: ops as never, label }));
}

/** Sets one number of a player type (`players/<id>.json`). */
export function setPlayerField(project: string, id: string, field: string, value: unknown) {
  return patch(
    project,
    `retention/players/${id}.json`,
    [{ op: "add", path: `/${field}`, value }],
    `Change ${id} ${field}`,
  );
}

/** Sets one field of a row in `steps.json`, `levels.json` or `sets.json`. */
export function setRowField(
  project: string,
  list: "steps" | "levels" | "sets",
  index: number,
  path: string[],
  value: unknown,
) {
  const pointer = `/${list}/${index}/${path.map((k) => k.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
  return patch(
    project,
    `retention/${list}.json`,
    [{ op: "add", path: pointer, value }],
    `Change ${list} ${path.join(".")}`,
  );
}

/** Adds a row, creating the file when it doesn't exist yet. */
export function addRow(
  project: string,
  files: RetentionFiles,
  list: "steps" | "levels" | "sets",
  row: Row,
) {
  const exists = files[list].length > 0;
  const ops: Op[] = exists
    ? [{ op: "add", path: `/${list}/-`, value: row }]
    : [
        { op: "add", path: "/$schema", value: SCHEMA },
        { op: "add", path: `/${list}`, value: [row] },
      ];
  return patch(project, `retention/${list}.json`, ops, `Add ${String(row.id ?? list)}`);
}

export function removeRow(project: string, list: "steps" | "levels" | "sets", index: number) {
  return patch(
    project,
    `retention/${list}.json`,
    [{ op: "remove", path: `/${list}/${index}` }],
    `Remove ${list} row`,
  );
}

/**
 * Three plain player types to start from (doc 22, Players): numbers the user edits, not a verdict
 * on their game. Nothing here is measured; the tab says so.
 */
export const STARTERS: Row[] = [
  {
    id: "casual",
    name: "Casual",
    says: "Plays a few minutes most days. Comes back if the last session went somewhere.",
    skill: 0.45,
    learns: 0.05,
    patience: 3,
    sessionMinutes: 8,
    boredom: 0.3,
    returnDrive: 0.5,
  },
  {
    id: "impatient",
    name: "Impatient",
    says: "Plays on the bus. Leaves after a couple of fails.",
    skill: 0.3,
    learns: 0.1,
    patience: 2,
    sessionMinutes: 4,
    boredom: 0.6,
    returnDrive: 0.3,
  },
  {
    id: "grinder",
    name: "Grinder",
    says: "Plays long sessions and retries until it works.",
    skill: 0.6,
    learns: 0.05,
    patience: 8,
    sessionMinutes: 30,
    boredom: 0.1,
    returnDrive: 0.7,
  },
];

/** Writes the three starter types and a set mixing them (files the user keeps or edits). */
export async function addStarters(project: string, files: RetentionFiles) {
  const have = new Set(files.players.map((p) => (p as Row).id));
  for (const { id, ...rest } of STARTERS) {
    if (have.has(id)) continue;
    await patch(
      project,
      `retention/players/${String(id)}.json`,
      [
        { op: "add", path: "/$schema", value: PLAYER_SCHEMA },
        ...Object.entries(rest).map(([k, v]) => ({ op: "add" as const, path: `/${k}`, value: v })),
      ],
      `Add player type ${String(id)}`,
    );
  }
  if (files.sets.length === 0)
    await addRow(project, files, "sets", {
      id: "launch",
      name: "Launch",
      mix: { casual: 0.5, impatient: 0.3, grinder: 0.2 },
    });
}

/** Play as a new player from the next page load, in every running game. */
export function newPlayer(project: string) {
  return call(
    rpc("link.send", { project, message: { type: "retention-new-player" } as never }),
    "The next page load plays as a new player",
  );
}

export function clearPlays(project: string, what: "plays" | "real" | "strips" = "plays") {
  const done = { plays: "Plays cleared", real: "Real players cleared", strips: "Strips cleared" };
  return call(rpc("retention.clear", { project, what }), done[what]);
}

/** What a bot run would play and its CPU time (nothing starts). */
export function botPlan(project: string, seeds?: number) {
  return call(rpc("retention.bots", { project, dryRun: true, ...(seeds ? { seeds } : {}) }));
}

/** Starts bot runs on the headless runner (0 tokens, CPU time). */
export function runBots(project: string, seeds?: number) {
  return call(rpc("retention.bots", { project, ...(seeds ? { seeds } : {}) }));
}

export function stopBots(project: string) {
  return call(rpc("retention.bots", { project, stop: true }), "Bots stop after this batch");
}

/** Reads real players' new events through the game's `retention.events` adapter. */
export function pullReal(project: string) {
  return call(rpc("retention.pull", { project }));
}

/** Writes a kept calibration into the files, then marks them calibrated. */
export async function keepCalibration(
  project: string,
  proposal: CalibrationProposal,
  files: RetentionFiles,
) {
  for (const t of proposal.types) {
    if (t.changes.length === 0) continue;
    await patch(
      project,
      `retention/players/${t.id}.json`,
      t.changes.map((c) => ({ op: "add" as const, path: `/${c.field}`, value: c.to })),
      `Calibrate ${t.id}`,
    );
  }
  const levels = files.levels as Row[];
  const ops: Op[] = proposal.levels.flatMap((l) => {
    const i = levels.findIndex((r) => r.id === l.id);
    return i >= 0 ? [{ op: "add" as const, path: `/levels/${i}/difficulty`, value: l.to }] : [];
  });
  if (ops.length > 0) await patch(project, "retention/levels.json", ops, "Calibrate levels");
  return call(
    rpc("retention.calibrate", { project, players: proposal.players }),
    `Calibrated on ${proposal.players} players`,
  );
}

/** Starts, stops, applies or removes a split test. */
export function splitTest(project: string, test: TestAction, ok?: string) {
  return call(rpc("retention.test", { project, test }), ok);
}

export function setMode(project: string, mode: string, budget?: number) {
  return call(
    rpc("retention.mode", { project, mode, ...(budget !== undefined ? { budget } : {}) }),
  );
}

interface Baseline {
  project: string;
  /** When the job opened: the retention session that changes things starts after this. */
  since: number;
  title: string;
  files: RetentionFiles;
}

/** The retention files as they were when an agent job opened, for the before/after card. */
export const useBaseline = create<{
  baseline: Baseline | null;
  take: (b: Baseline) => void;
  clear: () => void;
}>((set) => ({
  baseline: null,
  take: (baseline) => set({ baseline }),
  clear: () => set({ baseline: null }),
}));

/** Opens a retention agent job in Ask Mosim, remembering the files for the before/after card. */
export function useRetentionJob(state: RetentionState | undefined) {
  const projectId = useProjectId();
  const take = useBaseline((s) => s.take);
  return (job: Omit<Job, "section">) => {
    if (state && projectId) {
      take({ project: projectId, since: Date.now(), title: job.title, files: state.files });
    }
    askMosim({ section: "retention", ...job });
  };
}
