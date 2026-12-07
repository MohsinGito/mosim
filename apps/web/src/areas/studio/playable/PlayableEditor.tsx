import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { AskBox } from "@/areas/shared/AskBox";
import { rpc } from "@/data/core";
import { usePlayables, useProject } from "@/data/project";
import { useRpc } from "@/data/queries";
import { runJob } from "@/dock/ask";
import type { Network } from "@/generated/Network";
import type { PackedFile } from "@/generated/PackedFile";
import type { PlayableDoc } from "@/generated/PlayableDoc";
import type { PlayableState } from "@/generated/PlayableState";
import type { PlayKnob } from "@/generated/PlayKnob";
import type { PlayStep } from "@/generated/PlayStep";
import type { PlayStepKind } from "@/generated/PlayStepKind";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  InspectorSection,
  Menu,
  Meter,
  NumberField,
  PropGrid,
  PropLabel,
  Segmented,
  Select,
  Skeleton,
  SliderField,
  Switch,
  Tabs,
  TreeRow,
} from "@/kit";
import {
  ArrowLeft,
  ArrowRight,
  CodeIcon,
  Crosshair,
  FolderOpen,
  HandIcon,
  ImageIcon,
  LayersIcon,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { openInStudio } from "../formats";
import {
  addStep,
  type KnobScope,
  mb,
  moveStep,
  networkProblem,
  networkState,
  patchStep,
  removeStep,
  STEP_NAMES,
  type StepPatch,
  setKnob,
  shrinkTask,
  stepLine,
  withStore,
} from "./model";

/*
 * The playable editor (plan `studio-content`, Phase 6). A playable is a small copy of a slice of
 * the game; the middle is the real packed playable, live. Settings change at once in the live
 * view (sent to its `mosimPlayable` helper) and are saved to `playable.json`; code changes need
 * a pack, which also makes one file per network, measured and checked against its rules.
 */

type Side = "step" | "picked" | "ad";

export default function PlayableEditor({
  project,
  id,
  head,
}: {
  project: string;
  id: string;
  head: HTMLElement | null;
}) {
  const all = usePlayables();
  const live = all?.find((p) => p.id === id);
  const [state, setState] = useState<PlayableState | null>(null);
  const [doc, setDoc] = useState<PlayableDoc | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [side, setSide] = useState<Side>("step");
  const [picking, setPicking] = useState(false);
  const [packing, setPacking] = useState(false);
  const [network, setNetwork] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const networks = useRpc("playable.networks", {}, { staleTime: Number.POSITIVE_INFINITY }).data;

  // The first open, and whenever the files change on disk (an agent, a pack).
  useEffect(() => {
    let on = true;
    rpc("playable.open", { project, id })
      .then((s) => {
        if (!on) return;
        setState(s);
        setDoc((d) => d ?? s.doc);
        setStep((x) => x ?? s.doc.steps[0]?.id ?? null);
      })
      .catch((e: Error) => on && toast.error(e.message));
    return () => {
      on = false;
    };
  }, [project, id]);
  useEffect(() => {
    if (!live) return;
    setState(live);
    // An agent changed the document: take it unless a save of ours is on its way.
    if (saveTimer.current === undefined) setDoc(live.doc);
  }, [live]);

  const post = useCallback((msg: Record<string, unknown>) => {
    frame.current?.contentWindow?.postMessage({ mosim: "studio", ...msg }, "*");
  }, []);

  // What the live playable says: its step, a pick, the install button.
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as { mosim?: string; t?: string; step?: string; thing?: string };
      if (d?.mosim !== "playable") return;
      if (d.t === "step" && d.step) setStep(d.step);
      else if (d.t === "pick" && d.thing) {
        setPicked(d.thing);
        setSide("picked");
      } else if (d.t === "install")
        toast("Install pressed", { description: "In the ad, this opens the store." });
      else if (d.t === "loaded") post({ t: "pick", on: picking });
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [post, picking]);

  useEffect(() => post({ t: "pick", on: picking }), [picking, post]);

  /** A change: live at once, saved a moment later. */
  const change = (next: PlayableDoc) => {
    setDoc(next);
    post({ t: "doc", doc: next });
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = undefined;
      rpc("playable.save", { project, id, doc: next })
        .then(setState)
        .catch((e: Error) => toast.error(e.message));
    }, 400);
  };
  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  const pack = async (only?: string[]) => {
    setPacking(true);
    try {
      if (saveTimer.current !== undefined && doc) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = undefined;
        await rpc("playable.save", { project, id, doc });
      }
      const out = await rpc("playable.pack", { project, id, ...(only ? { networks: only } : {}) });
      setState(out.state);
      setLoadKey((k) => k + 1);
      for (const n of out.notes) toast.warning(n);
      return out.state;
    } catch (e) {
      toast.error((e as Error).message);
      return null;
    } finally {
      setPacking(false);
    }
  };

  if (!state || !doc) return <Skeleton lines={6} className="p-8" />;
  const nets = networks ?? [];
  const current = doc.steps.find((s) => s.id === step) ?? doc.steps[0];
  const fileOf = (n: string) => state.files.find((f) => f.network === n);
  const wide = doc.orientation === "landscape";
  const ask = (words: string, job: "create" | "tweak" = "tweak") =>
    void runJob({
      section: "studio",
      job,
      title: words.length > 60 ? `${words.slice(0, 57)}…` : words,
      task: `${words}\n\nThe playable is in .mosim/studio/${id}/ (its page in src/, its settings in playable.json). It's a copy: never change the real game.${current ? ` The user is on the "${current.name}" step.` : ""}`,
      targets: [`.mosim/studio/${id}/`],
    });

  const headBar = head
    ? createPortal(
        <div className="flex items-center gap-2">
          <Badge tone="accent">Playable ad</Badge>
          <Segmented
            size="sm"
            label="Shape"
            value={doc.orientation === "landscape" ? "landscape" : "portrait"}
            onChange={(o) => change({ ...doc, orientation: o })}
            options={[
              { value: "portrait", label: "Tall" },
              { value: "landscape", label: "Wide" },
            ]}
          />
          <Button
            size="sm"
            icon={RefreshCw}
            loading={packing}
            disabled={!state.made}
            onClick={() => (state.stale ? void pack() : post({ t: "restart" }))}
          >
            {state.stale ? "Update" : "Restart"}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={Upload}
            disabled={!state.made || packing || doc.networks.length === 0}
            onClick={() =>
              void pack().then((s) => {
                if (!s) return;
                const bad = s.files.filter((f) => networkState(f) === "bad").length;
                if (bad)
                  toast.warning(`${bad} of ${s.files.length} files break their network's rules`);
                else
                  toast.success(
                    `Exported ${s.files.length} file${s.files.length === 1 ? "" : "s"}`,
                  );
              })
            }
          >
            Export {doc.networks.length}
          </Button>
        </div>,
        head,
      )
    : null;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[240px_minmax(0,1fr)_300px]">
      {headBar}
      <aside className="flex min-h-0 flex-col overflow-auto border-line border-r p-2" data-scroll>
        <Group>In this playable</Group>
        {doc.from.map((f) => (
          <TreeRow
            key={f}
            icon={LayersIcon}
            name={f.replace(/^[a-z]+:/, "")}
            badge={<Badge>copy</Badge>}
          />
        ))}
        {doc.things.map((t) => (
          <TreeRow
            key={t.id}
            icon={Crosshair}
            name={t.count ? `${t.label} · ${t.count}` : t.label}
            selected={side === "picked" && picked === t.id}
            onClick={() => {
              setPicked(t.id);
              setSide("picked");
            }}
          />
        ))}
        {doc.from.length + doc.things.length === 0 ? (
          <p className="px-2 py-1 text-2xs text-faint">
            {state.made ? "The agent hasn't listed what's in it." : "Nothing yet."}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => ask("Add more from the game to the playable: ")}
          className="flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-faint text-xs hover:bg-surface-3 hover:text-fg"
        >
          <Plus aria-hidden className="size-3.5" />
          Add from game
        </button>
        <Group>Networks</Group>
        {nets.map((n) => (
          <NetworkRow
            key={n.id}
            network={n}
            on={doc.networks.includes(n.id)}
            file={fileOf(n.id)}
            selected={network === n.id}
            onSelect={() => {
              setNetwork(n.id);
              setSide("ad");
            }}
            onToggle={(on) =>
              change({
                ...doc,
                networks: on
                  ? nets.map((x) => x.id).filter((x) => x === n.id || doc.networks.includes(x))
                  : doc.networks.filter((x) => x !== n.id),
              })
            }
          />
        ))}
      </aside>

      <section className="flex min-h-0 flex-col bg-bg-2">
        <div className="relative grid min-h-0 flex-1 place-items-center p-6 pb-20">
          {!state.made ? (
            <EmptyState
              art="film"
              title="Not made yet"
              action={
                <Button
                  variant="primary"
                  icon={Sparkles}
                  onClick={() =>
                    ask(
                      `Make the playable ad "${doc.name}": a small copy of a slice of the game (pick a short, fun part), with the steps in playable.json.`,
                      "create",
                    )
                  }
                >
                  Have the agent make it
                </Button>
              }
            >
              A playable is a small copy of a slice of your game. The agent copies a level, its
              characters and sounds; the real game is never touched.
            </EmptyState>
          ) : (
            <div
              className={cn(
                "relative max-h-full max-w-full overflow-hidden rounded-[22px] border-[6px] border-bg bg-black shadow-float",
                wide ? "aspect-[16/9] w-[640px]" : "aspect-[9/16] h-full max-h-[560px]",
              )}
            >
              {state.preview ? (
                <iframe
                  key={`${state.packed}-${loadKey}`}
                  ref={frame}
                  title="Live playable"
                  sandbox="allow-scripts"
                  src={`${fileUrl(project, state.preview)}${fileUrl(project, state.preview).includes("?") ? "&" : "?"}t=${state.packed}`}
                  onLoad={() => {
                    post({ t: "doc", doc });
                    post({ t: "pick", on: picking });
                    if (current) post({ t: "goto", step: current.id });
                  }}
                  className="size-full"
                />
              ) : (
                <div className="grid size-full place-items-center p-4 text-center">
                  <Button size="sm" variant="primary" loading={packing} onClick={() => void pack()}>
                    Pack it to play here
                  </Button>
                </div>
              )}
            </div>
          )}
          {state.made ? (
            <div className="absolute top-3 right-3 flex items-center gap-2">
              {state.stale ? <Badge tone="warn">Code changed: Update to see it</Badge> : null}
              <IconButton
                icon={Crosshair}
                label={picking ? "Stop picking" : "Pick a thing in the playable"}
                className={cn(picking && "bg-selected text-fg")}
                onClick={() => setPicking((p) => !p)}
              />
            </div>
          ) : null}
          <div className="absolute inset-x-0 bottom-4 flex justify-center px-6">
            <AskBox
              className="max-w-xl"
              chip={
                side === "picked" && picked
                  ? (doc.things.find((t) => t.id === picked)?.label ?? picked)
                  : current?.name
              }
              placeholder="Ask — “let them nearly fail at 15s”, “make it smaller”, “add a second level”…"
              onSend={(sent) => {
                if (sent.message) ask(sent.message);
                return undefined;
              }}
            />
          </div>
        </div>
        <div className="flex h-24 shrink-0 items-center gap-1.5 overflow-x-auto border-line border-t px-4">
          {doc.steps.map((s, i) => (
            <div key={s.id} className="flex shrink-0 items-center gap-1.5">
              {i > 0 ? <ArrowRight aria-hidden className="size-3 text-faint" /> : null}
              <StepCard
                step={s}
                n={i + 1}
                project={project}
                on={s.id === current?.id && side === "step"}
                onClick={() => {
                  setStep(s.id);
                  setSide("step");
                  post({ t: "goto", step: s.id });
                }}
              />
            </div>
          ))}
          <Menu
            trigger={<IconButton icon={Plus} label="Add a step" />}
            items={(["intro", "play", "moment", "end"] as PlayStepKind[]).map((k) => ({
              label: STEP_NAMES[k],
              onSelect: () => {
                const next = addStep(doc, k, current?.id);
                change(next);
                setStep(
                  next.steps[next.steps.findIndex((x) => x.id === current?.id) + 1]?.id ?? null,
                );
              },
            }))}
          />
        </div>
      </section>

      <aside className="flex min-h-0 flex-col border-line border-l">
        <div className="shrink-0 border-line border-b px-2 py-1.5">
          <Tabs
            value={side}
            onChange={setSide}
            tabs={[
              { value: "step", label: "Step" },
              { value: "picked", label: "Picked" },
              { value: "ad", label: "Whole ad" },
            ]}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-auto" data-scroll>
          {side === "step" && current ? (
            <StepPanel
              project={project}
              id={id}
              doc={doc}
              step={current}
              onChange={change}
              onRemoved={(next) => setStep(next)}
            />
          ) : side === "picked" ? (
            <PickedPanel
              doc={doc}
              picked={picked}
              picking={picking}
              onPick={() => setPicking(true)}
              onChange={change}
            />
          ) : (
            <AdPanel
              id={id}
              doc={doc}
              files={state.files}
              networks={nets}
              network={network ?? doc.networks[0] ?? null}
              onNetwork={setNetwork}
              onChange={change}
            />
          )}
        </div>
      </aside>
    </div>
  );
}

