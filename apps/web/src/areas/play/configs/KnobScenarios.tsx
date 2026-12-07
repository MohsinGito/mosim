import { useMemo } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import { runJob } from "@/dock/ask";
import type { Knob } from "@/generated/Knob";
import { Button, Dot } from "@/kit";
import { AlertTriangle, Play, Wand2 } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { usePlay } from "@/stores/play";
import { type Session, sendLink } from "../link";
import { scenarioPicture, useScenariosState } from "../ScenarioTiles";
import { scenarioKind, scenarioName, scenarioOf } from "../scenarios/model";
import { scenarioTone } from "../scenarios/ScenarioList";
import { inputsOf } from "../scenarios/store";
import { fullPath } from "./model";
import { SESSION, useTune, useTuning } from "./store";

const KIND = { gameplay: "Gameplay", screens: "Screens", feel: "Feel" } as const;

/**
 * The agent job that gives a knob a Scenario: what the knob is, what's wrong with its link, and
 * the one line that links it.
 */
function showJob(knob: Knob) {
  const lines = [
    knob.see
      ? `The config "${knob.name}" (${fullPath(knob)}) names the Scenario "${knob.see}", which doesn't exist.`
      : `The config "${knob.name}" (${fullPath(knob)}) names no Scenario, so the user can't see what changing it does.`,
    knob.says ? `What it does: ${knob.says}` : "",
    knob.low && knob.high ? `Low feels ${knob.low}; high feels ${knob.high}.` : "",
    "Reuse a Scenario (or chapter) that already plays the moment it shapes, or make one that sets up right before it and plays it.",
    `Then link it with "see": "<scenario id>" on this knob in ${knob.config}.tuning.json (or once at the top of the file, when the whole file shows there).`,
    "`mosim config list` shows every config and the Scenario it names.",
  ];
  return {
    section: "config",
    job: "show",
    title: `Show ${knob.name}`,
    task: lines.filter(Boolean).join("\n"),
    targets: [`config:${fullPath(knob)}`],
  };
}

/**
 * Where the open knob shows (doc 18 · 29), in its inspector: the Scenario its `see` names.
 * Clicking it plays it; once the knob changed, it plays old and new side by
 * side from it.
 */
export function KnobScenarios({
  knob,
  session,
}: {
  knob: Knob | undefined;
  session: Session | undefined;
}) {
  const projectId = useProjectId();
  const state = useScenariosState();
  const { changes } = useTuning(session);
  const last = useTune((s) => s.lastScenario);
  const set = useTune((s) => s.set);
  const list = useMemo(() => {
    const s = scenarioOf(state?.scenarios ?? [], knob);
    return s ? [s] : [];
  }, [state?.scenarios, knob]);

  const open = (id: string) => {
    if (!projectId) return;
    if (changes.length > 0) {
      void sendLink(projectId, session?.id ?? SESSION, { type: "pause" });
      set({
        lastScenario: id,
        run: { id: Date.now(), take: { scenario: id, seed: 1, events: [], ms: 0 }, changes },
      });
      return;
    }
    set({ run: null, lastScenario: id });
    usePlay.getState().setPlaying(true);
    const inputs = inputsOf(list.find((s) => s.id === id)?.path);
    void sendLink(projectId, session?.id ?? SESSION, {
      type: "scenario",
      id,
      ...(inputs ? { inputs } : {}),
    });
  };

  if (list.length === 0)
    return (
      <div className="grid gap-2">
        <p className="flex gap-1.5 text-xs text-faint">
          <AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0 text-warn" />
          {knob?.see
            ? `It names the scenario "${knob.see}", which doesn't exist.`
            : "No scenario shows this config yet, so a change here may be hard to see."}
        </p>
        {knob ? (
          <Button
            size="sm"
            variant="ghost"
            icon={Wand2}
            className="justify-self-start text-iris"
            onClick={() => void runJob(showJob(knob))}
          >
            Make a scenario for it
          </Button>
        ) : null}
      </div>
    );
  return (
    <div className="grid gap-1.5">
      {list.map((s) => {
        const pic = projectId ? scenarioPicture(projectId, s) : undefined;
        return (
          <button
            key={s.id}
            type="button"
            {...dragRef(`scenario:${s.id}`, scenarioName(s))}
            onClick={() => open(s.id)}
            title={
              changes.length > 0 ? "Play old and new side by side from here" : "Play from here"
            }
            className={cn(
              "flex items-center gap-2.5 rounded-[var(--radius-card)] border border-line bg-surface p-1.5 text-left hover:border-line-2",
              s.id === last && "border-accent/40 bg-selected",
            )}
          >
            <span className="h-8 w-12 shrink-0 overflow-hidden rounded-[var(--radius-small)] bg-surface-3">
              {pic ? <img src={pic} alt="" className="size-full object-cover" /> : null}
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-sm font-medium text-fg">{scenarioName(s)}</span>
              <span className="flex items-center gap-1.5 text-2xs text-faint">
                <Dot tone={scenarioTone(s)} />
                {KIND[scenarioKind(s)]} ·{" "}
                {s.play === "not-checked" ? "not checked" : s.play.replace("-", " ")}
              </span>
            </span>
            <Play aria-hidden className="size-3.5 shrink-0 text-faint" />
          </button>
        );
      })}
    </div>
  );
}
