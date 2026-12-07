/**
 * What a Scenario does while it runs (doc 29, dev only): the moments it plays and the steps the
 * Scenario names (`mosim.step("do", "Walk right")`). Noted by the game itself. (Which configs show in
 * a Scenario is the config's own `see`.) The dev link sends each finished trace to Mosim.
 */

export type StepKind = "start" | "do" | "moment";

export interface TraceStep {
  kind: StepKind;
  label: string;
  details?: string[];
}

export interface ScenarioTrace {
  id: string;
  /** Moments played, in order of first play. */
  moments: string[];
  steps: TraceStep[];
}

/** Most entries of each list one trace keeps. */
const MAX = 400;
/** How long a trace keeps noting after the Scenario's `run` settles (the moment it set up plays). */
export const TRACE_TAIL_MS = 1500;

interface Open {
  id: string;
  run: number;
  moments: Set<string>;
  steps: TraceStep[];
}

let open: Open | undefined;
let runs = 0;
const listeners = new Set<(t: ScenarioTrace) => void>();

export const trace = {
  /** Starts noting for Scenario `id` (ends any trace still open). Returns its run number. */
  begin(id: string): number {
    open = { id, run: ++runs, moments: new Set(), steps: [] };
    return open.run;
  },
  /** Ends run `run` (when still the open one) and hands the trace to the listeners. */
  end(run: number): ScenarioTrace | undefined {
    if (!open || open.run !== run) return undefined;
    const t: ScenarioTrace = {
      id: open.id,
      moments: [...open.moments],
      steps: open.steps,
    };
    open = undefined;
    for (const fn of listeners) fn(t);
    return t;
  },
  /** True while a Scenario runs. */
  get active(): boolean {
    return open !== undefined;
  },
  moment(id: string): void {
    if (open && open.moments.size < MAX) open.moments.add(id);
  },
  step(kind: StepKind, label: string, details: string[] = []): void {
    if (!open || open.steps.length >= 40) return;
    open.steps.push(details.length > 0 ? { kind, label, details } : { kind, label });
  },
  /** Called with every finished trace. Returns how to stop. */
  onTrace(fn: (t: ScenarioTrace) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