function Group({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-2 pt-3 pb-1 font-semibold text-2xs text-faint uppercase tracking-wide">
      {children}
    </div>
  );
}

function NetworkRow({
  network: n,
  on,
  file,
  selected,
  onSelect,
  onToggle,
}: {
  network: Network;
  on: boolean;
  file: PackedFile | undefined;
  selected: boolean;
  onSelect: () => void;
  onToggle: (on: boolean) => void;
}) {
  const st = networkState(file);
  return (
    <div
      className={cn(
        "flex h-7 items-center gap-2 rounded-[var(--radius-control)] px-2 text-sm",
        selected ? "bg-selected text-fg" : "text-muted hover:bg-surface-3",
      )}
    >
      <Switch checked={on} onChange={onToggle} label={`Pack for ${n.name}`} />
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span className="truncate">{n.name}</span>
        <span className="grow" />
        {on && st === "ok" ? <Badge tone="ok">ok</Badge> : null}
        {on && st === "bad" ? <Badge tone="warn">{networkProblem(file)}</Badge> : null}
      </button>
    </div>
  );
}

function StepCard({
  step: s,
  n,
  project,
  on,
  onClick,
}: {
  step: PlayStep;
  n: number;
  project: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-16 w-40 items-center gap-2 rounded-[var(--radius-card)] border p-1.5 text-left",
        on ? "border-accent/40 bg-selected" : "border-line bg-surface hover:border-line-2",
      )}
    >
      <div className="grid h-[52px] w-[30px] shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] bg-surface-3">
        {s.picture ? (
          <img src={fileUrl(project, s.picture)} alt="" className="size-full object-cover" />
        ) : s.kind === "play" ? (
          <HandIcon aria-hidden className="size-3.5 text-faint" />
        ) : (
          <ImageIcon aria-hidden className="size-3.5 text-faint" />
        )}
      </div>
      <div className="grid min-w-0 gap-0.5">
        <span className="truncate font-semibold text-fg text-xs">
          {n} {s.name}
        </span>
        <span className="line-clamp-2 text-2xs text-muted">{stepLine(s)}</span>
      </div>
    </button>
  );
}

