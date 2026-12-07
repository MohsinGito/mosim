import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { routeForRef } from "@/app/navigation";
import { dragRef, fileLabel, MOSIM_FILE, setRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useArt, useProjectId, useReleases, useSessions } from "@/data/project";
import { chatKey, useDock } from "@/dock/store";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Illustration,
  type IllustrationName,
  Markdown,
  Sketch,
  Spinner,
} from "@/kit";
import { Check, ExternalLink, Hammer, ListChecks, Sparkles } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { type AreaId, useApp } from "@/stores/app";
import { cover } from "../art/art";
import { artUrl, useArtStamps } from "../art/stamps";
import { CanvasViewport } from "./canvas/CanvasViewport";
import {
  askChat,
  askPrompt,
  askSelection,
  askTitle,
  names,
  type TaskAsk,
  taskAsks,
} from "./taskTabs";

/** The ticked tagged items whose evidence names `ref`: what a thing in a tab was made for. */
export function useMadeFor(ref: string): TaskAsk[] {
  const releases = useReleases();
  return useMemo(
    () => taskAsks(releases).filter((a) => a.item.done && names(a.item.evidence, ref)),
    [releases, ref],
  );
}

/** Whether an agent works on the task from this tab now. */
function useWorking(): (ask: TaskAsk) => boolean {
  const sessions = useSessions();
  return (ask) =>
    (sessions ?? []).some(
      (s) =>
        s.forTask === ask.task.id &&
        ask.tab.sections.includes(s.section) &&
        // One task has many requests: only the one its chat was opened on (`proj|ask:t/n`).
        (s.item === null || s.item.endsWith(`|${askChat(ask)}`)) &&
        (s.status === "running" || s.status === "checking"),
    );
}

/** The open tagged items of this tab (`mention` keeps the ones that name one thing). */
function useOpen(area: AreaId, mention?: string): TaskAsk[] {
  const releases = useReleases();
  return useMemo(
    () =>
      taskAsks(releases).filter(
        (a) =>
          a.tab.area === area &&
          !a.item.done &&
          (!mention || names(a.item.text, mention) || names(a.item.doneWhen, mention)),
      ),
    [releases, area, mention],
  );
}

/** What a request's agents made for it, then what its tick names, once each. */
function madeOf(ask: TaskAsk): string[] {
  return [...new Set([...(ask.item.made ?? []), ...madeRefs(ask.item.evidence)])];
}

/** Made and waiting for the user: ticked, or its agents made something and stopped. */
function toCheck(ask: TaskAsk, busy: boolean): boolean {
  return !ask.item.approved && (ask.item.done || (!busy && madeOf(ask).length > 0));
}

/** The user approves a request: it's done, and what it made lands in its tab. */
async function approve(projectId: string | null | undefined, ask: TaskAsk) {
  if (!projectId) return;
  try {
    await rpc("task.approve", { project: projectId, id: ask.task.id, item: ask.n });
    toast.success(`Approved: ${askTitle(ask.item.text).title}`);
  } catch (e) {
    toast.error((e as Error).message);
  }
}

/** The images of what a request made (its art's newest pictures), for its card and board. */
function useMadeImages(ask: TaskAsk): string[] {
  const arts = useArt();
  return useMemo(
    () =>
      madeOf(ask).flatMap((ref) => {
        if (!ref.startsWith("art:")) return [];
        const id = ref.slice(4).split("@")[0];
        const req = arts?.find((a) => a.id === id);
        const img = req ? cover(req) : undefined;
        return img ? [img] : [];
      }),
    [arts, ask],
  );
}

/** Back from an open request to the Requests list, when one is open (the bar's Back). */
export function useAskBack(): (() => void) | undefined {
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  if (!route.params.ask) return undefined;
  const { ask: _, ...params } = route.params;
  return () => navigate(route.area, route.path, params);
}

/**
 * The open items that name one thing (`character:hero`), as a strip on that thing's page, so
 * starting there knows the task. Renders nothing when there are none.
 */
