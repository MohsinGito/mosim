import type { Json, PatchOp, Take } from "@mosim/runtime";
import { useCallback, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { useConfigs, useProjectId } from "@/data/project";
import type { ConfigFile } from "@/generated/ConfigFile";
import type { Knob } from "@/generated/Knob";
import { useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { patchContent, type Session, sendLink } from "../link";
import { type Change, fullPath, sameValue } from "./model";
import type { Run } from "./SideBySide";

/** Configs tune Play's running game (one instance, one link session). */
export const SESSION = "game";

/** How long Play waits for the game's take before playing from the last scenario. */
const TAKE_WAIT_MS = 1500;

interface TuneState {
  /**
   * Values changed here and not saved yet, by full path. The running game shows them; the files
   * get them on Save. Reset (or leaving the tab, the Scenario, the knob) puts the game back.
   */
  local: Record<string, unknown>;
  lastScenario: string | null;
  /** Old and new side by side, while showing. */
  run: Run | null;
  taking: boolean;
  /** Every knob, or only the ones the open actor, scene or screen reads. */
  all: boolean;
  set: (patch: Partial<Omit<TuneState, "set">>) => void;
}

export const useTune = create<TuneState>()((set) => ({
  local: {},
  lastScenario: null,
  run: null,
  taking: false,
  all: false,
  set: (patch) => set(patch),
}));

/** Opens a knob in the Game view's Configs (from the dock, a task or a ref); `null` closes it. */
export function openKnob(path: string | null) {
  const { route, navigate } = useApp.getState();
  const { knob: _, ...rest } = route.area === "play" ? route.params : {};
  const view = path ? ["game"] : route.area === "play" ? route.path : ["game"];
  if (path) usePlay.getState().setSide("settings");
  if (path && !usePlay.getState().panels.hierarchy) usePlay.getState().togglePanel("hierarchy");
  navigate("play", view, path ? { ...rest, knob: path } : rest);
}

/** Groups knob values into one patch per file. */
function patchesOf(
  changes: readonly { file: string; knob: Knob; value: unknown }[],
): Record<string, PatchOp[]> {
  const out: Record<string, PatchOp[]> = {};
  for (const c of changes)
    out[c.file] = [
      ...(out[c.file] ?? []),
      { op: "replace", path: c.knob.pointer, value: c.value as Json },
    ];
  return out;
}

/**
 * Configs' working state over the topic: each knob's value now (unsaved changes show in the game
 * at once), what changed and isn't saved, and Save, Reset and compare.
 */
export function useTuning(session: Session | undefined) {
  const state = useConfigs();
  const projectId = useProjectId();
  const local = useTune((s) => s.local);
  const files = useMemo(() => state?.files ?? [], [state?.files]);
  const all = useMemo(() => files.flatMap((f) => f.knobs.map((k) => [f, k] as const)), [files]);
  const name = session?.id ?? SESSION;

  const currentOf = useCallback(
    (k: Knob) => {
      const p = fullPath(k);
      return p in local ? local[p] : k.value;
    },
    [local],
  );

  /** Knobs changed and not saved: the saved value and the one now. */
  const changes: (Change & { knob: Knob })[] = all.flatMap(([f, k]) => {
    const p = fullPath(k);
    return p in local && !sameValue(local[p], k.value)
      ? [{ knob: k, file: f.file, was: k.value, now: local[p] }]
      : [];
  });
  /** The saved value of each changed knob, by full path. */
  const was: Record<string, unknown> = Object.fromEntries(
    changes.map((c) => [fullPath(c.knob), c.was]),
  );

  const change = (f: ConfigFile | undefined, k: Knob, value: Json) => {
    if (!projectId || !f) return;
    const { local, set } = useTune.getState();
    set({ local: { ...local, [fullPath(k)]: value } });
    void sendLink(projectId, name, {
      type: "patch",
      file: f.file,
      ops: [{ op: "replace", path: k.pointer, value }],
    });
  };

  /** Writes the unsaved values to their files; false when that failed. */
  const save = async (): Promise<boolean> => {
    if (!projectId) return false;
    const patches = patchesOf(changes.map((c) => ({ ...c, value: c.now })));
    try {
      for (const [file, ops] of Object.entries(patches))
        await patchContent(
          projectId,
          file,
          ops,
          `Set ${changes.map((c) => c.knob.name).join(", ")}`,
        );
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
    return true;
  };

  const reset = () => {
    if (projectId) resetTuning(projectId, name, files);
  };

  return { state, files, all, currentOf, changes, was, change, save, reset };
}

/**
 * Drops unsaved values: the game goes back to the saved ones, and old and new side by side
 * closes (the game it paused plays on).
 */
export function resetTuning(projectId: string, session: string, files: readonly ConfigFile[]) {
  const { local, run, set } = useTune.getState();
  const back = files.flatMap((f) =>
    f.knobs
      .filter((k) => fullPath(k) in local)
      .map((k) => ({ file: f.file, knob: k, value: k.value })),
  );
  for (const [file, ops] of Object.entries(patchesOf(back)))
    void sendLink(projectId, session, { type: "patch", file, ops });
  if (Object.keys(local).length > 0) set({ local: {} });
  if (run) endCompare(projectId);
}

/** Closes old and new side by side; the game it paused plays on. */
export function endCompare(projectId: string) {
  if (!useTune.getState().run) return;
  useTune.getState().set({ run: null });
  void sendLink(projectId, SESSION, { type: "play" });
}

/** Drops unsaved values once the files have them (after Save). Called once, by Play. */
export function useSettleLocal(files: readonly ConfigFile[]) {
  useEffect(() => {
    const { local, set } = useTune.getState();
    const next = { ...local };
    let changed = false;
    for (const f of files)
      for (const k of f.knobs) {
        const p = fullPath(k);
        if (p in next && sameValue(next[p], k.value)) {
          delete next[p];
          changed = true;
        }
      }
    if (changed) set({ local: next });
  }, [files]);
}

/**
 * Old and new side by side: asks the game for its take (what the player did since the last
 * moment it jumped to), pauses it, and plays the take in two fresh copies. `where` are the
 * Scenarios that read the changed knobs, best first: when the take didn't start from one of them
 * (the game started from its own start, the title), both copies start from the best one instead.
 */
export async function sideBySide(
  projectId: string,
  changes: Change[],
  session: () => Session | undefined,
  where: readonly string[] = [],
) {
  const { set, lastScenario } = useTune.getState();
  if (changes.length === 0) return;
  set({ taking: true });
  const had = session()?.take?.at;
  // The game the knob shows in (the Scenarios tab runs its own).
  const name = session()?.id ?? SESSION;
  await sendLink(projectId, name, { type: "take" });
  let take: Take | undefined;
  for (const started = Date.now(); Date.now() - started < TAKE_WAIT_MS; ) {
    const t = session()?.take;
    if (t && t.at !== had) {
      const { at: _, ...rest } = t;
      take = rest;
      break;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  // No take (the game isn't linked): both start from the last moment with no inputs.
  take ??= { scenario: lastScenario, seed: 1, events: [], ms: 0 };
  const best = where[0];
  if (best && (!take.scenario || !where.includes(take.scenario)))
    take = { scenario: best, seed: 1, events: [], ms: 0 };
  if (!take.scenario) {
    set({ taking: false });
    toast.info("Nothing to compare yet", {
      description:
        "No scenario has shown this config yet. Play one where it matters (a chapter of the fight), then try again.",
    });
    return;
  }
  void sendLink(projectId, name, { type: "pause" });
  set({ taking: false, run: { id: Date.now(), take, changes } });
}