/** One setting by its value's kind: a slider, a number, a choice, words or on/off. */
function KnobField({
  knob: k,
  onChange,
}: {
  knob: PlayKnob;
  onChange: (v: PlayKnob["value"]) => void;
}) {
  const v = k.value;
  if (typeof v === "boolean")
    return (
      <>
        <PropLabel>{k.label}</PropLabel>
        <Switch checked={v} onChange={onChange} label={k.label} />
      </>
    );
  if (k.options.length)
    return (
      <>
        <PropLabel>{k.label}</PropLabel>
        <Select
          size="sm"
          label={k.label}
          value={String(v)}
          onChange={onChange}
          options={k.options.map((o) => ({ value: o, label: o }))}
        />
      </>
    );
  if (typeof v === "number")
    return k.min !== undefined && k.max !== undefined ? (
      <div className="col-span-2">
        <SliderField
          label={k.label}
          value={v}
          min={k.min}
          max={k.max}
          step={k.step ?? (k.max - k.min) / 100}
          onChange={onChange}
          onCommit={onChange}
        />
      </div>
    ) : (
      <>
        <PropLabel>{k.label}</PropLabel>
        <NumberField label={k.label} value={v} step={k.step ?? 1} onCommit={onChange} />
      </>
    );
  return (
    <>
      <PropLabel>{k.label}</PropLabel>
      <Input aria-label={k.label} value={String(v)} onChange={(e) => onChange(e.target.value)} />
    </>
  );
}

