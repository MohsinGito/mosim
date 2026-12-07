import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useOpenProject } from "@/app/projectActions";
import { showPlanner } from "@/areas/releases/Panels";
import { startSession } from "@/areas/shared/Session";
import { rpc } from "@/data/core";
import { useArt, useConfigs, useProjectId, useReleases, useSessions } from "@/data/project";
import { showInDock } from "@/dock/ask";
import { chatKey, chatSession, useDock } from "@/dock/store";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Skin } from "@/generated/Skin";
import type { SkinCard } from "@/generated/SkinCard";
import type { SkinTarget } from "@/generated/SkinTarget";
import {
  Badge,
  Button,
  Dialog,
  IconButton,
  Input,
  Markdown,
  Segmented,
  Select,
  Textarea,
  type Tone,
} from "@/kit";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Box,
  Camera,
  Check,
  ChevronDown,
  FileText,
  Gauge,
  GlobeIcon,
  type IconType,
  LayoutGrid,
  MessageSquare,
  Music,
  Palette,
  Pencil,
  RefreshCw,
  ScrollText,
  Send,
  Smartphone,
  Sparkles,
  Users,
  X,
  Zap,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import {
  canApprove,
  candidates,
  cardOf,
  isSound,
  nextStep,
  type OptionGroup,
  openSteps,
  optionGroups,
  pickName,
  STEP_INFO,
  STEP_ORDER,
  STEPS,
  type StepId,
  setupTask,
  stepTask,
  storyboard,
  storyboardTask,
} from "./model";
import { SeenSectionPage, useSeen } from "./Seen";
import { SkinCheck } from "./SkinCheck";

export const STATUS_TONE = {
  draft: "neutral",
  approved: "accent",
  building: "iris",
  shipped: "ok",
} as const satisfies Record<Skin["status"], Tone>;

export const STEP_ICON: Record<StepId, IconType> = {
  style: Palette,
  world: GlobeIcon,
  characters: Users,
  props: Box,
  screens: Smartphone,
  feel: Zap,
  words: ScrollText,
  sounds: Music,
  pace: Gauge,
};

/** A skin's picture: its picked style, else its first Before shot. */
export function skinPicture(skin: Skin): string | undefined {
  return (
    cardOf(skin, "style")?.picks[0] ?? skin.before?.shots.find((s) => s.file)?.file ?? undefined
  );
}

/** Share of a skin's steps already decided (or kept), 0–1. */
export function decidedShare(skin: Skin): number {
  if (skin.cards.length === 0) return 0;
  return skin.cards.filter((c) => c.state !== "open").length / skin.cards.length;
}

/** How a step stands, in a word, and its tone. */
export function stepState(card: SkinCard, waiting: number): { label: string; tone: Tone } {
  if (card.state === "approved") return { label: "Decided", tone: "ok" };
  if (card.state === "keep") return { label: "Keep as is", tone: "neutral" };
  if (waiting > 0) return { label: "Pick one", tone: "warn" };
  return { label: "Open", tone: "neutral" };
}

/** A tinted square holding an icon. */
export function IconTile({ icon: Icon, tone = "neutral" }: { icon: IconType; tone?: Tone }) {
  return (
    <span
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)]",
        tone === "accent"
          ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-accent"
          : tone === "ok"
            ? "bg-[color-mix(in_srgb,var(--ok)_14%,transparent)] text-ok"
            : tone === "warn"
              ? "bg-[color-mix(in_srgb,var(--warn)_14%,transparent)] text-warn"
              : "bg-surface-3 text-muted",
      )}
    >
      <Icon className="size-4" />
    </span>
  );
}

/**
 * Tells the skin's agent something: one chat per skin, so it goes to the agent already on it
 * (typed into its CLI, or resumed), or to a new one (`fresh`) that picks up from the skin's doc.
 * The chat opens in Ask Mosim.
 */
