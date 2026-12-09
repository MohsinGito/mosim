import { type ReactNode, useEffect, useMemo } from "react";
import { create } from "zustand";
import { useProjectId, useSessions } from "@/data/project";
import type { Scenario } from "@/generated/Scenario";
import type { Task } from "@/generated/Task";
import { Play } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { playScenarioInGame } from "../play/RunState";
import { scenarioPicture, useScenariosState } from "../play/ScenarioTiles";
import { scenarioName } from "../play/scenarios/model";
import { LiveGame } from "./LiveGame";
import { taskMade } from "./made";
import { artIds } from "./pictures";
import { TaskPictures } from "./TaskPictures";

/** Whether the task's live game is open in the corner of the tasks canvas. */
const useTaskGame = create<{ open: boolean }>(() => ({ open: false }));

/** Plays a Scenario in the live game in the corner of the tasks canvas, opening it. */
function playHere(id: string) {
  playScenarioInGame(id);
  useTaskGame.setState({ open: true });
}

/** The live game a task's Play buttons open, in the corner of the tasks canvas. */
export function TaskGame() {
  const open = useTaskGame((s) => s.open);
  // Closing the task closes its game.
  useEffect(() => () => useTaskGame.setState({ open: false }), []);
  return open ? (
    <LiveGame owner="release-task" onClose={() => useTaskGame.setState({ open: false })} />
  ) : null;
}

/**
 * A task's Made tab, three parts: its Scenarios, the images its art agent made, and its audio.
 */
export function TaskMade({ task }: { task: Task }) {
  const scenarios = useScenariosState()?.scenarios;
  const sessions = useSessions();
  const made = useMemo(
    () => taskMade(task, { scenarios: scenarios ?? [], sessions: sessions ?? [] }),
    [task, scenarios, sessions],
  );
  // Art it asks for shows (drawing, or drawn) in Images.
  const art = task.checklist.some((i) => artIds(i).length > 0);
  if (made.scenarios.length + made.sounds.length === 0 && !art)
    return <p className="text-sm text-faint">Nothing made for this task yet.</p>;
  return (
    <>
      {made.scenarios.length ? (
        <Group title="Scenarios">
          <Tiles items={made.scenarios} />
        </Group>
      ) : null}
      {art ? <TaskPictures task={task} /> : null}
      {made.sounds.length ? <Sounds paths={made.sounds} /> : null}
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid min-w-0 gap-2">
      <h3 className="text-xs font-medium text-faint">{title}</h3>
      {children}
    </section>
  );
}

/** The task's Scenarios of one kind, as picture tiles with Play. */
function Tiles({ items }: { items: Scenario[] }) {
  const projectId = useProjectId();
  if (!projectId) return null;
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
      {items.map((s) => {
        const picture = scenarioPicture(projectId, s);
        return (
          <li key={s.id} className="grid min-w-0 content-start gap-1.5">
            <button
              type="button"
              onClick={() => playHere(s.id)}
              title="Play"
              className="group relative aspect-[2/1] overflow-hidden rounded-[var(--radius-card)] border border-line bg-bg outline-none transition-[border-color] duration-[var(--dur-fast)] hover:border-line-2 focus-visible:ring-2 focus-visible:ring-accent"
            >
              {picture ? (
                <img src={picture} alt="" draggable={false} className="size-full object-cover" />
              ) : null}
              <Play className="absolute inset-0 m-auto size-5 text-fg opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
            <span className="truncate text-xs text-fg">{scenarioName(s)}</span>
          </li>
        );
      })}
    </ul>
  );
}

const fileName = (path: string) => path.split("/").pop() ?? path;

function Sounds({ paths }: { paths: string[] }) {
  const projectId = useProjectId();
  if (!projectId) return null;
  return (
    <Group title="Audio">
      <ul className="grid gap-2">
        {paths.map((p) => (
          <li key={p} className="grid gap-1">
            <span className="truncate text-xs text-fg" title={p}>
              {fileName(p)}
            </span>
            {/* biome-ignore lint/a11y/useMediaCaption: a sound effect has no words to caption */}
            <audio src={fileUrl(projectId, p)} controls preload="none" className="h-8 w-full" />
          </li>
        ))}
      </ul>
    </Group>
  );
}