function Knobs({
  list,
  scope,
  doc,
  onChange,
}: {
  list: readonly PlayKnob[];
  scope: KnobScope;
  doc: PlayableDoc;
  onChange: (d: PlayableDoc) => void;
}) {
  if (!list.length) return null;
  return (
    <PropGrid>
      {list.map((k) => (
        <KnobField key={k.id} knob={k} onChange={(v) => onChange(setKnob(doc, scope, k.id, v))} />
      ))}
    </PropGrid>
  );
}

const ENDS = [
  { value: "time-or-fail", label: "Time up or player fails" },
  { value: "time", label: "Time up" },
  { value: "fail", label: "Player fails" },
  { value: "goal", label: "Player reaches the goal" },
];

function StepPanel({
  project,
  id,
  doc,
  step: s,
  onChange,
  onRemoved,
}: {
  project: string;
  id: string;
  doc: PlayableDoc;
  step: PlayStep;
  onChange: (d: PlayableDoc) => void;
  onRemoved: (next: string | null) => void;
}) {
  const set = (patch: StepPatch) => onChange(patchStep(doc, s.id, patch));
  const [making, setMaking] = useState(false);
  const levels = doc.from.filter((f) => f.startsWith("scene:")).map((f) => f.slice(6));
  /** The step's picture opens in the picture editor; one is made the first time. */
  const editPicture = async () => {
    if (s.picture) {
      openInStudio(project, { kind: "picture", path: s.picture });
      return;
    }
    setMaking(true);
    try {
      const made = await rpc("picture.create", {
        project,
        format: "social-post",
        name: `${doc.name} ${s.name}`,
      });
      onChange(patchStep(doc, s.id, { picture: made.image }));
      openInStudio(project, { kind: "picture", path: made.image });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setMaking(false);
    }
  };
  const i = doc.steps.findIndex((x) => x.id === s.id);
  return (
    <>
      <InspectorSection
        title={STEP_NAMES[s.kind]}
        actions={
          <>
            <IconButton
              icon={ArrowLeft}
              size="sm"
              label="Earlier"
              disabled={i === 0}
              onClick={() => onChange(moveStep(doc, s.id, -1))}
            />
            <IconButton
              icon={ArrowRight}
              size="sm"
              label="Later"
              disabled={i === doc.steps.length - 1}
              onClick={() => onChange(moveStep(doc, s.id, 1))}
            />
            <IconButton
              icon={Trash2}
              size="sm"
              label="Remove the step"
              disabled={doc.steps.length <= 1}
              onClick={() => {
                const next = removeStep(doc, s.id);
                onChange(next);
                onRemoved(next.steps[Math.min(i, next.steps.length - 1)]?.id ?? null);
              }}
            />
          </>
        }
      >
        <PropGrid>
          <PropLabel>Name</PropLabel>
          <Input
            aria-label="Step name"
            value={s.name}
            onChange={(e) => set({ name: e.target.value })}
          />
          {s.kind === "play" ? (
            <>
              <PropLabel>Level</PropLabel>
              {levels.length ? (
                <Select
                  size="sm"
                  label="Level"
                  value={s.level ?? levels[0] ?? ""}
                  onChange={(level) => set({ level })}
                  options={levels.map((l) => ({ value: l, label: `${l} (copy)` }))}
                />
              ) : (
                <Input
                  aria-label="Level"
                  value={s.level ?? ""}
                  placeholder="Not set"
                  onChange={(e) => set({ level: e.target.value || undefined })}
                />
              )}
              <PropLabel>Difficulty</PropLabel>
              <Segmented
                size="sm"
                label="Difficulty"
                value={s.difficulty ?? "easy"}
                onChange={(difficulty) => set({ difficulty })}
                options={[
                  { value: "easy", label: "Easy" },
                  { value: "normal", label: "Normal" },
                  { value: "real", label: "Real" },
                ]}
              />
              <PropLabel>Ends when</PropLabel>
              <Select
                size="sm"
                label="Ends when"
                value={s.ends ?? "time-or-fail"}
                onChange={(ends) => set({ ends })}
                options={ENDS}
              />
            </>
          ) : null}
          {s.kind !== "end" ? (
            <>
              <PropLabel>Length</PropLabel>
              <Segmented
                size="sm"
                label="Length"
                value={String(s.seconds ?? "")}
                onChange={(v) => set({ seconds: Number(v) })}
                options={(s.kind === "play" ? [10, 20, 30] : [2, 3, 5]).map((n) => ({
                  value: String(n),
                  label: `${n}s`,
                }))}
              />
            </>
          ) : null}
          <PropLabel>Then go to</PropLabel>
          <Select
            size="sm"
            label="Then go to"
            value={s.next ?? "__next"}
            onChange={(v) => set({ next: v === "__next" ? undefined : v })}
            options={[
              { value: "__next", label: "The next step" },
              ...doc.steps
                .filter((x) => x.id !== s.id)
                .map((x) => ({ value: x.id, label: `${doc.steps.indexOf(x) + 1} · ${x.name}` })),
            ]}
          />
        </PropGrid>
      </InspectorSection>
      <InspectorSection title="Help">
        <PropGrid>
          <PropLabel>Tap hint</PropLabel>
          <Switch checked={s.hint} onChange={(hint) => set({ hint })} label="Tap hint" />
          <PropLabel>Text</PropLabel>
          <Input
            aria-label="Text on screen"
            value={s.text ?? ""}
            placeholder="None"
            onChange={(e) => set({ text: e.target.value || undefined })}
          />
        </PropGrid>
      </InspectorSection>
      {s.knobs.length ? (
        <InspectorSection title="Feel">
          <Knobs list={s.knobs} scope={{ step: s.id }} doc={doc} onChange={onChange} />
        </InspectorSection>
      ) : null}
      {s.kind === "intro" || s.kind === "end" ? (
        <InspectorSection title="Picture">
          <div className="grid gap-2 px-3 pb-3">
            {s.picture ? (
              <img
                src={fileUrl(project, s.picture)}
                alt=""
                className="max-h-40 rounded-[var(--radius-control)] object-contain"
              />
            ) : null}
            <Button
              size="sm"
              icon={ImageIcon}
              loading={making}
              className="justify-self-start"
              onClick={() => void editPicture()}
            >
              {s.picture
                ? `Edit ${s.name.toLowerCase()} in the picture editor`
                : `Make the ${s.name.toLowerCase()} picture`}
            </Button>
          </div>
        </InspectorSection>
      ) : null}
      <More id={id} />
    </>
  );
}