export function TaskAsksStrip({ area, mention }: { area: AreaId; mention: string }) {
  const navigate = useApp((s) => s.navigate);
  const working = useWorking();
  const open = useOpen(area, mention);
  if (open.length === 0) return null;
  return (
    <ul className="grid shrink-0 border-b border-line">
      {open.map((ask) => (
        <li
          key={`${ask.task.id}-${ask.n}`}
          {...askDrag(ask)}
          className="flex min-w-0 items-center gap-2 px-4 py-1.5"
        >
          <ListChecks className="size-3.5 shrink-0 text-faint" />
          <button
            type="button"
            onClick={() => navigate("releases", [], { task: ask.task.id })}
            className="shrink-0 text-xs text-muted hover:text-accent-2"
            title="Open the task"
          >
            {ask.task.title}
          </button>
          <span className="min-w-0 flex-1 truncate text-sm text-fg" title={ask.item.doneWhen ?? ""}>
            {ask.item.text}
          </span>
          <MakeIt ask={ask} busy={working(ask)} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Opens Ask Mosim on one request: picked as the selection (the agent learns the task and how to
 * tick it) with its prompt typed in, so the user reads it and sends. Nothing starts until then;
 * one an agent is making just shows its chat.
 */
function openAsk(ask: TaskAsk, busy: boolean) {
  const app = useApp.getState();
  const dock = useDock.getState();
  app.select(askSelection(ask));
  dock.setPreset(null);
  dock.show(chatKey(app.projectId, askChat(ask), ""));
  if (!busy) dock.setDraft(askPrompt(ask));
  app.toggleDock(true);
  requestAnimationFrame(() => document.getElementById("dock-input")?.focus());
}

/** A request dragged into Ask Mosim: the agent is told what it asks, its brief and how to tick it. */
const askDrag = (ask: TaskAsk) =>
  dragRef(`request:${ask.task.id}/${ask.n}`, askTitle(ask.item.text).title);

function MakeIt({ ask, busy }: { ask: TaskAsk; busy: boolean }) {
  return busy ? (
    <button
      type="button"
      onClick={() => openAsk(ask, true)}
      className="flex shrink-0 items-center gap-1.5 text-xs text-iris hover:text-iris-2"
    >
      <Spinner className="size-3" /> An agent is on it
    </button>
  ) : (
    <Button size="sm" variant="iris" icon={Sparkles} onClick={() => openAsk(ask, false)}>
      Make it
    </Button>
  );
}

/**
 * One request still to make: its sketch, a short title and what it asks. A click opens it on its
 * own canvas with Ask Mosim beside it.
 */
function RequestCard({
  ask,
  busy,
  selected,
  art,
  onOpen,
}: {
  ask: TaskAsk;
  busy: boolean;
  selected: boolean;
  art: IllustrationName;
  onOpen: () => void;
}) {
  const { title, detail } = askTitle(ask.item.text);
  const projectId = useProjectId();
  const images = useMadeImages(ask);
  const made = madeOf(ask);
  const check = toCheck(ask, busy);
  return (
    <Card
      onClick={onOpen}
      selected={selected}
      {...askDrag(ask)}
      className="group grid content-start overflow-hidden"
    >
      <div className="dot-grid relative grid aspect-[4/3] place-items-center overflow-hidden border-b border-line bg-surface-2 p-4 text-iris">
        {images.length > 0 && projectId ? (
          <div
            className={cn(
              "grid size-full gap-1.5",
              images.length > 1 && "grid-cols-2",
              images.length > 2 && "grid-rows-2",
            )}
          >
            {images.slice(0, 4).map((img) => (
              <span
                key={img}
                className="checker relative overflow-hidden rounded-[var(--radius-control)]"
              >
                <img
                  src={artUrl(projectId, img)}
                  alt=""
                  loading="lazy"
                  draggable={false}
                  className="absolute inset-0 size-full object-contain"
                />
              </span>
            ))}
          </div>
        ) : (
          <Sketch
            svg={ask.item.sketch}
            className="size-full transition-transform duration-[var(--dur-panel)] group-hover:scale-105"
            fallback={<Illustration name={art} className="w-3/5 text-faint opacity-60" />}
          />
        )}
        {busy ? (
          <Badge tone="iris" className="absolute top-2 left-2 gap-1.5">
            <Spinner className="size-3" /> Making
          </Badge>
        ) : check ? (
          <Badge tone="warn" className="absolute top-2 left-2">
            Ready to check
          </Badge>
        ) : null}
      </div>
      <div className="grid gap-1 p-3" title={ask.item.text}>
        <h3 className="line-clamp-2 text-base leading-snug font-semibold text-fg">{title}</h3>
        {detail ? <p className="line-clamp-2 text-xs text-muted">{detail}</p> : null}
        {made.length > 0 ? <p className="text-2xs text-faint">{made.length} made</p> : null}
        {check ? (
          <span className="pt-1">
            <Button
              size="sm"
              variant="primary"
              icon={Check}
              onClick={(e) => {
                e.stopPropagation();
                void approve(projectId, ask);
              }}
            >
              Approve
            </Button>
          </span>
        ) : null}
      </div>
    </Card>
  );
}

/** The refs a text names that open somewhere (`art:hero`, `character:hero`), once each. */
function madeRefs(evidence: string | null | undefined): string[] {
  return [
    ...new Set(
      (evidence ?? "")
        .split(/[\s,`]+/)
        .map((t) => t.replace(/[.;)]+$/, ""))
        .filter((t) => routeForRef(t) !== null),
    ),
  ];
}

/** The `ask` route param of one request (`<task>/<n>`). */
export const askKey = (ask: TaskAsk) => `${ask.task.id}/${ask.n}`;

function goToRef(ref: string) {
  const to = routeForRef(ref);
  if (to) useApp.getState().navigate(to.area, to.path, to.params);
}

/** Whether a tab has requests not approved yet: their cards stand in for its empty state. */
export function useHasRequests(area: AreaId): boolean {
  const releases = useReleases();
  return useMemo(
    () => taskAsks(releases).some((a) => a.tab.area === area && !a.item.approved),
    [releases, area],
  );
}

/**
 * The open requests of a tab (checklist items tagged `[art]`, `[animation]`…) as cards: a click
 * opens one in place (`useOpenRequest`); once the user approves it, it leaves the list. What its
 * agents make shows in the tab as soon as it exists. `row` lays them out as one scrolling strip.
 */
export function RequestCards({
  area,
  art,
  query = "",
  row = false,
}: {
  area: AreaId;
  art: IllustrationName;
  /** The bar's search: keeps the requests whose item or task names it. */
  query?: string;
  row?: boolean;
}) {
  const releases = useReleases();
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const selected = useApp((s) => s.selection?.chat);
  const working = useWorking();
  const q = query.trim().toLowerCase();
  const open = useMemo(
    () =>
      taskAsks(releases).filter(
        (a) =>
          a.tab.area === area &&
          !a.item.approved &&
          (!q || `${a.item.text} ${a.task.title}`.toLowerCase().includes(q)),
      ),
    [releases, area, q],
  );
  if (open.length === 0) return null;
  const cards = open.map((ask) => (
    <RequestCard
      key={askKey(ask)}
      ask={ask}
      busy={working(ask)}
      selected={selected === askChat(ask)}
      art={art}
      onOpen={() => navigate(route.area, route.path, { ...route.params, ask: askKey(ask) })}
    />
  ));
  return (
    <section className={cn("grid w-full gap-3", row && "shrink-0 border-b border-line px-5 py-4")}>
      <h2 className="flex items-baseline gap-2 text-xs font-semibold tracking-wide text-muted uppercase">
        Requests
        <span className="font-normal text-faint tabular-nums">{open.length}</span>
      </h2>
      {row ? (
        <div className="flex gap-3 overflow-x-auto pb-1 [&>*]:w-[220px] [&>*]:shrink-0">
          {cards}
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">{cards}</div>
      )}
    </section>
  );
}

/** The label of a tab's Requests filter, with how many are open. */
export function RequestsLabel({ area }: { area: AreaId }) {
  const releases = useReleases();
  const open = useMemo(
    () => taskAsks(releases).filter((a) => a.tab.area === area && !a.item.approved).length,
    [releases, area],
  );
  return (
    <>
      Requests
      {open > 0 ? <span className="text-iris tabular-nums">{open}</span> : null}
    </>
  );
}

/** A tab's Requests filter: only its open request cards. */
export function RequestsOnly({
  area,
  art,
  query = "",
}: {
  area: AreaId;
  art: IllustrationName;
  query?: string;
}) {
  const has = useHasRequests(area);
  return (
    <div className="grid min-h-0 flex-1 content-start overflow-auto px-6 pt-5 pb-10">
      {has ? (
        <RequestCards area={area} art={art} query={query} />
      ) : (
        <EmptyState art={art} title="No requests here">
          A release's tasks ask this tab for things it makes; they show up here as cards.
        </EmptyState>
      )}
    </div>
  );
}

/** The request open in a tab (the `ask` route param), shown in place of its content. */
export function useOpenRequest(area: AreaId, art: IllustrationName): ReactNode {
  const releases = useReleases();
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const working = useWorking();
  const key = route.params.ask;
  if (!key) return null;
  const ask = taskAsks(releases).find((a) => a.tab.area === area && askKey(a) === key);
  if (!ask) return null;
  const { ask: _, ...params } = route.params;
  return (
    <AskView
      key={key}
      ask={ask}
      busy={working(ask)}
      art={art}
      onBack={() => navigate(route.area, route.path, params)}
    />
  );
}

/** How big the empty board and a shown reference are on the canvas. */
const BOARD = 480;

const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;

/** One reference of an open request, with the image it shows if any. */
interface Shown {
  at: string;
  note?: string | undefined;
  img?: string | undefined;
}

/**
 * One request open in its tab: an empty board to make it on (its sketch shows what is asked), the
 * full request and its references down the left. Ask Mosim stays as it is until Build opens it with
 * the request typed in. Esc goes back to the requests.
 */
function AskView({
  ask,
  busy,
  art,
  onBack,
}: {
  ask: TaskAsk;
  busy: boolean;
  art: IllustrationName;
  onBack: () => void;
}) {
  const projectId = useProjectId();
  const arts = useArt();
  const navigate = useApp((s) => s.navigate);
  useArtStamps();
  const [shown, setShown] = useState<string | null>(null);
  const { title, detail } = askTitle(ask.item.text);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "Escape" || t?.closest("input, textarea, [role=dialog]")) return;
      onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const image = (at: string) => {
    if (IMAGE.test(at)) return at;
    if (!at.startsWith("art:")) return undefined;
    const id = at.slice(4).split("@")[0];
    const req = arts?.find((a) => a.id === id);
    return req ? cover(req) : undefined;
  };
  // The brief's references, then what the line names, then what was made for the same task.
  const made = madeOf(ask);
  const images = useMadeImages(ask);
  const check = toCheck(ask, busy);
  const listed = (ask.item.references ?? []).map((r) => r.at);
  const refs: Shown[] = [
    ...(ask.item.references ?? []).map((r) => ({ at: r.at, note: r.note, img: image(r.at) })),
    ...[
      ...new Set([
        ...madeRefs(`${ask.item.text} ${ask.item.doneWhen ?? ""}`),
        ...ask.task.checklist.filter((i) => i.done).flatMap((i) => madeRefs(i.evidence)),
      ]),
    ]
      .filter((r) => !made.includes(r) && !listed.includes(r))
      .map((at) => ({ at, img: image(at) })),
  ];
  const pictures = refs.filter((r) => r.img);
  const others = refs.filter((r) => !r.img);
  const shownImg = refs.find((r) => r.at === shown)?.img;

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-[340px] shrink-0 flex-col overflow-auto border-r border-line bg-surface">
        <div className="grid gap-3 border-b border-line p-4">
          <div className="flex items-center gap-2">
            <Badge tone="iris">{ask.tab.label}</Badge>
            {ask.item.approved ? (
              <Badge tone="ok">Approved</Badge>
            ) : busy ? (
              <Badge tone="iris" className="gap-1.5">
                <Spinner className="size-3" /> Making
              </Badge>
            ) : check ? (
              <Badge tone="warn">Ready to check</Badge>
            ) : (
              <Badge tone="neutral">To make</Badge>
            )}
          </div>
          <h2 {...askDrag(ask)} className="text-md leading-snug font-semibold text-fg">
            {title}
          </h2>
          {detail ? <p className="text-sm leading-relaxed text-muted">{detail}</p> : null}
          <button
            type="button"
            onClick={() => navigate("releases", [], { task: ask.task.id })}
            className="flex min-w-0 items-center gap-1.5 text-left text-xs text-muted hover:text-accent-2"
            title="Open the task"
          >
            <ListChecks className="size-3.5 shrink-0" />
            <span className="truncate">
              {ask.task.title} · item {ask.n} · v{ask.release.version}
            </span>
          </button>
          {ask.item.done ? null : busy ? (
            <MakeIt ask={ask} busy />
          ) : (
            <span>
              <Button size="sm" variant="iris" icon={Hammer} onClick={() => openAsk(ask, false)}>
                Build
              </Button>
            </span>
          )}
        </div>
        {ask.item.doneWhen ? (
          <RequestPart title="Done when">
            <Markdown dense className="text-sm [&_p]:my-0">
              {ask.item.doneWhen}
            </Markdown>
          </RequestPart>
        ) : null}
        <RequestPart title="Request">
          {ask.item.brief ? (
            <Markdown dense className="text-sm text-muted [&_strong]:text-fg">
              {ask.item.brief}
            </Markdown>
          ) : (
            <p className="text-xs text-faint">
              The plan wrote no full request for this item yet. Ask the planner to write{" "}
              <code className="font-mono">
                tasks/{ask.task.id}/{ask.n}.md
              </code>
              , or say more in Ask Agent.
            </p>
          )}
        </RequestPart>
        <RequestPart title={`References${refs.length ? ` · ${refs.length}` : ""}`}>
          {refs.length === 0 ? (
            <p className="text-xs text-faint">
              None in the plan. Drop images into Ask Agent to give the agent some.
            </p>
          ) : (
            <div className="grid gap-3">
              {pictures.length > 0 && projectId ? (
                <div className="grid grid-cols-2 gap-2">
                  {pictures.map((r) => (
                    <button
                      key={r.at}
                      type="button"
                      title={`${r.at}${r.note ? ` — ${r.note}` : ""}\nClick to show it beside the board`}
                      draggable
                      onDragStart={(e) => {
                        const ref = r.at.includes(":") ? r.at : r.img ? `file:${r.img}` : "";
                        if (ref) setRef(e.dataTransfer, ref, r.note || fileLabel(r.img ?? r.at));
                        if (r.img) e.dataTransfer.setData(MOSIM_FILE, r.img);
                      }}
                      onClick={() => setShown((s) => (s === r.at ? null : r.at))}
                      className="grid min-w-0 content-start gap-1 text-left"
                    >
                      <span
                        className={cn(
                          "checker relative aspect-square overflow-hidden rounded-[var(--radius-control)] border border-line hover:border-line-2",
                          shown === r.at && "border-transparent ring-2 ring-accent",
                        )}
                      >
                        <img
                          src={artUrl(projectId, r.img as string)}
                          alt={r.at}
                          loading="lazy"
                          draggable={false}
                          className="absolute inset-0 size-full object-contain p-1"
                        />
                      </span>
                      <span className="truncate font-mono text-2xs text-faint">
                        {refName(r.at)}
                      </span>
                      {r.note ? (
                        <span className="line-clamp-2 text-2xs text-muted">{r.note}</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : null}
              {others.length > 0 ? (
                <ul className="grid gap-1.5">
                  {others.map((r) => (
                    <li key={r.at} className="grid gap-0.5">
                      {routeForRef(r.at) ? (
                        <button
                          type="button"
                          onClick={() => goToRef(r.at)}
                          className="truncate text-left font-mono text-2xs text-accent-2 hover:underline"
                        >
                          {r.at}
                        </button>
                      ) : (
                        <span className="truncate font-mono text-2xs text-muted" title={r.at}>
                          {r.at}
                        </span>
                      )}
                      {r.note ? <span className="text-2xs text-faint">{r.note}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </RequestPart>
        {made.length > 0 || check ? (
          <RequestPart title={`Made${made.length ? ` · ${made.length}` : ""}`}>
            {made.map((ref) => (
              <button
                key={ref}
                type="button"
                onClick={() => goToRef(ref)}
                className="flex items-center gap-1 truncate text-left font-mono text-2xs text-accent-2 hover:underline"
              >
                {ref} <ExternalLink className="size-3" />
              </button>
            ))}
            {check ? (
              <span className="pt-1">
                <Button
                  size="sm"
                  variant="primary"
                  icon={Check}
                  onClick={() => void approve(projectId, ask)}
                >
                  Approve
                </Button>
              </span>
            ) : null}
          </RequestPart>
        ) : null}
      </aside>
      <CanvasViewport
        label="Request canvas"
        fitKey={`${askKey(ask)}|${images.length}|${shownImg ?? ""}`}
      >
        {(view) => (
          <div className="flex items-start gap-16 pt-16">
            {images.length > 0 && projectId ? (
              images.map((img) => (
                <Board key={img} label={refName(img)} z={view.z}>
                  <div className="checker relative size-full overflow-hidden rounded-[var(--radius-card)] border border-line">
                    <img
                      src={artUrl(projectId, img)}
                      alt=""
                      draggable={false}
                      className="absolute inset-0 size-full object-contain"
                    />
                  </div>
                </Board>
              ))
            ) : (
              <Board label={ask.item.done ? "made" : "to make"} z={view.z}>
                <div className="grid size-full place-items-center rounded-[var(--radius-card)] border-2 border-dashed border-line-2 bg-surface/40 p-16 text-iris">
                  <Sketch
                    svg={ask.item.sketch}
                    className="size-full opacity-70"
                    fallback={<Illustration name={art} className="w-1/2 text-faint opacity-60" />}
                  />
                </div>
              </Board>
            )}
            {shown && shownImg && projectId ? (
              <Board label={refName(shown)} z={view.z}>
                <div className="checker relative size-full overflow-hidden rounded-[var(--radius-card)] border border-line">
                  <img
                    src={artUrl(projectId, shownImg)}
                    alt={shown}
                    draggable={false}
                    className="absolute inset-0 size-full object-contain"
                  />
                </div>
              </Board>
            ) : null}
          </div>
        )}
      </CanvasViewport>
    </div>
  );
}

/** A short name for a reference: a ref as is, a file as its folder and name. */
function refName(at: string): string {
  if (!at.includes("/") || at.includes(":")) return at;
  return at.split("/").slice(-2).join("/");
}

/** One part of the request panel, under a small heading. */
function RequestPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2 border-b border-line p-4">
      <h3 className="text-2xs font-semibold tracking-wide text-faint uppercase">{title}</h3>
      {children}
    </section>
  );
}

/** One square on the request canvas, its name above it at screen size. */
function Board({ label, z, children }: { label: string; z: number; children: ReactNode }) {
  return (
    <div className="relative" style={{ width: BOARD, height: BOARD }}>
      <span
        className="absolute bottom-full left-0 pb-1.5 font-mono text-xs whitespace-nowrap text-muted"
        style={{ transform: `scale(${1 / z})`, transformOrigin: "bottom left" }}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

/** A small "for <task>" tag on a thing a task's tagged item was made as (its tick's evidence). */
export function MadeFor({ refName, className }: { refName: string; className?: string }) {
  const made = useMadeFor(refName);
  const navigate = useApp((s) => s.navigate);
  const first = made[0];
  if (!first) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        navigate("releases", [], { task: first.task.id });
      }}
      title={made.map((m) => m.task.title).join(", ")}
      className={cn(
        "min-w-0 truncate text-left text-2xs text-muted hover:text-accent-2",
        className,
      )}
    >
      for {first.task.title}
      {made.length > 1 ? ` +${made.length - 1}` : ""}
    </button>
  );
}
