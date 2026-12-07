import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useDock } from "@/dock/store";
import { useApp } from "@/stores/app";

/**
 * What the Scenario inspector has opened inside the Scenario: nothing (the Scenario itself),
 * `moment:<id>` (its effects) or `effect:<moment>:<index>` (one effect's controls).
 */
interface PickState {
  pick: string | null;
  setPick: (pick: string | null) => void;
}

export const useScenarioPick = create<PickState>()((set) => ({
  pick: null,
  setPick: (pick) => set({ pick }),
}));

export type Inputs = Record<string, unknown>;

/** What the user set for each Scenario file to start with ("Start with"), kept between visits. */
interface InputsState {
  /** By Scenario file (its chapters share them). */
  values: Record<string, Inputs>;
  set: (file: string, key: string, value: unknown) => void;
  reset: (file: string) => void;
}

export const useScenarioInputs = create<InputsState>()(
  persist(
    (set) => ({
      values: {},
      set: (file, key, value) =>
        set((s) => ({ values: { ...s.values, [file]: { ...s.values[file], [key]: value } } })),
      reset: (file) =>
        set((s) => {
          const { [file]: _, ...rest } = s.values;
          return { values: rest };
        }),
    }),
    { name: "mosim.scenario-inputs" },
  ),
);

/** What the user set for Scenario file `file`, when anything. */
export function inputsOf(file: string | undefined): Inputs | undefined {
  const v = file ? useScenarioInputs.getState().values[file] : undefined;
  return v && Object.keys(v).length > 0 ? v : undefined;
}

/**
 * Opens the agent's terminal with `ref` (`scenario:boss`) typed at its prompt, not sent: the user
 * says what to do.
 */
export function referAgent(ref: string) {
  useDock.getState().setTypeAt(`@${ref} `);
  useApp.getState().toggleDock(true);
}

/** Puts `text` in the dock and opens it, for the user to send. */
export function askAgent(text: string) {
  useDock.getState().setDraft(text);
  useApp.getState().toggleDock(true);
}
