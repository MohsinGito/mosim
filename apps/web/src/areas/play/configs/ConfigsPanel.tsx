import { type ReactNode, useMemo } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useDock } from "@/dock/store";
import type { ConfigFile } from "@/generated/ConfigFile";
import { Button, PanelHead, Skeleton } from "@/kit";
import { Wand2 } from "@/kit/icons";
import { useNewIds } from "@/news";
import { AREA_IDS, type AreaId, useApp } from "@/stores/app";
import type { Session } from "../link";
import { useScenariosState } from "../ScenarioTiles";
import { scenarioOf } from "../scenarios/model";
import { KnobList } from "./KnobList";
import { formatValue, fullPath } from "./model";
import { type Scope, scopedFiles, useScopeKnobs } from "./scope";
import { openKnob, useTune, useTuning } from "./store";

/**
 * Configs, a tab on Play's left side (doc 18): the knobs the open actor, scene or screen reads
 * (or every knob) as a property grid you change in place, and the unsaved changes'
 * Save and Reset in the inspector's foot. Changes show in the game at once and stay unsaved until
 * Save. The picked knob opens in the inspector.
 */
export function ConfigsPanel({
  tabs,
  scope,
  session,
  selected,
}: {
  /** Play's left side tabs, in this panel's head. */
  tabs: ReactNode;
  scope: Scope | undefined;
  session: Session | undefined;
  /** The open knob's full path. */
  selected: string | undefined;
}) {
  const projectId = useProjectId();
  const { state, files, currentOf, changes, was, change } = useTuning(session);
  const scenarioList = useScenariosState()?.scenarios;
  // Knobs that name no Scenario that exists: a warning on their row (once the Scenarios loaded).
  const unseen = useMemo(
    () =>
      new Set(
        scenarioList
          ? files
              .flatMap((f) => f.knobs)
              .filter((k) => !scenarioOf(scenarioList, k))
              .map(fullPath)
          : [],
      ),
    [scenarioList, files],
  );
  // What's new this visit shows on top, whatever is open.
  const newIds = useNewIds("knob");
  const news = useMemo(
    () =>
      files.flatMap((f) =>
        f.knobs.filter((k) => newIds.has(fullPath(k))).map((k) => [f, k] as const),
      ),
    [files, newIds],
  );
  const showAll = useTune((s) => s.all);
  const set = useTune((s) => s.set);
  const navigate = useApp((s) => s.navigate);
  const toggleDock = useApp((s) => s.toggleDock);
  const setDraft = useDock((s) => s.setDraft);
  const inScope = useScopeKnobs(projectId, scope, files);
  const all = showAll || !scope;
  const shown = all ? files : inScope ? scopedFiles(files, inScope) : [];

  const ask = (draft: string) => {
    setDraft(draft);
    toggleDock(true);
  };

  const preset = async (f: ConfigFile, name: string) => {
    if (!projectId) return;
    const p = f.presets.find((x) => x.name === name);
    const lines = Object.entries(p?.values ?? {})
      .map(([path, v]) => {
        const k = f.knobs.find((x) => x.path === path);
        return `${k?.name ?? path}: ${formatValue(k?.value, k)} → ${formatValue(v, k)}`;
      })
      .slice(0, 6);
    try {
      await rpc("config.preset", { project: projectId, config: f.id, name });
      toast.success(`${f.name}: ${name}`, { description: lines.join("\n") });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const openRoute = (r: string) => {
    const [area, ...path] = r.split("/");
    if (area && AREA_IDS.includes(area as AreaId)) navigate(area as AreaId, path);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHead className="pl-1.5">{tabs}</PanelHead>
      {!state || (!all && inScope === null) ? (
        <Skeleton lines={4} className="p-3" />
      ) : files.length === 0 ? (
        <Empty
          line="No knobs yet. Ask the agent to find the numbers that change how the game plays."
          action="Find tunable numbers"
          onAction={() => ask("Find tunable numbers")}
        />
      ) : (
        <KnobList
          files={shown}
          news={news}
          elsewhere={all ? state.elsewhere : []}
          selected={selected}
          currentOf={currentOf}
          changed={new Set(changes.map((c) => fullPath(c.knob)))}
          before={was}
          unseen={unseen}
          onSelect={(k) => openKnob(fullPath(k))}
          onChange={change}
          onPreset={(f, name) => void preset(f, name)}
          onOpen={openRoute}
          searchTrail={
            scope ? (
              <Button
                size="sm"
                variant="ghost"
                className={
                  all ? "bg-selected font-semibold text-fg hover:bg-selected-2" : undefined
                }
                aria-pressed={all}
                title={all ? `Only ${scope.label}'s knobs` : "Every knob in the game"}
                onClick={() => set({ all: !all })}
              >
                All
              </Button>
            ) : null
          }
          empty={
            scope ? (
              <Empty
                line={`No knobs for ${scope.label} yet.`}
                action="Find some"
                onAction={() => ask(`Find tunable numbers for ${scope.label}`)}
              />
            ) : null
          }
        />
      )}
    </div>
  );
}

function Empty({ line, action, onAction }: { line: string; action: string; onAction: () => void }) {
  return (
    <div className="grid gap-2 px-3 py-2 text-sm text-faint">
      <p>{line}</p>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" icon={Wand2} className="text-iris" onClick={onAction}>
          {action}
        </Button>
      </div>
    </div>
  );
}
