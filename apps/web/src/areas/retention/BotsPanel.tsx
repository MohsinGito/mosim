import type { Analysis } from "@mosim/runtime/retention";
import { shareText } from "@mosim/runtime/retention";
import { useEffect, useState } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import type { BotPlan } from "@/generated/BotPlan";
import type { RetentionState } from "@/generated/RetentionState";
import { Badge, Button, Meter, NumberField } from "@/kit";
import { Bot, Square } from "@/kit/icons";
import { botPlan, runBots, stopBots } from "./data";
import { Panel } from "./Panel";

function duration(s: number): string {
  if (s < 90) return `about ${Math.max(1, Math.round(s))} s`;
  if (s < 5400) return `about ${Math.round(s / 60)} min`;
  return `about ${(s / 3600).toFixed(1)} h`;
}

/**
 * Bot runs (doc 22, R4): scripted bots play the real build headless, one per player type and seed,
 * through scenarios and drivers. They measure pass rates, minutes, dead ends and time to steps; the
 * model uses them where real plays don't measure a level. 0 tokens; the CPU time shows first.
 */
export function BotsPanel({ state, analysis }: { state: RetentionState; analysis: Analysis }) {
  const projectId = useProjectId() ?? "";
  const [seeds, setSeeds] = useState(2);
  const [plan, setPlan] = useState<BotPlan | null>(null);
  const { bots } = state;
  const running = bots.running;
  const levelsKey = state.files.levels.length;
  const playersKey = state.files.players.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh the plan when what it plays changes
  useEffect(() => {
    if (!projectId || running) return;
    void botPlan(projectId, seeds).then(setPlan);
  }, [projectId, seeds, running, bots.build, bots.runs.length, levelsKey, playersKey]);

  return (
    <Panel
      title="Bot runs"
      description="Scripted bots play the real build headless as each player type (mistakes, reaction time), through scenarios and drivers. They measure; they never guess. 0 tokens, CPU time only."
      actions={
        running ? (
          <Button size="sm" icon={Square} onClick={() => void stopBots(projectId)}>
            Stop
          </Button>
        ) : (
          <span className="flex items-center gap-2">
            <NumberField
              label="seeds"
              value={seeds}
              min={1}
              max={20}
              step={1}
              className="w-28"
              onCommit={(v) => setSeeds(Math.max(1, Math.round(v)))}
            />
            <Button
              size="sm"
              variant="primary"
              icon={Bot}
              disabled={!plan || !!plan.missing || plan.todo === 0}
              onClick={() => void runBots(projectId, seeds)}
            >
              Run bots
            </Button>
          </span>
        )
      }
    >
      <div className="grid gap-2 text-sm">
        {running ? (
          <div className="grid gap-1">
            <span className="text-muted">
              Playing {running.done} of {running.total} runs…
            </span>
            <Meter value={running.done} max={Math.max(1, running.total)} tone="accent" />
          </div>
        ) : plan?.missing ? (
          <span className="text-warn">{plan.missing}</span>
        ) : plan ? (
          <span className="text-muted">
            {plan.todo === 0
              ? `Every run is done on this build (${plan.cached}). Change the game and they run again.`
              : `${plan.todo} run${plan.todo === 1 ? "" : "s"} (${plan.types.join(", ")} × ${seeds} seed${seeds === 1 ? "" : "s"}, ${plan.levels} levels): ${duration(plan.estimateS)} of CPU time${plan.cached > 0 ? `, ${plan.cached} cached` : ""}.`}
          </span>
        ) : null}
        {bots.error && !running ? <span className="text-bad">Last run: {bots.error}</span> : null}
        {bots.older > 0 && bots.runs.length === 0 ? (
          <span className="text-faint">
            {bots.older} run{bots.older === 1 ? "" : "s"} from an older build are not used: run
            again.
          </span>
        ) : null}
        {analysis.bots.length > 0 ? (
          <div className="grid gap-1">
            {analysis.bots.map((b) => (
              <div
                key={b.id}
                className="grid grid-cols-[minmax(8rem,1fr)_auto] items-center gap-3 text-sm"
              >
                <span className="truncate">{b.label}</span>
                <span className="flex flex-wrap justify-end gap-1.5 text-muted tabular-nums">
                  {b.notMeasured ? (
                    <Badge tone="warn">not measured: {b.notMeasured}</Badge>
                  ) : (
                    <>
                      <span>
                        {b.passes} of {b.attempts} passed · {shareText(b.pass)}
                      </span>
                      {b.minutes !== null ? <span>· {b.minutes.toFixed(1)} min</span> : null}
                      {b.deadEnds > 0 ? (
                        <Badge tone="bad">
                          {b.deadEnds} dead end{b.deadEnds === 1 ? "" : "s"}
                        </Badge>
                      ) : null}
                      {b.timeouts > 0 ? <Badge tone="warn">{b.timeouts} never ended</Badge> : null}
                      {!b.scenario ? <Badge>no scenario</Badge> : null}
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        ) : null}
        {bots.runs.length > 0 ? <StepTimes state={state} /> : null}
      </div>
    </Panel>
  );
}

/** Median time bots took to reach each step and the first reward. */
function StepTimes({ state }: { state: RetentionState }) {
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length === 0 ? null : (s[Math.floor(s.length / 2)] as number);
  };
  const steps = state.files.steps.flatMap((row) => {
    const r = row as { id?: unknown; says?: unknown };
    if (typeof r.id !== "string") return [];
    const id = r.id;
    const ms = median(state.bots.runs.flatMap((run) => run.steps[id] ?? []));
    return [{ id, label: typeof r.says === "string" ? r.says : id, ms }];
  });
  const reward = median(state.bots.runs.flatMap((r) => r.firstRewardMs ?? []));
  const sec = (ms: number | null) => (ms === null ? "not reached" : `${Math.round(ms / 1000)} s`);
  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {steps.map((s) => (
        <span key={s.id} {...dragRef(`step:${s.id}`, s.label)}>
          <Badge title={s.id}>
            {s.label}: {sec(s.ms)}
          </Badge>
        </span>
      ))}
      <Badge>First reward: {reward === null ? "not measured" : sec(reward)}</Badge>
    </div>
  );
}
