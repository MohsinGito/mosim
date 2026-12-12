import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { SessionTerminal, sessionPty, startSession } from "@/areas/shared/Session";
import { Xterm } from "@/areas/shared/Xterm";
import { openInStudio } from "@/areas/studio/formats";
import { CommentList, deliver, syncComments, useComments } from "@/comments";
import { rpc } from "@/data/core";
import { useArt, useProjectId, useSession, useSessions, useTerminals } from "@/data/project";
import type { SessionRecord } from "@/generated/SessionRecord";
import {
  Button,
  confirmDelete,
  IconButton,
  Menu,
  type MenuItem,
  Popover,
  Resizable,
  Skeleton,
} from "@/kit";
import {
  Check,
  ChevronDown,
  Film,
  HandIcon,
  ImageIcon,
  LayoutDashboard,
  MessageSquare,
  Music,
  Plus,
  Sparkles,
  SquareTerminal,
  X,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { MadeList, useMade, useNewsStore } from "@/news";
import { useApp } from "@/stores/app";
import { usePlace, useSectionJobs } from "./context";
import { HelperBar, HelpersButton, helperName, PictureRow } from "./Helpers";
import { jobFor } from "./place";
import { SessionBoard } from "./SessionBoard";
import { send, type Target } from "./send";
import { helperPictures, helpersOf } from "./spawned";
import { type Attached, chatKey, chatSession, useDock } from "./store";

/** No session yet: it wrote nothing. */
const NO_FILES: readonly string[] = [];

/** A plain terminal shown in the dock: its chat key's ref is `pty:<id>`. */
const ptyOf = (chat: string) => {
  const ref = chat.slice(chat.indexOf("|") + 1);
  return ref.startsWith("pty:") ? ref.slice(4) : null;
};

/**
 * The agent dock (doc 31): the one home for agent sessions. It shows the agent's own terminal
 * (Claude Code, Codex, OMP…), live, to watch and type into like any chat; Mosim adds where you are to
 * what you type. The header has the list (sessions and plain terminals, each with a delete
 * button), New agent and Hide; nothing else. Buttons elsewhere in Mosim (a job, comments,
 * the command palette) send into the session shown here.
 */
export function MakeDock() {
  const projectId = useProjectId();
  const area = useApp((s) => s.route.area);
  const selection = useApp((s) => s.selection);
  const toggleDock = useApp((s) => s.toggleDock);
  const sessions = useSessions();
  const terminals = useTerminals();
  const { links, fresh, newChat } = useDock();
  const place = usePlace();
  const jobs = useSectionJobs(place.section);
  const here = place.chat;

  // The dock stays on its session when the place changes; only the list, New, "Back to this
  // place" or a button that opens a session change it.
  const pinned = useDock((s) => s.pinned);
  const seen = useDock((s) => s.seen);
  const pin = useDock((s) => s.pin);
  useLayoutEffect(() => {
    const s = useDock.getState();
    if (s.seen === here) return;
    const shown = s.pinned ?? s.seen;
    pin(shown !== null && shown !== here ? shown : null, here);
  }, [here, pin]);
  const chat = pinned ?? seen ?? here;
  const pty = ptyOf(chat);
  const current = pty ? undefined : chatSession(chat, sessions, links, fresh);
  const view = useSession(current?.id);
  const record = current?.record ?? view?.record;
  const [starting, setStarting] = useState(false);

  // The art helpers this session started (`mosim art start`), the pictures they made, and the
  // one whose terminal is shown instead of the session's, if any.
  const arts = useArt();
  const recordId = record?.id;
  // Worked out again only when the sessions or art change, so a busy dock stays quick.
  const helpers = useMemo(
    () => (recordId ? helpersOf(sessions ?? [], recordId) : []),
    [sessions, recordId],
  );
  const pictures = useMemo(() => helperPictures(helpers, arts ?? []), [helpers, arts]);
  // What this session made (the scenarios, actions, characters… its files are), to open from here.
  const made = useMade(record?.touched ?? NO_FILES);
  const madeCount = made.reduce((n, p) => n + p.rows.length, 0);
  // The dot: it made something since its Made panel was last opened.
  const madeLooked = useNewsStore((s) => (recordId ? s.looked[recordId] : undefined)) ?? 0;
  const [watching, setWatching] = useState<string | null>(null);
  const openArt = useApp((st) => st.openArt);
  const openPicture = useCallback(
    (p: { request: string; path: string }) => {
      // The board covers the room: close it so the picture shows.
      useDock.getState().showBoard(false);
      openArt(p.request, p.path);
    },
    [openArt],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: resets when another session shows
  useEffect(() => {
    setWatching(null);
  }, [recordId]);
  const helper = helpers.find((h) => h.id === watching);

  const target = (): Target | null =>
    projectId
      ? { project: projectId, chat, current, record, place, area, forTask: selection?.forTask }
      : null;

  /** Starts an agent for this place that waits for you to type in its terminal; its id. */
  const startHere = async (
    job?: { section: string; job: string; task: string; title: string; targets?: string[] },
    title?: string,
  ): Promise<string | undefined> => {
    if (!projectId || starting) return undefined;
    setStarting(true);
    try {
      const started = await startSession({
        project: projectId,
        title: job?.title ?? title ?? place.label,
        item: here,
        idle: true,
        ...(selection?.forTask ? { forTask: selection.forTask } : {}),
        request: {
          section: job?.section ?? place.section,
          job: job?.job ?? jobFor(place, "", { selection, jobs }),
          targets: [...new Set([...place.targets, ...(job?.targets ?? [])])],
          task: job?.task ?? "",
          attachments: place.attachments,
          mentions: [],
          checklist: [],
        },
      });
      if (started) {
        useDock.getState().link(here, started.id);
        pin(null, here);
      }
      return started?.id;
    } finally {
      setStarting(false);
    }
  };

  // A job a button picked that needs your words (Balance this…): its agent opens here and
  // waits for you to say what you want.
  const preset = useDock((s) => (s.preset?.area === area ? s.preset : null));
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per picked job; the place is read as it is now
  useEffect(() => {
    if (!preset) return;
    useDock.getState().setPreset(null);
    newChat(here);
    void startHere(preset);
  }, [preset]);

  // Words a button put at the prompt (a reference to finish): the agent shown gets them, else
  // one starts here. Typed, not sent: the user says what to do and presses Enter.
  const typeAt = useDock((s) => s.typeAt);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per request; the session shown is read as it is now
  useEffect(() => {
    if (!typeAt || !projectId) return;
    useDock.getState().setTypeAt(null);
    void act(async () => {
      let id = current?.id;
      if (id) {
        const term = terminals?.find((t) => t.id === sessionPty(id ?? ""));
        if (!term || term.exited) await rpc("session.terminal", { project: projectId, id });
      } else id = await startHere(undefined, place.label);
      if (!id) return;
      await rpc("pty.type", { id: sessionPty(id), text: typeAt, submit: false });
    });
  }, [typeAt, projectId]);

  // A Make card clicked in Studio: the agent shown takes it if nobody has talked to it yet;
  // else a new one starts. Its prompt gets the card's words to finish, and the work shows below.
  const studioAsk = useDock((s) => s.studioAsk);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per card; the session shown is read as it is now
  useEffect(() => {
    if (!studioAsk || !projectId) return;
    useDock.getState().setStudioAsk(null);
    void act(async () => {
      const unused =
        !pty && record && !record.spawnedBy && record.prompts === 0 && record.turns === 0
          ? record.id
          : undefined;
      let id = unused;
      if (id) {
        const term = terminals?.find((t) => t.id === sessionPty(id ?? ""));
        if (!term || term.exited) await rpc("session.terminal", { project: projectId, id });
        useDock.getState().show(chatKey(projectId, `session:${id}`, area));
      } else {
        newChat(here);
        id = await startHere({
          section: "studio",
          job: "create",
          task: "",
          title: studioAsk.title,
          targets: studioAsk.work.folder ? [studioAsk.work.folder] : [],
        });
      }
      if (!id) return;
      useDock.getState().attach(id, studioAsk.work);
      await rpc("pty.type", { id: sessionPty(id), text: studioAsk.prompt, submit: false });
    });
  }, [studioAsk, projectId]);
  const attached = useDock((s) => (record ? s.attached[record.id] : undefined));

  // Words from elsewhere (the command palette): a new job, so a fresh session.
  const draft = useDock((s) => s.draft);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per message; the place is read as it is now
  useEffect(() => {
    const words = draft.trim();
    const t = target();
    if (!words || !t) return;
    useDock.getState().setDraft("");
    void send(
      t,
      {
        text: words,
        chips: [...place.targets, ...place.attachments],
        section: place.section,
        job: jobFor(place, words, { selection, jobs }),
      },
      true,
    );
  }, [draft]);

  // Comments drawn anywhere (doc 32) go to the agent shown, typed at its prompt one by one;
  // with none (or a plain terminal shown) a new one starts here for them.
  const commentQueue = useComments((s) => s.queue);
  const delivering = useRef(false);
  const [delivered, setDelivered] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs per batch; the session shown is read as it is now
  useEffect(() => {
    if (!projectId || !commentQueue.length || delivering.current) return;
    delivering.current = true;
    const batch = useComments.getState().take();
    void (async () => {
      try {
        let id = pty ? undefined : current?.id;
        if (!id) {
          const first = batch[0];
          id = await startHere(
            undefined,
            first?.ref
              ? `About ${first.resolved.what}`
              : `Comments on ${first?.surface ?? place.label}`,
          );
        } else {
          const term = terminals?.find((t) => t.id === sessionPty(id ?? ""));
          if (!term || term.exited) await rpc("session.terminal", { project: projectId, id });
        }
        if (!id) return;
        const rec = sessions?.find((r) => r.id === id);
        for (const c of batch) await deliver(projectId, rec, id, c);
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        delivering.current = false;
        setDelivered((n) => n + 1);
      }
    })();
  }, [commentQueue, delivered, projectId]);

  // The comments at the prompts follow what happens there: sent with a message, or deleted.
  // Checked again every so often only while a comment is waiting to be delivered.
  const waitingComments = useComments((s) => Object.keys(s.open).length > 0);
  useEffect(() => {
    syncComments(sessions);
    if (!waitingComments) return;
    const t = setInterval(() => syncComments(sessions), 800);
    return () => clearInterval(t);
  }, [sessions, waitingComments]);

  const act = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  /** Deletes a session from the list, with the ones its agent started. */
  const removeSession = async (r: SessionRecord) => {
    if (!projectId) return;
    const yes = await confirmDelete({
      title: "Delete this session?",
      description: `"${r.title || r.id}" and the agents it started are stopped and deleted, with their conversations. The files they changed stay as they are.`,
      action: "Delete",
    });
    if (!yes) return;
    // The chat shown goes at once: the dock shows Start agent for this place.
    if (r.id === current?.id) {
      pin(null, here);
      newChat(here);
    }
    await act(async () => {
      const removed = await rpc("session.remove", { project: projectId, id: r.id });
      for (const id of removed) useDock.getState().forget(id);
    });
  };

  const closeTerminal = (id: string) =>
    act(async () => {
      await rpc("pty.close", { id });
      if (id === pty) pin(null, here);
    });

  // Sessions, the last started or talked to first (the agents a session started stay under it),
  // then plain terminals.
  const opened = useDock((s) => s.opened);
  const lastPut = (r: SessionRecord) => Math.max(r.started, opened[r.id] ?? 0);
  const recent = (sessions ?? [])
    .filter((r) => !r.removed && !r.spawnedBy)
    .sort((a, b) => lastPut(b) - lastPut(a))
    .slice(0, 100);
  const plain = (terminals ?? []).filter((t) => !t.id.startsWith("s-"));
  const short = (t: string) => (t.length > 28 ? `${t.slice(0, 28).trimEnd()}…` : t);
  const ptyInfo = plain.find((t) => t.id === pty);
  // An agent session's terminal can turn into its board (and back).
  const boardFor = record && !pty && !helper ? record.id : null;
  const boardOn = useDock((s) => s.board);
  // The board opens full screen: the board fills the room, the terminal stays on the right.
  const full = Boolean(boardFor && boardOn);
  useEffect(() => {
    useDock.getState().setFull(full);
  }, [full]);
  const windowWidth = useWindowWidth();
  const title = pty
    ? (ptyInfo?.title ?? "Terminal")
    : (record?.title ?? (current ? "Starting…" : "New agent"));

  const list: MenuItem[] = [
    ...recent.map((r) => ({
      id: r.id,
      label: short(r.title || r.id),
      icon: r.id === current?.id ? Check : MessageSquare,
      onSelect: () => useDock.getState().show(chatKey(projectId, `session:${r.id}`, area)),
      onCopy: () =>
        void navigator.clipboard.writeText(r.id).then(() => toast.success("Session id copied")),
      copyLabel: "Copy session id",
      onRemove: () => void removeSession(r),
      removeLabel: "Delete session",
    })),
    ...plain.map((t) => ({
      id: t.id,
      label: short(t.title),
      icon: t.id === pty ? Check : SquareTerminal,
      onSelect: () => useDock.getState().show(chatKey(projectId, `pty:${t.id}`, area)),
      onRemove: () => void closeTerminal(t.id),
      removeLabel: "Close terminal",
    })),
  ];

  return (
    <Resizable
      as="aside"
      id="shell.dock"
      edge="left"
      size={440}
      min={320}
      max={Math.max(320, Math.round(windowWidth / 2))}
      fill={full}
      aria-label="Agents"
      className="relative flex flex-col overflow-hidden rounded-[var(--radius-sheet)] border border-line bg-bg shadow-raised"
    >
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-2">
        {helper ? (
          <div className="flex min-w-0 items-center gap-1 text-sm">
            <button
              type="button"
              onClick={() => setWatching(null)}
              className="h-7 truncate rounded-[var(--radius-control)] px-2 text-muted hover:bg-surface-2 hover:text-fg"
            >
              {short(title)}
            </button>
            <span className="text-faint">/</span>
            <span className="truncate px-1 font-medium text-fg">{helperName(helper)}</span>
          </div>
        ) : (
          <Menu
            align="start"
            items={[]}
            list={list}
            trigger={
              <button
                type="button"
                className="flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-sm font-medium text-fg hover:bg-surface-2"
              >
                <span className="truncate">{short(title)}</span>
                <ChevronDown className="size-3.5 shrink-0 text-faint" />
              </button>
            }
          />
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {projectId && helpers.length && !pty ? (
            <HelpersButton
              project={projectId}
              helpers={helpers}
              pictures={pictures}
              onOpen={setWatching}
            />
          ) : null}
          {recordId && !pty ? (
            <Popover
              align="end"
              className="w-[420px]"
              onOpenChange={() => useNewsStore.getState().look(recordId, madeCount)}
              trigger={
                <IconButton
                  icon={Sparkles}
                  label="What this agent made"
                  size="sm"
                  badge={
                    madeCount > madeLooked ? (
                      <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-warn ring-2 ring-bg" />
                    ) : null
                  }
                />
              }
            >
              <MadeList made={made} />
            </Popover>
          ) : null}
          {boardFor ? (
            <IconButton
              icon={LayoutDashboard}
              label={boardOn ? "Close the board" : "Board"}
              size="sm"
              active={boardOn}
              className={cn(boardOn && "text-accent")}
              onClick={() => useDock.getState().showBoard(!boardOn)}
            />
          ) : null}
          <IconButton
            icon={Plus}
            label="New agent here"
            size="sm"
            disabled={starting}
            onClick={() => {
              newChat(here);
              void startHere();
            }}
          />
          <IconButton
            icon={X}
            label="Hide"
            shortcut="Mod+J"
            size="sm"
            onClick={() => toggleDock(false)}
          />
        </div>
      </header>

      {record?.status === "failed" && record.error ? (
        <p className="shrink-0 border-b border-line px-3 py-1.5 font-mono text-xs text-bad">
          {record.error}
        </p>
      ) : null}

      {projectId && pictures.length && !pty ? (
        <PictureRow project={projectId} pictures={pictures} onOpen={openPicture} />
      ) : null}

      {helper && projectId ? (
        <>
          <HelperBar project={projectId} record={helper} onBack={() => setWatching(null)} />
          <SessionTerminal
            key={helper.id}
            record={helper}
            focus
            autoOpen
            className="min-h-0 flex-1"
          />
        </>
      ) : pty ? (
        ptyInfo ? (
          <Xterm key={pty} pty={pty} focus className="min-h-0 flex-1" />
        ) : (
          <Empty text="That terminal is closed." />
        )
      ) : record && full && projectId ? (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-line">
            <SessionBoard key={record.id} session={record.id} />
          </div>
          <Resizable
            id="shell.dock.terminal"
            edge="left"
            size={440}
            min={320}
            max={Math.max(320, Math.round(windowWidth / 2))}
            className="flex flex-col"
          >
            <SessionTerminal
              key={record.id}
              record={record}
              focus
              autoOpen
              className="min-h-0 flex-1"
            />
          </Resizable>
        </div>
      ) : record ? (
        <SessionTerminal
          key={record.id}
          record={record}
          focus
          autoOpen
          className="min-h-0 flex-1"
        />
      ) : current ? (
        <Skeleton lines={4} className="m-3" />
      ) : (
        <Welcome where={place.label} busy={starting} onStart={() => void startHere()} />
      )}

      {record && !pty ? <CommentList session={record.id} /> : null}

      {attached && !pty && !helper ? <AttachedRow work={attached} project={projectId} /> : null}
    </Resizable>
  );
}

const WORK_ICON = { picture: ImageIcon, edit: Film, playable: HandIcon, sound: Music };

/** The Studio work this agent was given, under its terminal; it opens the work. */
function AttachedRow({ work, project }: { work: Attached; project: string | null }) {
  const Icon = WORK_ICON[work.kind];
  const path = work.path;
  return (
    <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-1.5 text-xs">
      <span className="text-faint">Attached</span>
      <button
        type="button"
        disabled={!project || !path}
        onClick={() =>
          project &&
          path &&
          work.kind !== "sound" &&
          openInStudio(project, { kind: work.kind, path })
        }
        className="flex min-w-0 items-center gap-1.5 rounded-[var(--radius-control)] px-1.5 py-0.5 text-fg hover:bg-surface-2 disabled:hover:bg-transparent"
      >
        <Icon className="size-3.5 shrink-0 text-muted" />
        <span className="truncate">{work.name}</span>
      </button>
    </footer>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center px-6 text-center text-xs text-muted">
      {text}
    </div>
  );
}

function Welcome({ where, busy, onStart }: { where: string; busy: boolean; onStart: () => void }) {
  return (
    <div className="grid min-h-0 flex-1 content-center justify-items-center gap-3 overflow-auto px-6 text-center">
      <Sparkles className="size-5 text-iris" />
      <p className="text-sm font-medium text-fg">No agent here yet</p>
      <p className="max-w-[36ch] text-xs text-muted">
        Start one for <span className="text-fg">{where}</span>. It opens right here; type to it like
        a chat. It always knows where you are in Mosim.
      </p>
      <Button size="sm" icon={Plus} loading={busy} onClick={onStart}>
        Start an agent
      </Button>
    </div>
  );
}

/** The window's width, kept up to date (the dock is at most half of it). */
function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setWidth(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return width;
}
