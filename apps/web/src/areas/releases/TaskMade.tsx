import { type ReactNode, useEffect, useMemo } from "react";
import { create } from "zustand";
import { useContent, useProjectId, useSessions, useThumbs } from "@/data/project";
import type { Release } from "@/generated/Release";
import type { Scenario } from "@/generated/Scenario";
import type { Task } from "@/generated/Task";
import { Button } from "@/kit";
import { ArrowRight, Play } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { playScenarioInGame } from "../play/RunState";
import { scenarioPicture, useScenariosState } from "../play/ScenarioTiles";
import { scenarioName } from "../play/scenarios/model";
import { LiveGame } from "./LiveGame";
import { type MadeScreen, taskMade } from "./made";
import { artIds } from "./pictures";
import { TaskPictures } from "./TaskPictures";
import { VisualView } from "./TaskVisuals";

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

const KIND_LABEL = { screens: "Screens", gameplay: "Gameplay", feel: "Feel" } as const;

/**
 * A task's Made tab: its Scenarios by kind (screens with their plan picture and the states the
 * game drew), then the pictures its art made, then the images and sounds its sessions made.
 */
export function TaskMade({ task, release }: { task: Task; release: Release | undefined }) {
  const content = useContent();
  const scenarios = useScenariosState()?.scenarios;
  const sessions = useSessions();
  const thumbs = useThumbs();
  const made = useMemo(
    () =>
      taskMade(task, {
        content: content ?? [],
        scenarios: scenarios ?? [],
        sessions: sessions ?? [],
        board: release?.plan,
        thumbs: thumbs ? { shots: thumbs.shots, dir: thumbs.dir } : undefined,
      }),
    [task, content, scenarios, sessions, release?.plan, thumbs],
  );
  // Art it asks for shows (drawing, or drawn) in Pictures.
  const art = task.checklist.some((i) => artIds(i).length > 0);
  const screenScenarios = made.scenarios.find((g) => g.kind === "screens")?.items ?? [];
  const empty =
    made.screens.length + made.scenarios.length + made.images.length + made.sounds.length === 0 &&
    !art;
  if (empty) return <p className="text-sm text-faint">Nothing made for this task yet.</p>;
  return (
    <>
      {made.screens.length || screenScenarios.length ? (
        <Group title="Screens">
          {made.screens.map((s) => (
            <ScreenCard key={s.ref} screen={s} />
          ))}
          {screenScenarios.length ? <Tiles items={screenScenarios} /> : null}
        </Group>
      ) : null}
      {made.scenarios
        .filter((g) => g.kind !== "screens")
        .map((g) => (
          <Group key={g.kind} title={KIND_LABEL[g.kind]}>
            <Tiles items={g.items} />
          </Group>
        ))}
      {art ? <TaskPictures task={task} /> : null}
      {made.images.length ? <Images paths={made.images} /> : null}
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

/** A screen as its plan picture and each state the game drew. */
function ScreenCard({ screen }: { screen: MadeScreen }) {
  const projectId = useProjectId();
  if (!projectId) return null;
  return (
    <div className="grid gap-2 rounded-[var(--radius-card)] border border-line bg-bg-2 p-3">
      <div className="flex min-h-6 items-center gap-2">
        <span className="truncate text-sm font-medium text-fg">{screen.title}</span>
        {screen.see ? (
          <Button
            size="sm"
            icon={Play}
            className="ml-auto"
            onClick={() => playHere(screen.see ?? "")}
          >
            Play
          </Button>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5 overflow-x-auto">
        {screen.plan ? (
          <>
            <Shot label="Plan">
              <VisualView visual={screen.plan} />
            </Shot>
            {screen.states.length ? (
              <ArrowRight aria-hidden className="size-3.5 shrink-0 text-faint" />
            ) : null}
          </>
        ) : null}
        {screen.states.map((s) => (
          <Shot key={s.state} label={s.state}>
            <img
              src={fileUrl(projectId, s.path)}
              alt={s.state}
              draggable={false}
              className="size-full object-contain"
            />
          </Shot>
        ))}
      </div>
    </div>
  );
}

/** One picture in a screen's row, at a phone's shape. */
function Shot({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="grid shrink-0 justify-items-center gap-1">
      <div className="h-36 w-[81px] overflow-hidden rounded-[var(--radius-small)] border border-line bg-bg">
        {children}
      </div>
      <figcaption className="text-2xs text-faint">{label}</figcaption>
    </figure>
  );
}

const fileName = (path: string) => path.split("/").pop() ?? path;

function Images({ paths }: { paths: string[] }) {
  const projectId = useProjectId();
  if (!projectId) return null;
  return (
    <Group title="Images">
      <ul className="flex flex-wrap gap-3">
        {paths.map((p) => (
          <li key={p} className="grid w-32 content-start gap-1.5">
            <div className="checker aspect-square overflow-hidden rounded-[var(--radius-card)] border border-line">
              <img
                src={fileUrl(projectId, p)}
                alt={fileName(p)}
                loading="lazy"
                draggable={false}
                className="size-full object-contain"
              />
            </div>
            <span className="truncate text-xs text-fg" title={p}>
              {fileName(p)}
            </span>
          </li>
        ))}
      </ul>
    </Group>
  );
}

function Sounds({ paths }: { paths: string[] }) {
  const projectId = useProjectId();
  if (!projectId) return null;
  return (
    <Group title="Sounds">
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