export async function tellAgent(
  project: string,
  skin: Skin,
  text: string,
  sessions: SessionRecord[] | undefined,
  fresh = false,
): Promise<boolean> {
  const chat = chatKey(project, `skin:${skin.id}`, "");
  const dock = useDock.getState();
  if (fresh) dock.newChat(chat);
  // Same agent means the last one on this skin, even when the chat was cleared since.
  const current = fresh
    ? undefined
    : (chatSession(chat, sessions, dock.links, dock.fresh) ??
      chatSession(chat, sessions, dock.links, {}));
  const at = Date.now();
  const ask = { text, chips: [skin.path], section: "game", job: "skin" };
  try {
    if (current && (!current.record || current.record.cliSession)) {
      const r = await rpc("session.reply", { project, id: current.id, text, mentions: [] });
      dock.addAsk({ ...ask, session: current.id, turn: r.turns + 1, at });
    } else {
      const record = await startSession({
        project,
        title: `${skin.title}: ${text.slice(0, 60)}`,
        item: chat,
        request: {
          section: "game",
          job: "skin",
          targets: [],
          task: text,
          attachments: [skin.path],
          mentions: [],
          checklist: [],
        },
      });
      if (!record) return false;
      dock.link(chat, record.id);
      dock.addAsk({ ...ask, session: record.id, turn: 1, at });
    }
    showInDock(project, `skin:${skin.id}`);
    return true;
  } catch (e) {
    toast.error((e as Error).message);
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// A new skin: one input in the middle

/** A new skin starts from what the user types; the agent sets it up and makes the first step. */
export function NewSkinStart({ onCreated }: { onCreated: (id: string) => void }) {
  const projectId = useProjectId();
  const openProject = useOpenProject();
  const navigate = useApp((s) => s.navigate);
  const [name, setName] = useState("");
  const [words, setWords] = useState("");
  const [target, setTarget] = useState<SkinTarget>("this");
  const [busy, setBusy] = useState(false);
  const start = async () => {
    const title = name.trim();
    const sentence = words.trim();
    if (!projectId || !title || !sentence) return;
    setBusy(true);
    try {
      const out = await rpc("skin.create", {
        project: projectId,
        skin: { title, sentence, target },
      });
      if (out.root) {
        toast.success("Made a copy of the game", { description: out.root });
        if (await openProject(out.root)) navigate("reskin", [out.skin.id, "style"]);
        return;
      }
      onCreated(out.skin.id);
      await tellAgent(projectId, out.skin, setupTask(out.skin), [], true);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid min-h-full place-items-center px-6 py-10">
      <div className="grid w-full max-w-[640px] gap-4">
        <div className="grid justify-items-center gap-2 text-center">
          <IconTile icon={Palette} tone="accent" />
          <h2 className="font-display text-[22px] leading-7 text-fg">
            What should the new skin be?
          </h2>
          <p className="max-w-[52ch] text-sm text-muted">
            Say it in your own words. The agent sets it up and brings you the first step: a few
            styles, each on your whole game. Then you go part by part.
          </p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
          className="grid gap-2 rounded-[var(--radius-sheet)] border border-line-2 bg-surface p-3 shadow-float"
        >
          <Input
            value={name}
            autoFocus
            aria-label="Skin name"
            onChange={(e) => setName(e.target.value)}
            placeholder="Name it, like Zombies vs Machines"
            className="border-0 bg-transparent font-medium shadow-none"
          />
          <Textarea
            value={words}
            rows={3}
            aria-label="What the skin should be"
            onChange={(e) => setWords(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void start();
              }
            }}
            placeholder="Same game, but zombies. Mushroom zombies fighting junk robots, darker but still funny."
            className="border-0 bg-transparent text-base"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              size="sm"
              value={target}
              onChange={setTarget}
              options={[
                { value: "this" as const, label: "This game" },
                { value: "copy" as const, label: "A copy" },
              ]}
            />
            <span className="min-w-0 flex-1 truncate text-2xs text-faint">
              {target === "copy"
                ? "Mosim copies the game first. A second app can be turned down by Apple as a near-duplicate."
                : "Nothing in the game changes until the reskin's release."}
            </span>
            <Button
              type="submit"
              variant="primary"
              icon={Sparkles}
              loading={busy}
              disabled={!name.trim() || !words.trim()}
            >
              Start
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// A skin's page

export function SkinPage({
  skin,
  step,
  section,
  onOpen,
}: {
  skin: Skin;
  step: StepId | undefined;
  section: string | undefined;
  onOpen: (id?: string) => void;
}) {
  const projectId = useProjectId();
  const [beforeOpen, setBeforeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const tried = useRef(false);
  const takeBefore = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      const out = await rpc("skin.before", { project: projectId, id: skin.id });
      const missed = out.before?.shots.filter((s) => !s.file).length ?? 0;
      if (missed > 0) toast.warning(`${plural(missed, "shot")} couldn't be taken`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // A new skin takes its Before once, right away (free).
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per skin page
  useEffect(() => {
    if (!skin.before && skin.status === "draft" && !tried.current) {
      tried.current = true;
      void takeBefore();
    }
  }, [skin.before, skin.status]);

  // Steps decided in words decide themselves once their work lands: Pace when its doc is
  // written, Story when its doc and storyboard both are. Once per step, so "Take back" sticks.
  const arts = useArt();
  const autoDecided = useRef(new Set<string>());
  const landed = skin.cards
    .filter((c) => c.state === "open" && c.note && skin.status === "draft")
    .filter(
      (c) =>
        c.id === "pace" ||
        (c.id === "words" && storyboard(arts ?? [], skin.id).some((s) => s.image)),
    )
    .map((c) => c.id)
    .join(",");
  useEffect(() => {
    if (!projectId || !landed) return;
    for (const step of landed.split(",")) {
      const key = `${skin.id}/${step}`;
      if (autoDecided.current.has(key)) continue;
      autoDecided.current.add(key);
      rpc("skin.decide", { project: projectId, id: skin.id, step, on: true }).catch((e) =>
        toast.error((e as Error).message),
      );
    }
  }, [landed, projectId, skin.id]);

  const shots = skin.before?.shots.filter((s) => s.file) ?? [];
  return (
    <div className="flex min-h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        {section ? (
          <div className="grid content-start gap-4 px-6 py-5">
            <Button
              size="sm"
              variant="ghost"
              icon={ArrowLeft}
              className="justify-self-start"
              onClick={() => onOpen()}
            >
              {skin.title}
            </Button>
            <SeenSectionPage id={section} skin={skin} />
          </div>
        ) : step ? (
          <StepPage key={step} skin={skin} step={step} onOpen={onOpen} />
        ) : (
          <SkinHome skin={skin} onBefore={() => setBeforeOpen(true)} />
        )}
      </div>
      <Dialog
        open={beforeOpen}
        onOpenChange={setBeforeOpen}
        className="w-[min(880px,92vw)]"
        title="Before"
        description={`How the game looked when this skin started (${plural(shots.length, "shot")}), so old and new sit side by side.`}
      >
        <BeforeStrip skin={skin} busy={busy} onTake={takeBefore} />
      </Dialog>
    </div>
  );
}

/** The skin's steps as cards (today next to what was picked), and how to finish it. */
function SkinHome({ skin, onBefore }: { skin: Skin; onBefore: () => void }) {
  const projectId = useProjectId();
  const releases = useReleases();
  const arts = useArt();
  const seen = useSeen();
  const navigate = useApp((s) => s.navigate);
  const [busy, setBusy] = useState<string | null>(null);
  const release = releases?.releases.find((r) => r.id === skin.release);
  const call = async (what: string, run: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await run();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  // Finish: the user's last notes, then the skin is decided, the options not picked are cleared,
  // and its release plans the redraw (the planner's session).
  const [finishing, setFinishing] = useState(false);
  const [notes, setNotes] = useState(skin.notes);
  const finish = () =>
    projectId &&
    call("finish", async () => {
      if (skin.status === "draft") await rpc("skin.approve", { project: projectId, id: skin.id });
      const record = await rpc("skin.release", { project: projectId, id: skin.id, notes });
      setFinishing(false);
      if (record.item) {
        showPlanner(projectId, record.item, record);
        navigate("releases", [record.item]);
      }
    });
  const adopt = () =>
    projectId &&
    call("adopt", async () => {
      await rpc("skin.adopt", { project: projectId, id: skin.id });
      toast.success("The game's look is now this skin's");
    });
  const next = nextStep(skin);
  const open = openSteps(skin).filter((s) => s !== "style");
  const decided = skin.cards.filter((c) => c.state !== "open").length;
  const pic = skinPicture(skin);
  const status = STEPS.find((s) => s.id === skin.status)?.label ?? skin.status;

  const today = (step: StepId): string | undefined => {
    const sections = STEP_INFO[step].sections;
    if (sections.length === 0) return skin.before?.shots.find((s) => s.file)?.file ?? undefined;
    const items = (seen.data?.sections ?? [])
      .filter((s) => sections.includes(s.id))
      .flatMap((s) => s.items);
    return items.map((i) => i.images[0] ?? i.shots[0]).find(Boolean);
  };

  let bar: { text: ReactNode; action: ReactNode };
  if (skin.status === "draft" || skin.status === "approved") {
    bar = {
      text: !canApprove(skin)
        ? "Start with the style: pick it on your whole game. Then go part by part."
        : open.length > 0
          ? `${plural(open.length, "part")} still open. Decide them, or finish now and they follow the style.`
          : "Everything is decided. Finish, and the agent plans the release that reskins the whole game.",
      action: (
        <>
          {next ? (
            <Button
              icon={ArrowRight}
              onClick={() => navigate("reskin", [skin.id, next])}
              variant={canApprove(skin) && open.length === 0 ? "default" : "primary"}
            >
              {cardOf(skin, next)?.title ?? next}
            </Button>
          ) : null}
          <Button
            variant={next && open.length > 0 ? "default" : "primary"}
            icon={Sparkles}
            disabled={!canApprove(skin)}
            onClick={() => {
              setNotes(skin.notes);
              setFinishing(true);
            }}
          >
            Finish and plan the release
          </Button>
          <Dialog
            open={finishing}
            onOpenChange={(o) => busy !== "finish" && setFinishing(o)}
            title="Finish the reskin"
            description="Anything the planner should know? Options you didn't pick are cleared, and your picks stay."
            footer={
              <Button
                variant="primary"
                icon={Sparkles}
                loading={busy === "finish"}
                onClick={() => void finish()}
              >
                Plan the release
              </Button>
            }
          >
            <div className="p-4">
              <Textarea
                aria-label="Notes for the planner"
                value={notes}
                rows={5}
                autoFocus
                disabled={busy === "finish"}
                placeholder="Optional. Like: keep the hero's scarf red, do the shop screen first."
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </Dialog>
        </>
      ),
    };
  } else {
    bar = {
      text: release
        ? `Release v${release.version} "${release.name}" is ${release.status}. The reskin happens there, task by task.`
        : "Its release isn't on the roadmap any more.",
      action: (
        <>
          {release?.status === "shipped" && skin.target === "this" && skin.status !== "shipped" ? (
            <Button
              variant="primary"
              icon={Palette}
              loading={busy === "adopt"}
              onClick={() => void adopt()}
            >
              Make this the game's look
            </Button>
          ) : null}
          {release ? (
            <Button icon={ArrowRight} onClick={() => navigate("releases", [release.id])}>
              Open the release
            </Button>
          ) : null}
        </>
      ),
    };
  }

  return (
    <div className="grid w-full flex-1 content-start gap-5 px-6 py-5">
      <header className="grid gap-4 rounded-[var(--radius-sheet)] border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center gap-4">
          <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-sheet)] border border-line-2 bg-bg-2 text-faint shadow-raised">
            {pic && projectId ? (
              <img src={fileUrl(projectId, pic)} alt="" className="size-full object-cover" />
            ) : (
              <Palette className="size-6" />
            )}
          </span>
          <div className="grid min-w-0 flex-1 gap-1.5">
            <h2 className="truncate font-display text-[24px] leading-8 text-fg">{skin.title}</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_TONE[skin.status]}>{status}</Badge>
              <Badge>{skin.target === "copy" ? "On a copy" : "On this game"}</Badge>
              <span className="text-xs text-faint tabular-nums">
                {decided} of {skin.cards.length} parts decided
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <SkinDocButton skin={skin} />
            <Button variant="ghost" icon={Camera} onClick={onBefore}>
              Before shots
            </Button>
          </div>
        </div>
        {skin.sentence ? <Brief text={skin.sentence} /> : null}
      </header>

      <div className="sticky top-3 z-[2] flex flex-wrap items-center gap-3 rounded-[var(--radius-sheet)] border border-line bg-bg-2 px-4 py-2.5 shadow-raised">
        <Ring value={decided} max={skin.cards.length} />
        <p className="min-w-0 flex-1 text-sm text-muted">{bar.text}</p>
        <div className="flex items-center gap-1.5">{bar.action}</div>
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3">
        {STEP_ORDER.map((id) => {
          const card = cardOf(skin, id);
          if (!card) return null;
          const waiting = candidates(arts ?? [], skin.id, id).length + card.options.length;
          const state = stepState(card, waiting);
          const before = today(id);
          const after = card.picks.find((p) => !isSound(p));
          const Icon = STEP_ICON[id];
          return (
            <button
              key={id}
              type="button"
              onClick={() => navigate("reskin", [skin.id, id])}
              className={cn(
                "grid overflow-hidden rounded-[var(--radius-sheet)] border border-line bg-surface text-left hover:border-line-2 hover:bg-surface-2",
                id === next && skin.status === "draft" && "border-accent/50",
              )}
            >
              <span className="grid aspect-[2/1] grid-cols-2 gap-px bg-line">
                <Thumb file={before} label="Today" icon={Icon} />
                <Thumb file={after} label={after ? "New" : undefined} icon={Icon} accent />
              </span>
              <span className="flex items-center gap-2 px-3 py-2.5">
                <span className="truncate text-sm font-medium text-fg">{card.title}</span>
                <Badge tone={state.tone} className="ml-auto">
                  {state.label}
                </Badge>
              </span>
            </button>
          );
        })}
      </div>

      {skin.before && (skin.status === "building" || skin.status === "shipped") ? (
        <SkinCheck skin={skin.id} />
      ) : null}
    </div>
  );
}

/** What was asked for: a quiet block, long asks fold to a few lines. */
function Brief({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > 320;
  return (
    <div className="grid gap-1.5 rounded-[var(--radius-card)] bg-bg-2 px-4 py-3">
      <span className="flex items-center gap-1.5 text-2xs font-semibold tracking-wide text-faint uppercase">
        <MessageSquare className="size-3" /> What you asked for
      </span>
      <p className={cn("text-sm leading-6 text-muted", long && !all && "line-clamp-3")}>{text}</p>
      {long ? (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="flex w-fit items-center gap-1 text-xs font-medium text-accent hover:underline"
        >
          {all ? "Show less" : "Show all"}
          <ChevronDown className={cn("size-3 transition-transform", all && "rotate-180")} />
        </button>
      ) : null}
    </div>
  );
}

/** One half of a step's card: a picture, or its icon when there is none yet. */
function Thumb({
  file,
  label,
  icon: Icon,
  accent,
}: {
  file: string | undefined;
  label: string | undefined;
  icon: IconType;
  accent?: boolean;
}) {
  const projectId = useProjectId();
  return (
    <span className="relative grid place-items-center overflow-hidden bg-bg-2 text-faint">
      {file && projectId ? (
        <img
          src={fileUrl(projectId, file)}
          alt=""
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <Icon className="size-5 opacity-50" />
      )}
      {label && file ? (
        <span
          className={cn(
            "absolute top-1.5 left-1.5 rounded-full px-1.5 text-2xs font-semibold",
            accent ? "bg-accent text-accent-fg" : "bg-chrome/80 text-fg",
          )}
        >
          {label}
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// One step

/** The Story step's storyboard: its panels in story order, or how to get one. */
function Storyboard({
  projectId,
  panels,
  hasDoc,
  draft,
  onMake,
  onDoc,
  onOpen,
}: {
  projectId: string;
  panels: ReturnType<typeof storyboard>;
  hasDoc: boolean;
  draft: boolean;
  onMake: () => void;
  onDoc: () => void;
  onOpen: (id: string, file: string) => void;
}) {
  if (panels.length === 0) {
    return (
      <div className="grid place-items-center gap-2 rounded-[var(--radius-card)] border border-dashed border-line-2 px-4 py-6 text-center">
        <p className="text-sm text-faint">
          {hasDoc
            ? "No storyboard yet. The agent draws the story as a few panels here."
            : "Write the story doc first. The storyboard is drawn from it."}
        </p>
        {hasDoc ? (
          draft ? (
            <Button size="sm" variant="iris" icon={LayoutGrid} onClick={onMake}>
              Make storyboard
            </Button>
          ) : null
        ) : (
          <Button size="sm" icon={FileText} onClick={onDoc}>
            Open the doc
          </Button>
        )}
      </div>
    );
  }
  return (
    <section className="grid gap-2">
      <div className="flex items-center gap-2">
        <span className="text-2xs font-semibold tracking-wide text-faint uppercase">
          Storyboard · {plural(panels.length, "panel")}
        </span>
        {draft ? (
          <Button size="sm" variant="ghost" icon={RefreshCw} className="ml-auto" onClick={onMake}>
            Draw it again
          </Button>
        ) : null}
      </div>
      <ol className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
        {panels.map((panel, i) => (
          <li key={panel.request.id} className="grid content-start gap-1.5">
            {panel.image ? (
              <button
                type="button"
                onClick={() => panel.image && onOpen(panel.request.id, panel.image)}
                className="overflow-hidden rounded-[var(--radius-control)] border border-line bg-bg-2 hover:border-line-2"
              >
                <img
                  src={fileUrl(projectId, panel.image)}
                  alt=""
                  className="aspect-video w-full object-cover"
                />
              </button>
            ) : (
              <div className="grid aspect-video place-items-center rounded-[var(--radius-control)] border border-dashed border-line-2 text-2xs text-faint">
                {panel.request.status === "failed" ? "Couldn't draw" : "Drawing…"}
              </div>
            )}
            <p className="text-xs text-muted">
              <span className="mr-1.5 text-faint tabular-nums">{i + 1}</span>
              {panel.request.title}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** One step: today, what there is to pick, what was decided in words, and the ask box. */
function StepPage({
  skin,
  step,
  onOpen,
}: {
  skin: Skin;
  step: StepId;
  onOpen: (id?: string) => void;
}) {
  const projectId = useProjectId();
  const arts = useArt();
  const configs = useConfigs();
  const sessions = useSessions();
  const seen = useSeen();
  const navigate = useApp((s) => s.navigate);
  const openArt = useApp((s) => s.openArt);
  const card = cardOf(skin, step);
  const info = STEP_INFO[step];
  const draft = skin.status === "draft";
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(card?.note ?? "");
  const [ask, setAsk] = useState("");
  const [fresh, setFresh] = useState(false);
  const panels = step === "words" ? storyboard(arts ?? [], skin.id) : [];
  // The Story step's two views: the storyboard, and the doc it's drawn from.
  const [view, setView] = useState<"story" | "doc">(panels.length > 0 ? "story" : "doc");
  useEffect(() => setNote(card?.note ?? ""), [card?.note]);
  if (!card || !projectId) return null;
  const p = projectId;

  const run = async (go: () => Promise<unknown>) => {
    try {
      await go();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  // A step's button is a new job: it always gets a fresh agent. Typed asks follow the toggle.
  const tell = async (text: string, newAgent = fresh) => {
    if (await tellAgent(p, skin, text, sessions, newAgent)) {
      setAsk("");
      setFresh(false);
    }
  };
  const makeOptions = () => void tell(stepTask(skin, step), true);
  const makeStoryboard = () => {
    setView("story");
    void tell(storyboardTask(skin), true);
  };
  const sendAsk = () => {
    const text = ask.trim();
    if (!text) return;
    void tell(`Skin "${skin.title}" (\`.mosim/skins/${skin.id}/\`), step ${card.title}: ${text}`);
  };
  const unpick = (file: string) => run(() => rpc("skin.unpick", { project: p, id: skin.id, file }));
  const keep = (on: boolean) => run(() => rpc("skin.keep", { project: p, id: skin.id, step, on }));
  const decide = (on: boolean) =>
    run(() => rpc("skin.decide", { project: p, id: skin.id, step, on }));
  const saveNote = (text: string, preset?: string) =>
    run(async () => {
      await rpc("skin.note", {
        project: p,
        id: skin.id,
        step,
        note: text,
        ...(preset !== undefined ? { preset } : {}),
      });
      setEditing(false);
    });

  const at = STEP_ORDER.indexOf(step);
  const after = STEP_ORDER[at + 1];
  // The skin's overview, with its steps and Finish.
  const allSteps = () => navigate("reskin", [skin.id]);
  // An option already picked shows once, as the pick (it was copied under the same name).
  const stem = (f: string) => (f.split("/").pop() ?? f).replace(/\.[^.]+$/, "");
  const picked = new Set(card.picks.map(stem));
  const options = [
    ...candidates(arts ?? [], skin.id, step).map((o) => ({
      file: o.image,
      name: pickName(o.request, o.image),
      open: () => openArt(o.request.id, o.image),
    })),
    ...card.options.map((file) => ({ file, name: null, open: undefined })),
  ].filter((o) => !picked.has(o.name ?? stem(o.file)));
  const groups = optionGroups(arts ?? [], skin.id, step, card);
  const sections = (seen.data?.sections ?? []).filter((s) => info.sections.includes(s.id));
  const today =
    info.sections.length === 0
      ? (skin.before?.shots ?? [])
          .filter((s) => s.file)
          .slice(0, 8)
          .map((s) => ({ key: s.ref, file: s.file ?? "", name: s.ref }))
      : sections
          .flatMap((s) => s.items)
          .map((i) => ({ key: i.id, file: i.images[0] ?? i.shots[0] ?? "", name: i.name }))
          .filter((i) => i.file)
          .slice(0, 8);
  const presets =
    configs?.files.flatMap((f) =>
      f.presets.map((pr) => ({ value: `${f.id}/${pr.name}`, label: `${f.name} · ${pr.name}` })),
    ) ?? [];
  const kept = card.state === "keep";
  const decided = card.state === "approved";
  const state = stepState(card, options.length);
  const Icon = STEP_ICON[step];

  return (
    <>
      <div className="grid w-full flex-1 content-start gap-5 px-6 py-5">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={allSteps}>
            All steps
          </Button>
          <span className="text-2xs text-faint tabular-nums">
            Step {at + 1} of {STEP_ORDER.length}
          </span>
          <span className="ml-auto">
            <SkinDocButton skin={skin} />
          </span>
        </div>

        <header className="flex items-start gap-3">
          <IconTile icon={Icon} tone={decided ? "ok" : "accent"} />
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[20px] leading-7 text-fg">{info.question}</h2>
              <Badge tone={state.tone}>{state.label}</Badge>
            </div>
          </div>
        </header>

        {draft ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendAsk();
            }}
            className="grid gap-2 rounded-[var(--radius-sheet)] border border-line-2 bg-surface p-2.5"
          >
            <div className="flex items-center gap-2">
              <Sparkles aria-hidden className="size-3.5 shrink-0 text-iris" />
              <input
                value={ask}
                onChange={(e) => setAsk(e.target.value)}
                placeholder={
                  options.length > 0 || card.picks.length > 0
                    ? "Ask for a change… e.g. “the second one, but less purple”"
                    : "Tell the agent what you want for this step…"
                }
                aria-label="Ask the agent"
                className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-faint focus:outline-none"
              />
              <IconButton icon={Send} label="Send" type="submit" disabled={!ask.trim()} />
            </div>
            <div className="flex items-center gap-2 border-t border-line pt-2 text-2xs text-faint">
              <span className="shrink-0">Send to</span>
              <Segmented
                size="sm"
                value={fresh ? "new" : "same"}
                onChange={(v) => setFresh(v === "new")}
                options={[
                  { value: "same", label: "Same agent" },
                  { value: "new", label: "New agent" },
                ]}
              />
              <span className="truncate">
                {fresh ? "Starts fresh from the skin doc." : "Keeps going where it left off."}
              </span>
              {options.length > 0 || card.picks.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={RefreshCw}
                  className="ml-auto"
                  onClick={makeOptions}
                >
                  More options
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}

        {step === "words" && !kept ? (
          <Segmented<"story" | "doc">
            label="Story view"
            className="justify-self-start"
            value={view}
            onChange={setView}
            options={[
              {
                value: "doc",
                hint: "The new story and names, in words",
                label: (
                  <>
                    <FileText aria-hidden />
                    Doc
                  </>
                ),
              },
              {
                value: "story",
                hint: "The story as a storyboard",
                label: (
                  <>
                    <LayoutGrid aria-hidden />
                    Story
                  </>
                ),
              },
            ]}
          />
        ) : null}

        {step === "words" && !kept && view === "story" ? (
          <Storyboard
            projectId={p}
            panels={panels}
            hasDoc={Boolean(card.note)}
            draft={draft}
            onMake={makeStoryboard}
            onDoc={() => setView("doc")}
            onOpen={(id, file) => openArt(id, file)}
          />
        ) : null}

        {today.length > 0 ? (
          <section className="grid gap-2">
            <div className="flex items-center gap-2">
              <span className="text-2xs font-semibold tracking-wide text-faint uppercase">
                Today
              </span>
              {draft && info.sections.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => onOpen(sections[0]?.id)}
                  disabled={sections.length === 0}
                >
                  Choose what changes
                </Button>
              ) : null}
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2">
              {today.map((t) => (
                <figure key={t.key} className="grid gap-1">
                  <img
                    src={fileUrl(p, t.file)}
                    alt=""
                    className="aspect-square w-full rounded-[var(--radius-control)] border border-line bg-bg-2 object-contain"
                  />
                  <figcaption className="truncate text-2xs text-faint" title={t.name}>
                    {t.name}
                  </figcaption>
                </figure>
              ))}
            </div>
          </section>
        ) : null}

        {!kept && info.picks !== "words" ? (
          <section className="grid gap-2">
            <span className="text-2xs font-semibold tracking-wide text-faint uppercase">
              {groups.length > 1 ? `Pick · ${plural(groups.length, "thing")}` : "Pick one"}
            </span>
            {groups.length === 0 ? (
              <div className="grid place-items-center gap-2 rounded-[var(--radius-card)] border border-dashed border-line-2 px-4 py-6 text-center">
                <p className="text-sm text-faint">
                  Nothing to pick yet. The agent makes 2–3 options here.
                </p>
                {draft ? (
                  <Button size="sm" variant="iris" icon={Sparkles} onClick={makeOptions}>
                    Make options
                  </Button>
                ) : null}
              </div>
            ) : (
              <div className="grid gap-4">
                {groups.map((g) => (
                  <PickGroup
                    key={g.key}
                    group={g}
                    draft={draft}
                    onPick={(o) =>
                      void run(async () => {
                        // One pick per thing: picking another swaps it.
                        for (const old of g.options) {
                          if (old.pick)
                            await rpc("skin.unpick", { project: p, id: skin.id, file: old.pick });
                        }
                        await rpc("skin.pick", {
                          project: p,
                          id: skin.id,
                          step,
                          file: o.file,
                          ...(o.name ? { name: o.name } : {}),
                        });
                      })
                    }
                    onUnpick={(file) => void unpick(file)}
                    onOpen={(o) => (o.request ? openArt(o.request.id, o.file) : undefined)}
                  />
                ))}
              </div>
            )}
          </section>
        ) : null}

        {step === "words" &&
        view === "doc" &&
        draft &&
        !kept &&
        card.note &&
        panels.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-sheet)] border border-iris/40 bg-surface px-4 py-3">
            <LayoutGrid aria-hidden className="size-4 shrink-0 text-iris" />
            <p className="min-w-0 flex-1 text-sm text-muted">
              The story is written. See it as a storyboard next.
            </p>
            <Button variant="iris" icon={Sparkles} onClick={makeStoryboard}>
              Make storyboard
            </Button>
          </div>
        ) : null}

        {!kept && (step !== "words" || view === "doc") ? (
          <section className="grid gap-2.5 rounded-[var(--radius-card)] border border-line bg-bg-2 p-3">
            <div className="flex items-center gap-2">
              <FileText aria-hidden className="size-3.5 shrink-0 text-faint" />
              <span className="text-xs font-semibold text-fg">
                {info.picks === "words" ? "What it is now" : "In the skin doc"}
              </span>
              {decided ? <Badge tone="ok">Decided</Badge> : null}
              {draft && !editing ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={Pencil}
                  className="ml-auto"
                  onClick={() => setEditing(true)}
                >
                  {card.note ? "Edit" : "Write it myself"}
                </Button>
              ) : null}
            </div>
            {editing ? (
              <div className="grid gap-2">
                <Textarea
                  value={note}
                  rows={5}
                  autoFocus
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="What it should be, in your words"
                />
                <div className="flex justify-end gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => void saveNote(note)}>
                    Save
                  </Button>
                </div>
              </div>
            ) : card.note ? (
              <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                <Markdown dense className="max-w-none">
                  {card.note}
                </Markdown>
              </div>
            ) : (
              <p className="text-xs text-faint">
                {info.picks === "words"
                  ? "Nothing written yet."
                  : "Nothing yet. When you pick an option, it's written here for the agents to follow."}
              </p>
            )}
            {info.picks === "words" && draft && !card.note && !editing ? (
              <Button
                size="sm"
                variant="iris"
                icon={Sparkles}
                className="justify-self-start"
                onClick={makeOptions}
              >
                Write it for me
              </Button>
            ) : null}
          </section>
        ) : null}

        {step === "pace" && presets.length > 0 && draft && !kept ? (
          <Select
            size="sm"
            label="Configs preset"
            value={skin.preset ?? "none"}
            onChange={(v) => void saveNote(card.note, v === "none" ? "" : v)}
            options={[{ value: "none", label: "No preset" }, ...presets]}
          />
        ) : null}
      </div>

      <div className="sticky bottom-0 z-[2] flex flex-wrap items-center gap-3 border-t border-line bg-bg-2 px-5 py-2.5">
        <span
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-full border text-2xs tabular-nums",
            decided || kept ? "border-ok/60 text-ok" : "border-line-2 text-faint",
          )}
        >
          {decided || kept ? <Check className="size-3.5" /> : at + 1}
        </span>
        <p className="min-w-0 flex-1 text-sm text-muted">
          {decided
            ? "Decided. Agents follow it in the release."
            : kept
              ? "Kept as it is. The release leaves it alone."
              : step === "style"
                ? "Pick a style. Every part after follows it."
                : "Pick one or two things. The release makes the rest to match."}
        </p>
        {draft && step !== "style" ? (
          <Button size="sm" variant="ghost" onClick={() => void keep(!kept)}>
            {kept ? "Change it" : "Keep as it is"}
          </Button>
        ) : null}
        {draft && !kept && !decided && card.note ? (
          <Button size="sm" icon={Check} onClick={() => void decide(true)}>
            Decide
          </Button>
        ) : null}
        {draft && decided && card.picks.length === 0 ? (
          <Button size="sm" variant="ghost" onClick={() => void decide(false)}>
            Take back
          </Button>
        ) : null}
        {after ? (
          <Button
            variant={decided || kept ? "primary" : "default"}
            onClick={() => navigate("reskin", [skin.id, after])}
          >
            <span className="opacity-60">Next:</span> {cardOf(skin, after)?.title ?? after}
            <ArrowRight aria-hidden strokeWidth={1.75} />
          </Button>
        ) : (
          <Button variant="primary" icon={LayoutGrid} onClick={allSteps}>
            All steps
          </Button>
        )}
      </div>
    </>
  );
}

/** One thing to pick (the hero, a boss): all its options side by side, the pick marked. */
function PickGroup({
  group,
  draft,
  onPick,
  onUnpick,
  onOpen,
}: {
  group: OptionGroup;
  draft: boolean;
  onPick: (o: OptionGroup["options"][number]) => void;
  onUnpick: (file: string) => void;
  onOpen: (o: OptionGroup["options"][number]) => void;
}) {
  const chosen = group.options.some((o) => o.pick) || group.loose.length > 0;
  // Once decided, only the picks stay.
  const shown = draft ? group.options : group.options.filter((o) => o.pick);
  if (shown.length === 0 && group.loose.length === 0) return null;
  return (
    <section className="grid gap-3 rounded-[var(--radius-sheet)] border border-line bg-surface p-4">
      <div className="flex items-center gap-2">
        <h3 className="truncate text-sm font-semibold text-fg">{group.title}</h3>
        {group.options.length > 0 ? (
          <span className="text-2xs text-faint tabular-nums">
            {plural(group.options.length, "option")}
          </span>
        ) : null}
        <span className="ml-auto">
          {chosen ? (
            <Badge tone="ok">
              <Check className="size-3" /> Picked
            </Badge>
          ) : (
            <Badge tone="accent">Pick one</Badge>
          )}
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
        {shown.map((o) => (
          <Option
            key={o.file}
            file={o.file}
            picked={!!o.pick}
            dim={chosen && !o.pick}
            {...(o.request ? { onOpen: () => onOpen(o) } : {})}
            {...(draft && o.pick ? { onUnpick: () => onUnpick(o.pick ?? "") } : {})}
            {...(draft && !o.pick ? { onPick: () => onPick(o) } : {})}
          />
        ))}
        {group.loose.map((file) => (
          <Option
            key={file}
            file={file}
            picked
            {...(draft ? { onUnpick: () => onUnpick(file) } : {})}
          />
        ))}
      </div>
    </section>
  );
}

/** One option to pick, or the pick itself: a picture, or a sound to play. */
function Option({
  file,
  picked,
  dim,
  onPick,
  onUnpick,
  onOpen,
}: {
  file: string;
  picked?: boolean;
  /** Another option of the same thing is picked. */
  dim?: boolean;
  onPick?: () => void;
  onUnpick?: () => void;
  onOpen?: () => void;
}) {
  const projectId = useProjectId();
  if (!projectId) return null;
  const url = fileUrl(projectId, file);
  const name = file.split("/").pop() ?? file;
  return (
    <figure
      className={cn(
        "group relative grid content-start gap-2 rounded-[var(--radius-card)] border bg-bg-2 p-2 transition-opacity",
        picked ? "border-ok ring-2 ring-ok/30" : "border-line hover:border-line-2",
        dim && "opacity-60 hover:opacity-100",
      )}
    >
      {isSound(file) ? (
        <div className="grid aspect-[4/3] place-items-center gap-2 rounded-[var(--radius-control)] bg-bg-2 p-2">
          <Music className="size-6 text-faint" />
          {/* biome-ignore lint/a11y/useMediaCaption: a sound sample has no words to caption */}
          <audio src={url} controls className="w-full" />
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          disabled={!onOpen}
          title={onOpen ? "Open in Art" : undefined}
        >
          <img
            src={url}
            alt=""
            className="aspect-[4/3] w-full rounded-[var(--radius-control)] bg-bg-2 object-contain"
          />
        </button>
      )}
      <figcaption className="flex items-center gap-1.5 px-0.5">
        <span className="min-w-0 flex-1 truncate text-2xs text-faint" title={name}>
          {name}
        </span>
        {picked ? (
          <Badge tone="ok">
            <Check className="size-3" /> Picked
          </Badge>
        ) : onPick ? (
          <Button size="sm" icon={Check} onClick={onPick}>
            {dim ? "Pick instead" : "Pick"}
          </Button>
        ) : null}
      </figcaption>
      {picked && onUnpick ? (
        <IconButton
          icon={X}
          size="sm"
          label="Take back"
          className="absolute top-2 right-2 opacity-0 group-hover:opacity-100"
          onClick={onUnpick}
        />
      ) : null}
    </figure>
  );
}

/** Opens the skin's doc (`skin.md`, every choice so far) in Docs. */
function SkinDocButton({ skin }: { skin: Skin }) {
  const navigate = useApp((s) => s.navigate);
  return (
    <Button
      variant="ghost"
      icon={FileText}
      onClick={() => navigate("design", ["doc", "skins", skin.id])}
    >
      Skin doc
    </Button>
  );
}

// ---------------------------------------------------------------------------------------------
// Small parts

/** How many steps are decided, as a small ring. */
export function Ring({ value, max }: { value: number; max: number }) {
  const share = max > 0 ? value / max : 0;
  return (
    <span
      className="grid size-8 shrink-0 place-items-center rounded-full"
      style={{
        background: `conic-gradient(var(--accent) 0 ${share * 100}%, var(--surface-3) 0)`,
      }}
    >
      <span className="grid size-6 place-items-center rounded-full bg-bg-2 text-[9px] font-bold text-fg tabular-nums">
        {value}/{max}
      </span>
    </span>
  );
}

/** The Before shots: every screen and Scenario as it was, side by side with the new later. */
function BeforeStrip({
  skin,
  busy,
  onTake,
}: {
  skin: Skin;
  busy: boolean;
  onTake: () => Promise<void>;
}) {
  const projectId = useProjectId();
  const before = skin.before;
  const shots = before?.shots.filter((s) => s.file) ?? [];
  const missed = before?.shots.filter((s) => !s.file) ?? [];
  const why = missed.find((s) => s.error)?.error;
  return (
    <div className="grid min-h-0 gap-3 overflow-auto p-4">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-faint tabular-nums">
          {before
            ? `${plural(shots.length, "shot")} · ${plural(before.images.length, "image")} · ${plural(before.words.length, "line")} of words · ${before.taken}`
            : busy
              ? "Taking a shot of every screen and Scenario…"
              : "Not taken yet."}
        </span>
        {skin.status === "draft" ? (
          <Button
            size="sm"
            variant="ghost"
            icon={before ? RefreshCw : Camera}
            loading={busy}
            onClick={() => void onTake()}
          >
            {before ? "Take again" : "Take Before"}
          </Button>
        ) : null}
      </div>
      {before && before.palette.length > 0 ? (
        <div className="flex items-center gap-3">
          <span className="text-2xs font-semibold tracking-wide text-faint uppercase">Colours</span>
          <div className="flex h-5 min-w-0 flex-1 overflow-hidden rounded-[var(--radius-small)] border border-line">
            {before.palette.map((c) => (
              <span key={c} title={c} className="flex-1" style={{ background: c }} />
            ))}
          </div>
        </div>
      ) : null}
      {shots.length > 0 && projectId ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2.5">
          {shots.map((s) => (
            <figure key={s.ref} className="grid gap-1.5">
              <img
                src={fileUrl(projectId, s.file ?? "")}
                alt={s.ref}
                className="aspect-[9/16] w-full rounded-[var(--radius-small)] border border-line bg-bg-2 object-contain"
              />
              <figcaption className="truncate font-mono text-2xs text-faint" title={s.ref}>
                {s.ref}
              </figcaption>
            </figure>
          ))}
        </div>
      ) : null}
      {missed.length > 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-faint">
          <AlertTriangle className="size-3.5 text-warn" />
          {plural(missed.length, "shot")} not taken{why ? `: ${why}` : ""}.
        </p>
      ) : null}
    </div>
  );
}

/** Rows of the left list under an open skin: its steps, each with where it stands. */
export function StepNav({ skin, open }: { skin: Skin; open: StepId | undefined }) {
  const arts = useArt();
  const navigate = useApp((s) => s.navigate);
  const row = (on: boolean) =>
    cn(
      "flex h-7 items-center gap-2 rounded-[var(--radius-control)] px-2 text-left text-sm text-muted hover:bg-surface hover:text-fg",
      on && "bg-selected text-fg hover:bg-selected-2",
    );
  return (
    <div className="mb-1.5 ml-7 grid gap-px">
      {STEP_ORDER.map((id) => {
        const card = cardOf(skin, id);
        if (!card) return null;
        const Icon = STEP_ICON[id];
        const state = stepState(
          card,
          candidates(arts ?? [], skin.id, id).length + card.options.length,
        );
        return (
          <button
            key={id}
            type="button"
            aria-current={open === id || undefined}
            onClick={() => navigate("reskin", [skin.id, id])}
            className={row(open === id)}
          >
            <Icon className="size-3.5 shrink-0" />
            <span className="truncate">{card.title}</span>
            <span
              className={cn(
                "ml-auto shrink-0 text-2xs",
                state.tone === "ok"
                  ? "text-ok"
                  : state.tone === "warn"
                    ? "text-warn"
                    : "text-faint",
              )}
            >
              {card.state === "open" && state.tone !== "warn" ? "" : state.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