function PickedPanel({
  doc,
  picked,
  picking,
  onPick,
  onChange,
}: {
  doc: PlayableDoc;
  picked: string | null;
  picking: boolean;
  onPick: () => void;
  onChange: (d: PlayableDoc) => void;
}) {
  const t = doc.things.find((x) => x.id === picked);
  if (!t)
    return (
      <div className="grid gap-3 p-4 text-muted text-sm">
        <p>Click a thing in the playable, or in the list on the left, to change it here.</p>
        {!picking ? (
          <Button size="sm" icon={Crosshair} className="justify-self-start" onClick={onPick}>
            Pick in the playable
          </Button>
        ) : null}
      </div>
    );
  return (
    <InspectorSection title={t.count ? `${t.label} · ${t.count}` : t.label}>
      {t.knobs.length ? (
        <Knobs list={t.knobs} scope={{ thing: t.id }} doc={doc} onChange={onChange} />
      ) : (
        <p className="px-3 pb-3 text-2xs text-faint">
          It has no settings. Ask the agent to add some.
        </p>
      )}
    </InspectorSection>
  );
}

function AdPanel({
  id,
  doc,
  files,
  networks,
  network,
  onNetwork,
  onChange,
}: {
  id: string;
  doc: PlayableDoc;
  files: readonly PackedFile[];
  networks: readonly Network[];
  network: string | null;
  onNetwork: (n: string) => void;
  onChange: (d: PlayableDoc) => void;
}) {
  const net = networks.find((n) => n.id === network);
  const file = files.find((f) => f.network === network);
  const max = net?.maxBytes ?? null;
  const on = doc.networks.filter((n) => networks.some((x) => x.id === n));
  return (
    <>
      <InspectorSection title="Playable">
        <PropGrid>
          <PropLabel>Name</PropLabel>
          <Input
            aria-label="Name"
            value={doc.name}
            onChange={(e) => onChange({ ...doc, name: e.target.value })}
          />
          <PropLabel>App Store</PropLabel>
          <Input
            aria-label="App Store link"
            placeholder="https://apps.apple.com/…"
            value={doc.store.ios ?? ""}
            onChange={(e) => onChange(withStore(doc, "ios", e.target.value))}
          />
          <PropLabel>Google Play</PropLabel>
          <Input
            aria-label="Google Play link"
            placeholder="https://play.google.com/…"
            value={doc.store.android ?? ""}
            onChange={(e) => onChange(withStore(doc, "android", e.target.value))}
          />
        </PropGrid>
      </InspectorSection>
      {doc.knobs.length ? (
        <InspectorSection title="Settings">
          <Knobs list={doc.knobs} scope="ad" doc={doc} onChange={onChange} />
        </InspectorSection>
      ) : null}
      <InspectorSection title="File size">
        <div className="grid gap-2 px-3 pb-3">
          {on.length > 1 ? (
            <Select
              size="sm"
              label="Network"
              value={network ?? on[0] ?? ""}
              onChange={onNetwork}
              options={on.map((n) => ({
                value: n,
                label: networks.find((x) => x.id === n)?.name ?? n,
              }))}
            />
          ) : null}
          {!net ? (
            <p className="text-2xs text-faint">Pick a network on the left.</p>
          ) : !file ? (
            <p className="text-2xs text-faint">Not packed for {net.name} yet: press Export.</p>
          ) : (
            <>
              <div className="flex items-baseline justify-between text-xs">
                <span className="text-fg tabular-nums">{mb(file.bytes)}</span>
                <span className="text-faint">
                  {max === null ? `${net.name} states no limit` : `${net.name} limit ${mb(max)}`}
                </span>
              </div>
              {max !== null ? <Meter value={file.bytes} max={max} tone="ok" /> : null}
              <span className="text-2xs text-faint tabular-nums">
                Pictures {mb(file.parts.pictures)} · Sound {mb(file.parts.sound)} · Code{" "}
                {mb(file.parts.code)}
                {file.parts.video ? ` · Video ${mb(file.parts.video)}` : ""}
                {file.parts.fonts ? ` · Fonts ${mb(file.parts.fonts)}` : ""}
              </span>
              <ul className="grid gap-0.5 text-2xs">
                {file.checks.map((c) => (
                  <li key={c.label} className={c.ok ? "text-muted" : "text-warn"}>
                    {c.ok ? "✓" : "✗"} {c.label}
                  </li>
                ))}
              </ul>
              {max !== null && file.bytes > max ? (
                <Button
                  size="sm"
                  icon={Sparkles}
                  className="justify-self-start"
                  onClick={() =>
                    void runJob({
                      section: "studio",
                      job: "tweak",
                      title: `Shrink ${doc.name} for ${net.name}`,
                      task: shrinkTask(id, file, max, net.name),
                      targets: [`.mosim/studio/${id}/`],
                    })
                  }
                >
                  Shrink to fit
                </Button>
              ) : null}
            </>
          )}
          {net ? (
            <>
              <ul className="grid gap-0.5 pt-1 text-2xs text-faint">
                {net.mraid ? <li>Runs in MRAID {net.mraid}</li> : null}
                <li>{net.package === "zip" ? "One zip" : "One HTML file"}</li>
                {net.rules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <a
                href={net.source}
                target="_blank"
                rel="noreferrer"
                className="text-2xs text-accent hover:underline"
              >
                Where {net.name}'s rules come from
              </a>
            </>
          ) : null}
        </div>
      </InspectorSection>
      <More id={id} />
    </>
  );
}

function More({ id }: { id: string }) {
  const info = useProject();
  const navigate = useApp((s) => s.navigate);
  const folder = `.mosim/studio/${id}`;
  return (
    <InspectorSection title="More" defaultOpen={false}>
      <div className="grid justify-items-start gap-1.5 px-3 pb-3">
        <Button
          size="sm"
          variant="ghost"
          icon={CodeIcon}
          onClick={() => navigate("code", [], { file: `${folder}/src/index.html` })}
        >
          Open code
        </Button>
        {info && window.mosim ? (
          <Button
            size="sm"
            variant="ghost"
            icon={FolderOpen}
            onClick={() => void window.mosim?.reveal(`${info.root}/${folder}/out`)}
          >
            Show the files
          </Button>
        ) : null}
        <span className="text-2xs text-faint">
          A copy of a slice of the game. The real game is never touched.
        </span>
      </div>
    </InspectorSection>
  );
}
