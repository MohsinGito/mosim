import {
  applyClip,
  type BakedMove,
  bakeMove,
  type CurveSet,
  dangleJointNames,
  drawBounds,
  drawList,
  feelTiming,
  type Goal,
  goalsOf,
  type MoveFile,
  mirrorPose,
  type PoseFile,
  type Pt,
  type ResolveRegion,
  Rig,
  ROLES,
  retimePose,
  scaleMove,
  timeOfFrame,
  wrapDeg,
} from "@mosim/runtime/rig";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { create } from "zustand";
import {
  type Box,
  Commentable,
  type Pt as FeedbackPt,
  type Surface,
  useComments,
} from "@/comments";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useDock } from "@/dock/store";
import type { MoveEntry } from "@/generated/MoveEntry";
import {
  AxisField,
  Badge,
  Button,
  confirmDelete,
  Dialog,
  FloatBar,
  FloatDivider,
  IconButton,
  Input,
  InspectorSection,
  Menu,
  type MenuItem,
  NumberField,
  PanelHead,
  PanelToggle,
  PropGrid,
  PropLabel,
  Resizable,
  Segmented,
  Select,
  Slider,
  Switch,
  Tabs,
} from "@/kit";
import {
  Bone,
  Copy,
  FlipHorizontal,
  Hand,
  type IconType,
  MaximizeIcon,
  MoreHorizontal,
  Move,
  Pause,
  Play,
  Plus,
  RefreshIcon,
  RotateCw,
  ScalingIcon,
  ShearIcon,
  SparklesIcon,
  StepForward,
  Trash2,
} from "@/kit/icons";
import { useUndoKeys } from "@/lib/history";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Usages } from "../../shared/Usages";
import { Dopesheet, type SheetRow } from "../animate/Dopesheet";
import { EffectPanel, Stepper } from "../animate/EffectPanel";
import { PinFigure } from "../animate/PinFigure";
import { plainOf, SpacingPicker } from "../animate/SpacingPicker";
import { useBarSlot } from "../animate/slot";
import { useBodyKey, useMoveThumb, usePoseThumbs } from "../animate/thumbs";
import {
  EFFECT_WORDS,
  effectKind,
  FEEL_WORDS,
  GROUPS,
  groupOf,
  KIND_WORDS,
  type PlainSpacing,
  partName,
  poseName,
  ROLE_WORDS,
  roleOf,
  title,
} from "../animate/words";
import { DeleteDialog } from "../DeleteDialog";
import { dropDraft, useDraft } from "../drafts";
import { useWornOutfit } from "../outfits/worn";
import { useLibrary } from "../rig/assets";
import { RigStage, type StageApi, useLive } from "../rig/RigStage";
import type { BodyKit } from "../rig/useBody";
import { JointGizmo, type JointTool } from "./JointGizmo";
import { jointKeyFrames, jointValues, type KeyedChannel, keyJoint, unkeyJoint } from "./keying";

/** Step back: the step-forward glyph, mirrored. */
function StepBack(props: React.ComponentProps<typeof StepForward>) {
  return <StepForward {...props} className={cn(props.className, "-scale-x-100")} />;
}

export { title };

type Category = "all" | "loop" | "action" | "reaction";

/** New move: a gallery of library moves on this character, blank, or ask Mosim in words. */
export function NewMoveDialog({
  open,
  kit,
  bodyKey,
  taken,
  onClose,
  onCreated,
}: {
  open: boolean;
  kit: BodyKit;
  bodyKey: string;
  taken: string[];
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const project = useProjectId();
  const library = useLibrary();
  const select = useApp((s) => s.select);
  const toggleDock = useApp((s) => s.toggleDock);
  const setDraft = useDock((s) => s.setDraft);
  const k = kit.built && kit.template ? kit.built.height / (kit.template.unit || 100) : 1;
  const fits = useMemo(
    () =>
      (library?.moves ?? [])
        .filter((m) => m.template === kit.body?.template)
        .map((m) => {
          const { template: _t, ...rest } = scaleMove(m.data as unknown as MoveFile, k);
          return { name: m.name, data: rest as MoveFile };
        }),
    [library, kit.body?.template, k],
  );
  const [category, setCategory] = useState<Category>("all");
  const [pick, setPick] = useState<string>("blank");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<MoveFile["kind"]>("action");
  const [describe, setDescribe] = useState("");
  useEffect(() => {
    if (open) {
      setPick(fits[0]?.name ?? "blank");
      setName("");
      setDescribe("");
    }
  }, [open, fits[0]?.name]);
  const shown = fits.filter((m) => category === "all" || m.data.kind === category);
  const base = pick === "blank" ? "move" : pick;
  let suggested = base;
  for (let i = 2; taken.includes(suggested); i++) suggested = `${base}-${i}`;
  const create = async () => {
    if (!project || !kit.built || !kit.template) return;
    const n = (name.trim() || suggested).toLowerCase();
    let data: MoveFile;
    if (pick === "blank") {
      data = {
        name: n,
        kind,
        fps: 30,
        length: kind === "loop" ? 60 : 30,
        poses: [{ at: 0, role: "ready" }],
      };
    } else {
      const lib = fits.find((m) => m.name === pick)?.data;
      if (!lib) return;
      data = { ...lib, name: n };
    }
    try {
      await rpc("anim.move.save", { project, id: kit.id, name: n, data: data as never });
      onCreated(n);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const ask = () => {
    if (!describe.trim()) return;
    select({
      ref: `character:${kit.id}`,
      label: kit.id,
      detail: "new move",
      context: "the character's moves",
      section: "animation",
    });
    setDraft(`Make a new move for ${kit.id}: ${describe.trim()}`);
    toggleDock(true);
    requestAnimationFrame(() => document.getElementById("dock-input")?.focus());
    onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="New move"
      description="Pick one to start. You can change everything after."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={create}>
            Create
          </Button>
        </>
      }
    >
      <div className="grid gap-4 p-4">
        <Segmented
          size="sm"
          label="Show"
          value={category}
          onChange={setCategory}
          options={[
            { value: "all", label: "All" },
            { value: "loop", label: "Loops" },
            { value: "action", label: "Actions" },
            { value: "reaction", label: "Reactions" },
          ]}
          className="justify-self-start"
        />
        <div className="grid max-h-[46vh] grid-cols-4 gap-2 overflow-auto">
          {shown.map((m) => (
            <LibraryCard
              key={m.name}
              kit={kit}
              bodyKey={bodyKey}
              name={m.name}
              data={m.data}
              selected={pick === m.name}
              onPick={() => setPick(m.name)}
            />
          ))}
          <button
            type="button"
            onClick={() => setPick("blank")}
            aria-pressed={pick === "blank"}
            className={cn(
              "grid min-h-36 place-items-center content-center gap-1 rounded-[var(--radius-card)] border border-dashed p-2 text-center",
              pick === "blank" ? "border-accent bg-selected" : "border-line-2 hover:border-muted",
            )}
          >
            <Plus className="size-5 text-muted" />
            <span className="text-sm font-medium text-fg">Blank</span>
            <span className="text-2xs text-faint">start from the stance</span>
          </button>
        </div>
        {fits.length === 0 ? (
          <p className="text-xs text-faint">
            No ready-made moves for this kind of body yet: start blank, or describe one below.
          </p>
        ) : null}
        {pick === "blank" ? (
          <Segmented
            size="sm"
            label="Kind"
            value={kind}
            onChange={setKind}
            options={KIND_WORDS.map((w) => ({ value: w.value, label: w.label }))}
            className="justify-self-start"
          />
        ) : null}
        <div className="grid grid-cols-[110px_1fr] items-center gap-2">
          <span className="text-sm text-muted">Name</span>
          <Input
            value={name}
            placeholder={suggested}
            onChange={(e) => setName(e.target.value.toLowerCase())}
            className="font-mono"
          />
          <span className="text-sm text-muted">Or describe it</span>
          <div className="flex gap-2">
            <Input
              value={describe}
              placeholder="a heavy overhead smash"
              onChange={(e) => setDescribe(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && ask()}
            />
            <Button icon={SparklesIcon} disabled={!describe.trim()} onClick={ask}>
              Ask Agent
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function LibraryCard({
  kit,
  bodyKey,
  name,
  data,
  selected,
  onPick,
}: {
  kit: BodyKit;
  bodyKey: string;
  name: string;
  data: MoveFile;
  selected: boolean;
  onPick: () => void;
}) {
  const url = useMoveThumb(kit, bodyKey, data);
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={selected}
      className={cn(
        "relative grid gap-1 overflow-hidden rounded-[var(--radius-card)] border p-2 text-left",
        selected ? "border-accent bg-selected" : "border-line-2 bg-surface-2 hover:border-muted",
      )}
    >
      {data.kind === "loop" ? (
        <RefreshIcon className="absolute top-2 right-2 size-3.5 text-muted" aria-hidden />
      ) : null}
      {url ? (
        <img src={url} alt="" className="h-28 w-full object-contain" />
      ) : (
        <span className="h-28 w-full rounded-[var(--radius-small)] bg-surface-3/50" />
      )}
      <span className="text-sm font-medium text-fg">
        {title(name)} ·{" "}
        <span className="text-muted">{(data.length / (data.fps ?? 30)).toFixed(1)} s</span>
      </span>
    </button>
  );
}

function useMoveDraft(id: string, entry: MoveEntry) {
  const project = useProjectId();
  const saved = entry.data as unknown as MoveFile;
  const write = useCallback(
    async (data: MoveFile) => {
      if (project)
        await rpc("anim.move.save", { project, id, name: entry.name, data: data as never });
    },
    [project, id, entry.name],
  );
  // Written on Save; the file's own changes come in when there is nothing unsaved here.
  const h = useDraft(`${project}/${id}/move/${entry.name}`, saved, write);
  /** `local`: preview only (a drag in progress); the next commit is the undo step. */
  const commit = useCallback(
    (next: MoveFile, local = false) => (local ? h.preview(next) : h.record(next)),
    [h.preview, h.record],
  );
  return {
    draft: h.present,
    commit,
    undo: h.undo,
    redo: h.redo,
    canUndo: h.canUndo,
    canRedo: h.canRedo,
  };
}

/** Whole frames where each joint changes in a move: poses that move it, and its curve keys. */
function keyedFrames(move: MoveFile, timedAt: Map<number, number>): Map<string, Set<number>> {
  const timing = feelTiming(move);
  const out = new Map<string, Set<number>>();
  const add = (name: string, f: number) => {
    const set = out.get(name) ?? new Set<number>();
    set.add(Math.round(f));
    out.set(name, set);
  };
  move.poses.forEach((p, i) => {
    for (const name of Object.keys(goalsOf(p))) add(name, timedAt.get(i) ?? p.at);
  });
  const curves: CurveSet[] = [move.curves ?? {}, ...(move.layers ?? []).map((l) => l.curves)];
  for (const set of curves)
    for (const [joint, chans] of Object.entries(set))
      for (const keys of Object.values(chans ?? {}))
        for (const key of keys ?? []) add(joint, timeOfFrame(key[0], move, timing));
  return out;
}

/** How the motion travels into a pose, in the order a click on the timeline cycles them. */
const SPACING_CYCLE: PlainSpacing[] = ["snap", "smooth", "hold", "linear"];

/**
 * One move open in Animate (doc 19): the character card, the stage, the inspector and the
 * timeline (with the transport). Dragging a dot poses the picked pose; with Auto-key on, dragging
 * between poses adds a pose there first, so posing by hand needs no setup. Big moves stay quick:
 * the timeline's joint rows don't redraw while playing or scrubbing, and while playing only the
 * stage and playhead update.
 */
export function MoveWorkspace({
  kit,
  entry,
  side,
  active = true,
}: {
  kit: BodyKit;
  entry: MoveEntry;
  /** Off while hidden: its shortcuts and selection sleep. */
  active?: boolean;
  /** The character card, told which joint is picked and which the move keys. */
  side: (props: {
    joint: string | null;
    onJoint: (name: string | null) => void;
    keyed: Set<string>;
  }) => ReactNode;
}) {
  const { built, poser, id } = kit;
  const project = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const select = useApp((s) => s.select);
  const barSlot = useBarSlot();
  const { draft: move, commit, undo, redo, canUndo, canRedo } = useMoveDraft(id, entry);
  useUndoKeys({ undo, redo, canUndo, canRedo }, active);
  const fps = move.fps ?? 30;
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(move.kind === "loop");
  const [arcs, setArcs] = useStageView("arcs");
  const [autoKey, setAutoKey] = useStageView("autoKey");
  /** The bones drawn over the art (off: only the picked part and the one under the pointer). */
  const [bones, setBones] = useStageView("bones");
  const [onion, setOnion] = useStageView("onion");
  const [silhouette, setSilhouette] = useStageView("silhouette");
  const [xray, setXray] = useStageView("xray");
  const [fit, setFit] = useState(0);
  /** What F framed (rig space); none frames the whole character. */
  const [focus, setFocus] = useState<{ box: ViewBox; n: number } | null>(null);
  const [frame, setFrame] = useState(0);
  const [poseIndex, setPoseIndex] = useState<number | null>(0);
  /** Shift-click a second pose: the selection spans both (Ask Mosim works on that range). */
  const [rangeTo, setRangeTo] = useState<number | null>(null);
  const [beatIndex, setBeatIndex] = useState<number | null>(null);
  const [joint, setJoint] = useState<string | null>(null);
  /** Pose drags the dots; Move, Turn, Size and Shear pick a part and key it at the frame on screen. */
  const tool = useStageViews((s) => s.tool);
  const setTool = useCallback((t: StageTool) => useStageViews.setState({ tool: t }), []);
  const [filter, setFilter] = useState("all");
  const [deleting, setDeleting] = useState(false);
  /** The inspector shows what is picked, or the whole move. */
  const [tab, setTab] = useState<"picked" | "move">("picked");
  const time = useRef(0);
  /** Comment mode (doc 32): a box drawn on the stage is a comment at the frame on screen. */
  const commenting = useComments((s) => s.on);
  /** The panels around the stage, hidden to give the stage room (kept per machine). */
  const [panels, setPanels] = usePanels();

  const baked = useMemo<BakedMove | null>(() => {
    if (!poser) return null;
    try {
      return bakeMove(poser, move);
    } catch (e) {
      console.error(e);
      return null;
    }
  }, [poser, move]);
  const bodyKey = useBodyKey(kit.body);
  const thumbs = usePoseThumbs(kit, bodyKey, move, baked);
  const rig = useMemo(() => (built ? new Rig(built.rig) : null), [built]);
  const ghost = useMemo(() => (built ? new Rig(built.rig) : null), [built]);
  // The outfit picked in the top bar (or in Scene) is worn on the stage.
  const [outfit, setOutfit] = useWornOutfit(id);
  const outfits = (kit.body?.outfits ?? []).map((o) => o.name);
  useEffect(() => {
    const worn = outfit ? [outfit] : [];
    rig?.wear(worn);
    ghost?.wear(worn);
  }, [rig, ghost, outfit]);

  const range = useMemo(
    () => selectedRange(move.poses, poseIndex, rangeTo),
    [move.poses, poseIndex, rangeTo],
  );
  useEffect(() => {
    if (!active) return;
    select({
      ref: `move:${id}/${move.name}`,
      label: `${id} · ${move.name}`,
      detail: range
        ? `frames ${range.from}–${range.to}`
        : poseIndex !== null
          ? `pose ${poseIndex + 1} at frame ${move.poses[poseIndex]?.at ?? 0}`
          : `frame ${frame}`,
      context: selectionContext(move.poses, range, poseIndex, frame),
    });
  }, [active, id, move.name, poseIndex, frame, move.poses, range, select]);
  // Picking something shows it; picking nothing shows the whole move.
  useEffect(() => {
    setTab(poseIndex !== null || beatIndex !== null || joint ? "picked" : "move");
  }, [poseIndex, beatIndex, joint]);

  const total = baked?.frames ?? move.length;
  // While playing, the playhead lives in `time` (read by the stage, timeline and clock each
  // frame); `frame` catches up when it stops, so the panels around don't redraw every frame.
  const togglePlay = () => {
    if (playing) setFrame(Math.round(time.current * fps));
    else if (time.current >= (baked?.clip.length ?? 0) - 1e-3) time.current = 0;
    setPlaying((p) => !p);
  };
  const liveFrame = useCallback(() => time.current * fps, [fps]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("input, textarea, [role=slider]")) return;
      const k = e.key.toLowerCase();
      if (e.key === "Escape" && commenting) {
        // Comment mode ends on its own.
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && k === "f") {
        // Frame the picked part (and what hangs from it), or the whole character.
        const box = joint && rig && built ? partBox(rig, kit.resolve, joint, built.height) : null;
        setFocus(box ? { box, n: (focus?.n ?? 0) + 1 } : null);
        setFit((n) => n + 1);
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && k in TOOL_KEYS) {
        setTool(TOOL_KEYS[k] ?? "pose");
      } else if ((e.key === "Delete" || e.key === "Backspace") && joint && jointKeys.has(frame)) {
        e.preventDefault();
        commit(unkeyJoint(move, joint, frame));
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        setPlaying(false);
        const f = Math.max(
          0,
          Math.min(total, Math.round(time.current * fps) + (e.key === "ArrowRight" ? 1 : -1)),
        );
        time.current = f / fps;
        setFrame(f);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Timed poses (after feel) by written index, for the playhead and the dopesheet.
  const timedAt = useMemo(() => {
    const m = new Map<number, number>();
    for (const p of baked?.poses ?? []) m.set(p.index, p.at);
    return m;
  }, [baked]);
  const order = useMemo(
    () =>
      move.poses.map((p, i) => ({ p, i, at: timedAt.get(i) ?? p.at })).sort((a, b) => a.at - b.at),
    [move.poses, timedAt],
  );
  const editing =
    !playing && poseIndex !== null && Math.abs(frame - (timedAt.get(poseIndex) ?? -99)) < 0.51;
  const pose = poseIndex !== null ? move.poses[poseIndex] : undefined;
  const solved = baked?.poses.find((p) => p.index === poseIndex);
  const feelSet = Boolean(move.feel && Object.keys(move.feel).length);

  const setPose = (i: number, next: PoseFile, local = false) => {
    commit({ ...move, poses: move.poses.map((p, k) => (k === i ? next : p)) }, local);
  };
  /** The joints a comment box covers at the frame on screen (a spot: the nearest one). */
  const jointsIn = (box: Box): string[] => {
    if (!rig || !built) return [];
    const at = built.rig.joints.map((j, i) => ({ name: j.name, p: rig.origin(i) as FeedbackPt }));
    if (box.w === 0 && box.h === 0) {
      const d = (p: FeedbackPt) => Math.hypot(p[0] - box.x, p[1] - box.y);
      const near = [...at].sort((a, b) => d(a.p) - d(b.p))[0];
      return near ? [near.name] : [];
    }
    return at
      .filter(
        ({ p }) => p[0] >= box.x && p[0] <= box.x + box.w && p[1] >= box.y && p[1] <= box.y + box.h,
      )
      .slice(0, 6)
      .map((j) => j.name);
  };
  const jumpTo = (f: number) => {
    setPlaying(false);
    time.current = f / fps;
    setFrame(Math.round(f));
  };
  // Comment mode stops the move on a whole frame, so a comment is on one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when comment mode comes on
  useEffect(() => {
    if (commenting && active) jumpTo(Math.round(time.current * fps));
  }, [commenting]);
  // A comment drawn on the stage names the move, the frame and the joints under it.
  const commentOn = (api: { toRig: (x: number, y: number) => FeedbackPt }): Surface => ({
    label: `${id}'s move ${move.name}`,
    key: `move:${id}/${move.name}@${frame}`,
    resolve: (_box, local) => {
      const a = api.toRig(local.x, local.y);
      const b = api.toRig(local.x + local.w, local.y + local.h);
      const rigBox: Box = {
        x: Math.round(Math.min(a[0], b[0])),
        y: Math.round(Math.min(a[1], b[1])),
        w: Math.round(Math.abs(b[0] - a[0])),
        h: Math.round(Math.abs(b[1] - a[1])),
      };
      const joints = jointsIn(rigBox);
      const at = `frame ${frame}${fps ? ` (${(frame / fps).toFixed(2)} s)` : ""}`;
      const where =
        rigBox.w === 0 && rigBox.h === 0
          ? `spot at x ${rigBox.x}, y ${rigBox.y}`
          : `box x ${rigBox.x}–${rigBox.x + rigBox.w}, y ${rigBox.y}–${rigBox.y + rigBox.h}`;
      return {
        what: `${joints.length ? `${joints.slice(0, 2).join(", ")} at ` : ""}${at} of ${move.name}`,
        detail: [
          `The move \`move:${id}/${move.name}\` of \`character:${id}\`${total && fps ? `, ${total} frames at ${fps} fps` : ""}; frames count from 0.`,
          `Where: ${at}, ${where} in rig units (y up).`,
          joints.length ? `Joints there: ${joints.join(", ")}.` : "No joint under it.",
        ],
        refs: [`character:${id}`, `move:${id}/${move.name}`],
      };
    },
  });
  const selectPose = (i: number) => {
    setPoseIndex(i);
    setBeatIndex(null);
    jumpTo(timedAt.get(i) ?? move.poses[i]?.at ?? 0);
  };
  /** The pose before or after the playhead. */
  const stepPose = (dir: 1 | -1) => {
    const now = playing ? time.current * fps : frame;
    const hit =
      dir > 0
        ? order.find((o) => o.at > now + 0.5)
        : [...order].reverse().find((o) => o.at < now - 0.5);
    if (hit) selectPose(hit.i);
  };
  /**
   * The key before or after the playhead: a pose, or any joint's own key (imported moves keep
   * their motion as joint keys around a single pose). A pose is picked as well.
   */
  const stepKey = (dir: 1 | -1) => {
    const now = playing ? time.current * fps : frame;
    const frames = new Set<number>(order.map((o) => o.at));
    for (const f of keyed.values()) for (const k of f) frames.add(k);
    const sorted = [...frames].sort((a, b) => a - b);
    const at =
      dir > 0 ? sorted.find((f) => f > now + 0.5) : sorted.reverse().find((f) => f < now - 0.5);
    if (at === undefined) return;
    const pose = order.find((o) => Math.abs(o.at - at) < 0.5);
    if (pose) selectPose(pose.i);
    else jumpTo(at);
  };

  /** Writes a dragged handle into the selected pose as a goal. */
  const dragHandle = (name: string, p: Pt, local: boolean) => {
    if (!poser || !built || !solved || poseIndex === null || !pose) return;
    const h = poser.handle(name);
    if (!h) return;
    poser.apply(solved.state);
    const old = (pose[name] as Goal | undefined) ?? {};
    let goal: Goal;
    if (h.body) {
      const stance = poser.stance();
      poser.apply(stance);
      const [sx, sy] = poser.rig.origin(h.joint);
      const base = poser.rig.angle(h.joint);
      if (name === "hip") {
        goal = { ...old, x: Math.round(p[0] - sx), y: Math.round(p[1] - sy) };
      } else {
        poser.apply(solved.state);
        const [cx, cy] = poser.rig.origin(h.joint);
        const want = (Math.atan2(p[1] - cy, p[0] - cx) * 180) / Math.PI;
        goal = { ...old, turn: Math.round(wrapDeg(want - base)) };
        delete goal.rotate;
      }
    } else {
      const space = built.joint(
        old.in ?? kit.template?.handles.find((x) => x.name === name)?.in ?? "root",
      );
      const at = Math.max(space, 0);
      // The target in the pose's own space (its chest has already turned).
      const to = poser.toSpace(p, at);
      goal = { ...old, to, in: built.rig.joints[at]?.name ?? "root" };
    }
    setPose(poseIndex, { ...pose, [name]: goal }, local);
  };
  /** The picked part's own keys, and its values at the frame on screen. */
  const jointKeys = useMemo(
    () => (joint ? jointKeyFrames(move, joint) : new Set<number>()),
    [move, joint],
  );
  const jointNow = baked && built && joint ? jointValues(baked, built, joint, frame) : null;
  /** Keys the picked part at the frame on screen so it reads `want`. */
  const editJoint = (want: Partial<Record<KeyedChannel, number>>, local = false) => {
    if (!baked || !built || !joint || playing) return;
    commit(keyJoint(move, baked, built, joint, frame, want), local);
  };
  const togglePin = (name: string) => {
    if (!pose || poseIndex === null) return;
    const g = (pose[name] as Goal | undefined) ?? {};
    setPose(poseIndex, { ...pose, [name]: { ...g, pin: !solved?.state.pins.has(name) } });
  };

  function addPose(at: number) {
    if (!baked || !poser) return;
    const exists = move.poses.findIndex((p) => Math.round(p.at) === at);
    if (exists >= 0) {
      selectPose(exists);
      return;
    }
    // A new pose copies the in-between at that frame as joint angles (a breakdown).
    const local = baked.locals[Math.min(baked.locals.length - 1, Math.max(0, at))];
    const next: PoseFile = { at, role: "breakdown", spacing: "smooth" };
    if (local && kit.template) {
      const stance = poser.stance().local;
      for (const ch of kit.template.chains.flat()) {
        const j = built?.joint(ch) ?? -1;
        if (j < 0) continue;
        const d = wrapDeg((local[j * 7 + 2] ?? 0) - (stance[j * 7 + 2] ?? 0));
        if (Math.abs(d) > 0.5) next[ch] = { rotate: Math.round(d) };
      }
    }
    const poses = [...move.poses, next];
    commit({ ...move, poses });
    setPoseIndex(poses.length - 1);
    setBeatIndex(null);
    jumpTo(at);
  }
  function addEffect(at: number) {
    const beats = [...(move.beats ?? []), { at, signal: "hit" }];
    commit({ ...move, beats });
    setBeatIndex(beats.length - 1);
    setPoseIndex(null);
  }

  const handles = poser?.handles ?? [];
  const lookOptions = (handle: string) => {
    const h = poser?.handle(handle);
    if (!h || !rig) return [];
    const names = new Set<string>();
    rig.data.pieces.forEach((p, i) => {
      if (p.joint !== h.joint) return;
      for (const n of rig.data.outfits[0]?.looks.get(i)?.keys() ?? [])
        if (n !== p.name) names.add(n);
    });
    return [...names];
  };

  const swayJoints = useMemo(
    () => new Set((kit.body?.dangles ?? []).flatMap(dangleJointNames)),
    [kit.body?.dangles],
  );
  const keyed = useMemo(() => keyedFrames(move, timedAt), [move, timedAt]);
  const keyedNames = useMemo(() => new Set(keyed.keys()), [keyed]);
  const jointOrder = useMemo(
    () => new Map((kit.body?.joints ?? []).map((j, i) => [j.name, i])),
    [kit.body?.joints],
  );
  const filters = useMemo(
    () => [
      { value: "all", label: "All keyed joints" },
      ...GROUPS.filter((g) => g.id !== "sway" || swayJoints.size > 0).map((g) => ({
        value: g.id,
        label: g.label,
      })),
    ],
    [swayJoints],
  );
  const rows = useMemo<SheetRow[]>(
    () =>
      [...keyed.entries()]
        .filter(([n]) => filter === "all" || groupOf(n, (s) => swayJoints.has(s)) === filter)
        .sort(
          ([a], [b]) =>
            (jointOrder.get(a) ?? 1e9) - (jointOrder.get(b) ?? 1e9) || a.localeCompare(b),
        )
        .map(([n, f]) => ({ id: n, label: partName(n), frames: [...f].sort((a, b) => a - b) })),
    [keyed, filter, swayJoints, jointOrder],
  );

  const beat = beatIndex !== null ? move.beats?.[beatIndex] : undefined;
  const posNumber = order.findIndex((o) => o.i === poseIndex);
  const nextPose = posNumber >= 0 ? order[posNumber + 1] : undefined;
  const notes = poseIndex !== null ? (baked?.notes.get(poseIndex) ?? []) : [];

  const stage = rig ? (
    <RigStage
      rig={rig}
      resolve={kit.resolve}
      pageSource={kit.pageSource}
      panning={tool === "pan"}
      silhouette={silhouette}
      xray={xray}
      live={playing}
      fitKey={`${id}:${fit}`}
      bounds={
        focus
          ? focus.box
          : built
            ? {
                x: -built.height * 0.7,
                y: -built.height * 0.1,
                width: built.height * 1.4,
                height: built.height * 1.25,
              }
            : null
      }
      tick={(dt) => {
        if (!baked) return;
        const length = baked.clip.length;
        if (playing) {
          time.current += dt;
          if (time.current > length) {
            if (loop) time.current %= Math.max(1e-6, length);
            else {
              time.current = length;
              setPlaying(false);
              setFrame(Math.round(length * fps));
            }
          }
        }
        rig.pose();
        rig.dangleWeight = baked.dangleWeight;
        applyClip(rig, baked.clip, Math.min(time.current, length));
        rig.update(dt, playing ? "step" : "hold");
      }}
      layers={() => {
        if (!onion || playing || !baked || !ghost) return [];
        const out = [];
        const sorted = baked.poses.map((p) => p.at);
        const prev = [...sorted].reverse().find((t) => t < frame - 0.5);
        const next = sorted.find((t) => t > frame + 0.5);
        for (const [t, tint] of [
          [prev, [0.55, 0.6, 1, 0.22]],
          [next, [0.75, 0.6, 1, 0.22]],
        ] as const) {
          if (t === undefined) continue;
          ghost.pose();
          applyClip(ghost, baked.clip, t / fps);
          ghost.update(0, "off");
          out.push({ list: drawList(ghost, kit.resolve, { tint: [...tint] }) });
        }
        return out;
      }}
      liveOverlay={!playing}
      overlay={(api) => (
        <>
          <MoveOverlay
            api={api}
            rig={rig}
            baked={baked}
            arcs={arcs}
            editing={tool === "pose" && !playing && (editing || autoKey)}
            onGrab={() => {
              // Auto-key: a drag between poses makes a pose at this frame, then poses it.
              if (!editing) addPose(Math.round(frame));
            }}
            handles={handles.map((h) => ({
              name: h.name,
              joint: h.joint,
              tip: h.tip,
              body: h.body,
            }))}
            pinned={(name) => Boolean(solved?.state.pins.has(name))}
            named={(name) => Boolean(pose?.[name])}
            onDrag={dragHandle}
            onTogglePin={togglePin}
          />
          {tool !== "pose" && tool !== "pan" && !playing && !commenting ? (
            <JointGizmo
              api={api}
              rig={rig}
              tool={tool}
              bones={bones}
              selected={joint && built ? built.joint(joint) : -1}
              values={jointNow}
              onPick={setJoint}
              onEdit={editJoint}
            />
          ) : null}
          {playing ? null : <Commentable surface={commentOn(api)} />}
        </>
      )}
    />
  ) : null;

  const views = [
    ["Ghosts", "Faint copies of the poses before and after", onion, setOnion],
    ["Trails", "The paths the hands and feet travel", arcs, setArcs],
    ["Joints", "See the joints through the art", xray, setXray],
    ["Silhouette", "The character as one flat shape, to read the pose", silhouette, setSilhouette],
  ] as const;
  const picked = beat
    ? `Beat · ${EFFECT_WORDS[effectKind(beat)].label}`
    : pose
      ? `Pose · frame ${pad2(timedAt.get(poseIndex ?? -1) ?? pose.at)}`
      : joint
        ? `Joint · ${partName(joint)}`
        : null;
  const showing = picked ? tab : "move";
  const duplicatePose = () => {
    if (!pose) return;
    const at = Math.min(move.length, Math.round(pose.at) + 4);
    const poses = [...move.poses, { ...pose, at }];
    commit({ ...move, poses });
    setPoseIndex(poses.length - 1);
    jumpTo(at);
  };
  const deletePose = async () => {
    if (poseIndex === null || poseIndex === 0) return;
    if (!(await confirmDelete({ title: `Delete pose ${posNumber + 1}?` }))) return;
    commit({ ...move, poses: move.poses.filter((_, k) => k !== poseIndex) });
    setPoseIndex(0);
  };
  const more: (MenuItem | "separator")[] =
    showing === "move"
      ? [{ label: "Delete move", icon: Trash2, danger: true, onSelect: () => setDeleting(true) }]
      : pose && !beat
        ? [
            { label: "Duplicate pose", icon: Copy, onSelect: duplicatePose },
            {
              label: "Mirror pose",
              icon: FlipHorizontal,
              onSelect: () => poseIndex !== null && setPose(poseIndex, mirrorPose(pose)),
            },
            ...(poseIndex === 0
              ? []
              : [
                  "separator" as const,
                  {
                    label: "Delete pose",
                    icon: Trash2,
                    danger: true,
                    onSelect: () => void deletePose(),
                  },
                ]),
          ]
        : [];

  const transport = (
    <>
      <span className="flex items-center gap-0.5 rounded-[var(--radius-control)] bg-surface-2 p-0.5">
        <IconButton size="sm" icon={StepBack} label="Previous key" onClick={() => stepKey(-1)} />
        <IconButton
          size="sm"
          icon={playing ? Pause : Play}
          label={playing ? "Pause" : "Play"}
          shortcut="Space"
          className="text-accent hover:text-accent"
          active={playing}
          onClick={togglePlay}
        />
        <IconButton size="sm" icon={StepForward} label="Next key" onClick={() => stepKey(1)} />
        <IconButton
          size="sm"
          icon={RefreshIcon}
          label={loop ? "Looping" : "Loop"}
          active={loop}
          onClick={() => setLoop(!loop)}
        />
      </span>
      <span className="font-mono text-xs whitespace-nowrap text-faint tabular-nums">
        <LiveFrame read={liveFrame} on={playing} frame={frame} /> / {pad2(total)} · {fps} fps
      </span>
      {outfits.length ? (
        <Select
          size="sm"
          label="Outfit"
          value={outfit && outfits.includes(outfit) ? outfit : "__base"}
          onChange={(v) => setOutfit(v === "__base" ? null : v)}
          options={[
            { value: "__base", label: "Base look" },
            ...outfits.map((o) => ({ value: o, label: o.replaceAll("_", " ") })),
          ]}
        />
      ) : null}
    </>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {barSlot && active ? createPortal(transport, barSlot) : null}
      {panels.left ? side({ joint, onJoint: setJoint, keyed: keyedNames }) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <section className="relative min-h-[200px] min-w-0 flex-1 bg-bg-2">
            {stage}
            <FloatBar className="top-3 left-3">
              {TOOLS.map((t) =>
                t.icon ? (
                  <IconButton
                    key={t.value}
                    icon={t.icon}
                    label={t.label}
                    shortcut={t.key}
                    active={tool === t.value}
                    onClick={() => setTool(t.value)}
                  />
                ) : null,
              )}
              <FloatDivider />
              <IconButton
                icon={Bone}
                label={bones ? "Hide bones" : "Show bones"}
                active={bones}
                onClick={() => setBones(!bones)}
              />
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={autoKey}
                title={
                  autoKey
                    ? "Auto-key is on: dragging on the stage between poses adds a pose there"
                    : "Auto-key is off: pick a pose to change it"
                }
                onClick={() => setAutoKey(!autoKey)}
                className={cn(autoKey ? "text-accent" : "text-muted")}
              >
                <span className={cn("size-2 rounded-full", autoKey ? "bg-bad" : "bg-faint")} />
                Auto-key
              </Button>
            </FloatBar>
            <FloatBar className="top-3 right-3">
              {views.map(([label, about, on, set]) => (
                <Button
                  key={label}
                  size="sm"
                  variant="ghost"
                  aria-pressed={on}
                  title={about}
                  onClick={() => set(!on)}
                  className={cn(on ? "bg-surface-3 text-fg" : "text-muted")}
                >
                  {label}
                </Button>
              ))}
              <FloatDivider />
              <IconButton
                icon={MaximizeIcon}
                label="Fit to view"
                shortcut="F"
                onClick={() => {
                  setFocus(null);
                  setFit((n) => n + 1);
                }}
              />
            </FloatBar>
            <PanelToggle
              side="left"
              name="the list"
              open={panels.left}
              onToggle={() => setPanels("left")}
            />
            <PanelToggle
              side="right"
              name="the inspector"
              open={panels.right}
              onToggle={() => setPanels("right")}
            />
            <PanelToggle
              side="bottom"
              name="the timeline"
              open={panels.bottom}
              onToggle={() => setPanels("bottom")}
            />
            {commenting && !playing ? (
              <p className="pointer-events-none absolute top-14 left-1/2 z-10 -translate-x-1/2 rounded-full bg-surface/80 px-3 py-1 text-xs text-muted">
                Frame {frame}: draw a box on what is off
              </p>
            ) : null}
          </section>

          <Resizable
            as="aside"
            id="animate.right"
            edge="left"
            size={280}
            min={220}
            max={560}
            outerClassName={cn(!panels.right && "hidden")}
            className="flex flex-col border-l border-line bg-bg"
          >
            <PanelHead
              title={picked ? undefined : title(move.name)}
              actions={
                more.length ? (
                  <Menu
                    trigger={<IconButton size="sm" icon={MoreHorizontal} label="More" />}
                    items={more}
                  />
                ) : null
              }
            >
              {picked ? (
                <Tabs
                  size="sm"
                  value={showing}
                  onChange={setTab}
                  tabs={[
                    { value: "picked", label: picked },
                    { value: "move", label: "Move" },
                  ]}
                  className="min-w-0"
                />
              ) : null}
            </PanelHead>
            <div className="min-h-0 flex-1 overflow-auto">
              {showing === "move" ? (
                <>
                  <FeelSection
                    feel={move.feel}
                    onChange={(key, v, local) =>
                      commit({ ...move, feel: { ...move.feel, [key]: v } }, local)
                    }
                    onReset={() => {
                      const { feel: _f, ...rest } = move;
                      commit(rest);
                    }}
                  />
                  {move.layers?.length ? (
                    <InspectorSection title="Layers">
                      <LayersList move={move} commit={commit} />
                    </InspectorSection>
                  ) : null}
                  <InspectorSection title="Settings">
                    <MoveSettings
                      move={move}
                      fps={fps}
                      commit={commit}
                      onKind={(k) => setLoop(k === "loop")}
                    />
                  </InspectorSection>
                </>
              ) : beat && beatIndex !== null ? (
                <InspectorSection
                  title={`Beat · ${EFFECT_WORDS[effectKind(beat)].label}`}
                  meta={
                    <span className="ml-auto font-mono text-2xs text-faint">
                      frame {pad2(beat.at)}
                    </span>
                  }
                >
                  <EffectPanel
                    beat={beat}
                    fps={fps}
                    joints={built?.rig.joints.map((j) => j.name) ?? []}
                    onChange={(b) =>
                      commit({
                        ...move,
                        beats: (move.beats ?? []).map((x, k) => (k === beatIndex ? b : x)),
                      })
                    }
                    onPreview={() => {
                      time.current = Math.max(0, beat.at - Math.round(fps * 0.4)) / fps;
                      setFrame(Math.round(time.current * fps));
                      setPlaying(true);
                    }}
                    onRemove={async () => {
                      if (
                        !(await confirmDelete({ title: "Remove this effect?", action: "Remove" }))
                      )
                        return;
                      commit({
                        ...move,
                        beats: (move.beats ?? []).filter((_, k) => k !== beatIndex),
                      });
                      setBeatIndex(null);
                    }}
                  />
                </InspectorSection>
              ) : (
                <>
                  {pose && poseIndex !== null ? (
                    <PosePanel
                      pose={pose}
                      number={posNumber + 1}
                      count={order.length}
                      next={nextPose ? { pose: nextPose.p, index: nextPose.i } : null}
                      gap={nextPose ? (nextPose.at - (timedAt.get(poseIndex) ?? pose.at)) / fps : 0}
                      handles={handles.filter((h) => h.chain.length).map((h) => h.name)}
                      pinned={(n) => Boolean(solved?.state.pins.has(n))}
                      lookOptions={lookOptions}
                      notes={notes}
                      onChange={(next) => setPose(poseIndex, next)}
                      onTravel={(s) => {
                        if (nextPose) setPose(nextPose.i, { ...nextPose.p, spacing: s });
                      }}
                      onTogglePin={togglePin}
                    />
                  ) : null}
                  {joint ? (
                    <JointSection
                      name={joint}
                      frame={frame}
                      values={jointNow}
                      keyedHere={jointKeys.has(frame)}
                      onEdit={(want) => editJoint(want)}
                      onUnkey={() => commit(unkeyJoint(move, joint, frame))}
                      frames={[...(keyed.get(joint) ?? [])].sort((a, b) => a - b)}
                      delay={move.offsets?.[joint] ?? 0}
                      onDelay={(n) => {
                        const { [joint]: _old, ...rest } = move.offsets ?? {};
                        const offsets = n ? { ...rest, [joint]: n } : rest;
                        const { offsets: _o, ...base } = move;
                        commit(Object.keys(offsets).length ? { ...base, offsets } : base);
                      }}
                    />
                  ) : null}
                </>
              )}
              <InspectorSection key={`uses-${move.name}`} title="Used in game" defaultOpen={false}>
                <Usages refName={`move:${id}/${move.name}`} empty="Nothing plays it yet." />
              </InspectorSection>
            </div>
          </Resizable>
        </div>

        <Resizable
          id="animate.timeline"
          edge="top"
          size={262}
          min={150}
          max={640}
          className="flex flex-col border-t border-line bg-bg"
          outerClassName={cn(!panels.bottom && "hidden")}
        >
          <Dopesheet
            fps={fps}
            total={total}
            frame={frame}
            liveFrame={liveFrame}
            playing={playing}
            poses={order.map(({ p, i, at }) => ({
              index: i,
              at,
              label: poseName(p),
              selected: poseIndex === i || Boolean(range?.poses.includes(i)),
              locked: feelSet && at !== p.at,
              spacing: plainOf(p.spacing),
              thumb: thumbs.get(i),
            }))}
            rows={rows}
            filter={filter}
            filters={filters}
            onFilter={setFilter}
            selectedRow={joint}
            onSelectRow={setJoint}
            effects={(move.beats ?? []).map((b, i) => ({
              index: i,
              at: b.at,
              kind: effectKind(b),
              label: EFFECT_WORDS[effectKind(b)].label,
              selected: beatIndex === i,
            }))}
            onScrub={(t) => {
              jumpTo(t);
              const hit = move.poses.findIndex(
                (p, i) => Math.abs((timedAt.get(i) ?? p.at) - t) < 0.5,
              );
              setPoseIndex(hit >= 0 ? hit : null);
              setBeatIndex(null);
            }}
            onSelectPose={(i, extend) => {
              if (extend && poseIndex !== null) setRangeTo(i);
              else {
                setRangeTo(null);
                selectPose(i);
              }
            }}
            onRetimePose={(i, t, done) => {
              // Curve, colour and order keys and beats around it stretch with the pose.
              commit(retimePose(move, i, Math.max(1, t)), !done);
              jumpTo(t);
            }}
            onSpacing={(i) => {
              const p = move.poses[i];
              if (!p) return;
              const next =
                SPACING_CYCLE[(SPACING_CYCLE.indexOf(plainOf(p.spacing) as PlainSpacing) + 1) % 4];
              setPose(i, { ...p, spacing: next ?? "smooth" });
            }}
            onStepPose={stepPose}
            onAddPose={addPose}
            onSelectEffect={(i) => {
              setBeatIndex(i);
              setPoseIndex(null);
            }}
            onMoveEffect={(i, t, done) => {
              const beats = (move.beats ?? []).map((b, k) => (k === i ? { ...b, at: t } : b));
              commit({ ...move, beats }, !done);
            }}
            onAddEffect={addEffect}
          />
        </Resizable>
      </div>

      <DeleteDialog
        id={id}
        move={entry.name}
        open={deleting}
        onClose={() => setDeleting(false)}
        onDelete={async () => {
          if (!project) return;
          await rpc("anim.move.delete", { project, id, name: entry.name });
          dropDraft(`${project}/${id}/move/${entry.name}`);
          navigate("characters", [id, "moves"]);
        }}
      />
    </div>
  );
}

const pad2 = (f: number) => String(Math.round(f)).padStart(2, "0");

/** The playhead frame, ticking on its own while the move plays. */
function LiveFrame({ read, on, frame }: { read: () => number; on: boolean; frame: number }) {
  const f = useLive(() => (on ? Math.round(read()) : frame), on);
  return <>{pad2(f)}</>;
}

type PanelSide = "left" | "right" | "bottom";
const PANELS_KEY = "mosim.animate.panels";

/** Which panels around the stage are open, kept per machine; the setter flips one. */
function usePanels(): [Record<PanelSide, boolean>, (side: PanelSide) => void] {
  const [open, setOpen] = useState<Record<PanelSide, boolean>>(() => {
    const all = { left: true, right: true, bottom: true };
    try {
      return { ...all, ...JSON.parse(localStorage.getItem(PANELS_KEY) ?? "{}") };
    } catch {
      return all;
    }
  });
  const flip = (side: PanelSide) =>
    setOpen((o) => {
      const next = { ...o, [side]: !o[side] };
      try {
        localStorage.setItem(PANELS_KEY, JSON.stringify(next));
      } catch {
        // Storage is blocked: the panels just don't stay put.
      }
      return next;
    });
  return [open, flip];
}

type ViewBox = { x: number; y: number; width: number; height: number };

/**
 * A joint's box as drawn now (rig space): its pictures and its children's. A joint with none is
 * framed around its point. At least a tenth of the character's height, so F never zooms to a dot.
 */
function partBox(rig: Rig, resolve: ResolveRegion, name: string, height: number): ViewBox | null {
  const root = rig.data.joints.findIndex((j) => j.name === name);
  if (root < 0) return null;
  // Parents come before children: one pass finds every joint below this one.
  const under = new Set([root]);
  rig.data.joints.forEach((j, i) => {
    if (under.has(j.parent)) under.add(i);
  });
  const list = drawList(rig, resolve, {
    skip: (piece) => !under.has(rig.data.pieces[piece]?.joint ?? -1),
  });
  const o = root * 6;
  const b = drawBounds(list) ?? {
    x: rig.world[o + 4] ?? 0,
    y: rig.world[o + 5] ?? 0,
    width: 0,
    height: 0,
  };
  const min = height * 0.1;
  const w = Math.max(b.width, min);
  const h = Math.max(b.height, min);
  return { x: b.x + (b.width - w) / 2, y: b.y + (b.height - h) / 2, width: w, height: h };
}

/** Pan moves the view; Pose drags the dots; the rest pick a part and key it. */
type StageTool = "pan" | "pose" | JointTool;

/** The stage tool and view toggles, kept while switching between moves. */
type StageViews = {
  tool: StageTool;
  arcs: boolean;
  autoKey: boolean;
  bones: boolean;
  onion: boolean;
  silhouette: boolean;
  xray: boolean;
};
const useStageViews = create<StageViews>(() => ({
  tool: "move",
  arcs: true,
  autoKey: true,
  bones: true,
  onion: true,
  silhouette: false,
  xray: false,
}));
function useStageView(key: Exclude<keyof StageViews, "tool">): [boolean, (on: boolean) => void] {
  const on = useStageViews((s) => s[key]);
  const set = useCallback((v: boolean) => useStageViews.setState({ [key]: v }), [key]);
  return [on, set];
}

/** The stage tools, top to bottom, with their keys. */
const TOOLS: {
  value: StageTool;
  name: string;
  label: string;
  key: string;
  /** Left out of the bar on the stage (still on its key). */
  icon?: IconType;
}[] = [
  { value: "pan", name: "Pan", label: "Pan: drag to move the view", key: "H", icon: Hand },
  { value: "move", name: "Move", label: "Move a part", key: "G", icon: Move },
  { value: "pose", name: "Pose", label: "Pose: drag the dots", key: "P" },
  { value: "rotate", name: "Turn", label: "Turn a part", key: "R", icon: RotateCw },
  { value: "scale", name: "Size", label: "Size a part", key: "S", icon: ScalingIcon },
  { value: "shear", name: "Shear", label: "Shear a part", key: "X", icon: ShearIcon },
];
const TOOL_KEYS: Record<string, StageTool> = Object.fromEntries(
  TOOLS.map((t) => [t.key.toLowerCase(), t.value]),
);

function JointSection({
  name,
  frame,
  values,
  keyedHere,
  onEdit,
  onUnkey,
  frames,
  delay,
  onDelay,
}: {
  name: string;
  frame: number;
  /** Its values at this frame (null while the move bakes). */
  values: Record<KeyedChannel, number> | null;
  /** It has its own key at this frame. */
  keyedHere: boolean;
  onEdit: (want: Partial<Record<KeyedChannel, number>>) => void;
  onUnkey: () => void;
  frames: number[];
  delay: number;
  onDelay: (frames: number) => void;
}) {
  const round = (ch: KeyedChannel) =>
    values
      ? ch.startsWith("scale")
        ? Math.round(values[ch] * 100) / 100
        : Math.round(values[ch] * 10) / 10
      : 0;
  const pair = (a: KeyedChannel, b: KeyedChannel, step: number, suffix?: string) => (
    <div className="grid grid-cols-2 gap-1">
      {([a, b] as const).map((ch, k) => (
        <AxisField
          key={ch}
          axis={k ? "y" : "x"}
          value={round(ch)}
          step={step}
          {...(suffix ? { suffix } : {})}
          onCommit={(v) => onEdit({ [ch]: v })}
        />
      ))}
    </div>
  );
  return (
    <InspectorSection
      title={`Joint · ${partName(name)}`}
      meta={
        frames.length ? (
          <Badge tone="accent" mono>
            {frames.length === 1 ? `keyed at ${pad2(frames[0] ?? 0)}` : `${frames.length} keys`}
          </Badge>
        ) : (
          <Badge>not keyed</Badge>
        )
      }
      actions={
        keyedHere ? (
          <Button size="sm" variant="ghost" onClick={onUnkey}>
            Remove key
          </Button>
        ) : null
      }
    >
      <p className="mb-2 flex items-center gap-2 text-2xs text-faint">
        <span className="truncate font-mono">{name}</span>
        <span className="ml-auto shrink-0">
          {keyedHere ? `Key at frame ${pad2(frame)}` : "Change a value to key it"}
        </span>
      </p>
      <PropGrid>
        {values ? (
          <>
            <PropLabel own={keyedHere}>Turn</PropLabel>
            <NumberField
              label=""
              value={round("rotate")}
              step={1}
              suffix="°"
              onCommit={(v) => onEdit({ rotate: v })}
            />
            <PropLabel own={keyedHere}>Position</PropLabel>
            {pair("x", "y", 1)}
            <PropLabel own={keyedHere}>Size</PropLabel>
            {pair("scaleX", "scaleY", 0.05)}
            <PropLabel own={keyedHere}>Shear</PropLabel>
            {pair("shearX", "shearY", 1, "°")}
          </>
        ) : null}
        <PropLabel own={delay > 0} title="Arrives this many frames after the pose">
          Delay
        </PropLabel>
        <Stepper
          label="Delay"
          value={delay}
          step={1}
          min={0}
          format={(v) => `${v} f`}
          onChange={onDelay}
        />
      </PropGrid>
    </InspectorSection>
  );
}

function FeelSection({
  feel,
  onChange,
  onReset,
}: {
  feel: MoveFile["feel"];
  onChange: (key: keyof NonNullable<MoveFile["feel"]>, value: number, local: boolean) => void;
  onReset: () => void;
}) {
  const own = (f: (typeof FEEL_WORDS)[number]) =>
    Math.abs((feel?.[f.key] ?? f.neutral) - f.neutral) > 1e-3;
  const changed = FEEL_WORDS.some(own);
  return (
    <InspectorSection
      title="Feel"
      meta={<Badge>whole move</Badge>}
      actions={
        changed ? (
          <Button size="sm" variant="ghost" onClick={onReset}>
            Reset
          </Button>
        ) : null
      }
    >
      <PropGrid>
        {FEEL_WORDS.map((f) => {
          const v = feel?.[f.key] ?? f.neutral;
          return (
            <Fragment key={f.key}>
              <PropLabel own={own(f)} title={f.hint}>
                {f.label}
              </PropLabel>
              <div className="flex min-w-0 items-center gap-2" title={f.hint}>
                <Slider
                  label={f.label}
                  value={v}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={(n) => onChange(f.key, n, true)}
                  onCommit={(n) => onChange(f.key, n, false)}
                  className="min-w-0 flex-1"
                />
                <span className="w-9 shrink-0 text-right font-mono text-2xs text-muted tabular-nums">
                  {Math.round(v * 100)}%
                </span>
              </div>
            </Fragment>
          );
        })}
      </PropGrid>
    </InspectorSection>
  );
}

function LayersList({
  move,
  commit,
}: {
  move: MoveFile;
  commit: (next: MoveFile, local?: boolean) => void;
}) {
  const layers = move.layers ?? [];
  if (!layers.length)
    return (
      <p className="text-xs text-faint">
        No layers. Layers add a motion over the whole move, like breathing or a shake.
      </p>
    );
  const set = (i: number, patch: Partial<(typeof layers)[number]>, local = false) =>
    commit({ ...move, layers: layers.map((l, k) => (k === i ? { ...l, ...patch } : l)) }, local);
  return (
    <div className="grid gap-3">
      {layers.map((l, i) => (
        <div key={l.name} className="grid gap-1.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-fg">{title(l.name)}</span>
            <Switch
              label={`${title(l.name)} on`}
              checked={!l.mute}
              onChange={(on) => set(i, { mute: !on })}
            />
          </div>
          <div className="grid grid-cols-[1fr_36px] items-center gap-3">
            <Slider
              label={`${title(l.name)} amount`}
              value={l.weight ?? 1}
              min={0}
              max={2}
              step={0.05}
              onChange={(n) => set(i, { weight: n }, true)}
              onCommit={(n) => set(i, { weight: n })}
            />
            <span className="text-right font-mono text-2xs text-muted">
              {Math.round((l.weight ?? 1) * 100)}%
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The picked pose: what it is, how it travels to the next, pins and hand shapes. */
function PosePanel({
  pose,
  number,
  count,
  next,
  gap,
  handles,
  pinned,
  lookOptions,
  notes,
  onChange,
  onTravel,
  onTogglePin,
}: {
  pose: PoseFile;
  number: number;
  count: number;
  next: { pose: PoseFile; index: number } | null;
  /** Seconds to the next pose. */
  gap: number;
  handles: string[];
  pinned: (name: string) => boolean;
  lookOptions: (handle: string) => string[];
  notes: string[];
  onChange: (pose: PoseFile) => void;
  onTravel: (s: Exclude<PoseFile["spacing"], unknown[] | undefined>) => void;
  onTogglePin: (name: string) => void;
}) {
  const role = roleOf(pose);
  const looks = handles
    .map((h) => ({ h, options: lookOptions(h) }))
    .filter((l) => l.options.length);
  const goals = goalsOf(pose);
  return (
    <>
      <InspectorSection
        title="This pose"
        meta={
          <span className="ml-auto font-mono text-2xs text-faint">
            {number} of {count}
          </span>
        }
      >
        <PropGrid>
          <PropLabel own={Boolean(pose.role)}>Kind</PropLabel>
          <Select
            size="sm"
            label="Kind of pose"
            value={role}
            onChange={(r) => onChange({ ...pose, role: r })}
            options={ROLES.map((r) => ({ value: r, label: ROLE_WORDS[r].label }))}
          />
        </PropGrid>
        <p className="mt-1.5 text-2xs text-faint">{ROLE_WORDS[role].about}</p>
        {notes.length ? (
          <div className="mt-2 grid gap-1 rounded-[var(--radius-control)] border border-warn/40 bg-warn/10 p-2">
            {notes.map((n) => (
              <p key={n} className="text-xs text-warn">
                {n}
              </p>
            ))}
          </div>
        ) : null}
      </InspectorSection>
      <InspectorSection title="Travel to next pose">
        {next ? (
          <SpacingPicker value={next.pose.spacing} seconds={gap} onChange={onTravel} />
        ) : (
          <p className="text-xs text-faint">This is the last pose.</p>
        )}
      </InspectorSection>
      <InspectorSection
        title="Keep in place"
        meta={<span className="ml-auto text-2xs text-faint">tap a hand or foot</span>}
      >
        <PinFigure handles={handles} pinned={pinned} onToggle={onTogglePin} />
      </InspectorSection>
      {looks.length ? (
        <InspectorSection title="Hand shapes">
          <PropGrid>
            {looks.map(({ h, options }) => {
              const g = goals[h];
              return (
                <Fragment key={h}>
                  <PropLabel own={Boolean(g?.look)}>{partName(h)}</PropLabel>
                  <Select
                    size="sm"
                    label={`${partName(h)} shape`}
                    value={g?.look ?? "default"}
                    onChange={(v) => onChange({ ...pose, [h]: { ...(g ?? {}), look: v } })}
                    options={[
                      { value: "default", label: "Open" },
                      ...options.map((l) => ({ value: l, label: title(l) })),
                    ]}
                  />
                </Fragment>
              );
            })}
          </PropGrid>
        </InspectorSection>
      ) : null}
    </>
  );
}

function MoveSettings({
  move,
  fps,
  commit,
  onKind,
}: {
  move: MoveFile;
  fps: number;
  commit: (next: MoveFile, local?: boolean) => void;
  onKind: (kind: MoveFile["kind"]) => void;
}) {
  const kind = KIND_WORDS.find((k) => k.value === move.kind);
  return (
    <div className="grid gap-3">
      <Segmented
        size="sm"
        tone="accent"
        label="Kind of move"
        value={move.kind}
        onChange={(k) => {
          commit({ ...move, kind: k });
          onKind(k);
        }}
        options={KIND_WORDS.map((w) => ({ value: w.value, label: w.label }))}
        className="grid w-full grid-cols-3"
      />
      <PropGrid>
        <PropLabel own>Length</PropLabel>
        <Stepper
          label="Length"
          value={move.length}
          step={1}
          min={1}
          format={(v) => `${v} f · ${(v / fps).toFixed(2)} s`}
          onChange={(n) => commit({ ...move, length: n })}
        />
      </PropGrid>
      <p className="-mt-1.5 text-2xs text-faint">{kind?.hint}</p>
      <div className="flex items-start gap-3">
        <div className="grid gap-0.5">
          <span className="text-xs text-fg">Plays on top of another move</span>
          <span className="text-2xs text-faint">For breathing or a flinch</span>
        </div>
        <span className="ml-auto pt-0.5">
          <Switch
            label="Plays on top of another move"
            checked={Boolean(move.additive)}
            onChange={(on) => {
              const { additive: _a, ...rest } = move;
              commit(on ? { ...rest, additive: true } : rest);
            }}
          />
        </span>
      </div>
    </div>
  );
}

function MoveOverlay({
  api,
  rig,
  baked,
  arcs,
  editing,
  handles,
  pinned,
  named,
  onDrag,
  onGrab,
  onTogglePin,
}: {
  api: StageApi;
  rig: Rig;
  baked: BakedMove | null;
  arcs: boolean;
  editing: boolean;
  handles: { name: string; joint: number; tip: boolean; body: boolean }[];
  pinned: (name: string) => boolean;
  named: (name: string) => boolean;
  onDrag: (name: string, p: Pt, local: boolean) => void;
  /** A handle is picked up (before the first drag). */
  onGrab: () => void;
  onTogglePin: (name: string) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const dragging = useRef<string | null>(null);
  const local = (e: React.PointerEvent): Pt => {
    const r = svg.current?.getBoundingClientRect();
    return api.toRig(e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0));
  };
  const grab = (name: string) => (e: React.PointerEvent) => {
    if (e.altKey) return;
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    dragging.current = name;
    onGrab();
  };
  return (
    <svg
      ref={svg}
      className="absolute inset-0 h-full w-full"
      role="img"
      aria-label="Pose handles"
      onPointerMove={(e) => {
        if (dragging.current && e.buttons === 1) onDrag(dragging.current, local(e), true);
      }}
      onPointerUp={(e) => {
        if (dragging.current) onDrag(dragging.current, local(e), false);
        dragging.current = null;
      }}
    >
      {arcs && baked
        ? [...baked.arcs]
            .filter(([n]) => /hand|foot|tip/.test(n))
            .map(([n, pts]) => (
              <polyline
                key={n}
                points={pts.map((p) => api.toScreen(p).join(",")).join(" ")}
                className={cn(
                  "pointer-events-none fill-none",
                  n.includes("tip") ? "stroke-iris" : "stroke-iris/45",
                )}
                strokeWidth={n.includes("tip") ? 2.25 : 1.5}
                strokeLinecap="round"
              />
            ))
        : null}
      {editing
        ? handles.map((h) => {
            const [x, y] = api.toScreen(h.tip ? rig.tip(h.joint) : rig.origin(h.joint));
            const pin = pinned(h.name);
            return (
              <g key={h.name}>
                {h.body ? (
                  <rect
                    x={x - 6}
                    y={y - 6}
                    width={12}
                    height={12}
                    rx={3}
                    className={cn(
                      "cursor-grab stroke-accent",
                      named(h.name) ? "fill-accent/60" : "fill-bg/60",
                    )}
                    strokeWidth={2}
                    onPointerDown={grab(h.name)}
                  >
                    <title>{`${partName(h.name)}: drag to shift or turn`}</title>
                  </rect>
                ) : (
                  <>
                    {pin ? (
                      <circle
                        cx={x}
                        cy={y}
                        r={12}
                        className="pointer-events-none fill-accent/15 stroke-accent/60"
                        strokeWidth={1}
                      />
                    ) : null}
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: drag a handle; double-click pins it */}
                    <circle
                      cx={x}
                      cy={y}
                      r={7}
                      className={cn(
                        "cursor-grab",
                        pin
                          ? "fill-accent stroke-bg"
                          : named(h.name)
                            ? "fill-accent/60 stroke-accent"
                            : "fill-bg/60 stroke-accent",
                      )}
                      strokeWidth={2}
                      onPointerDown={grab(h.name)}
                      onDoubleClick={() => onTogglePin(h.name)}
                    >
                      <title>
                        {`${partName(h.name)}${pin ? " (pinned)" : ""}: drag to pose, double-click to ${pin ? "unpin" : "pin"}`}
                      </title>
                    </circle>
                  </>
                )}
              </g>
            );
          })
        : null}
    </svg>
  );
}

/** The poses between two selected ones (by frame), or null without a range. */
function selectedRange(
  poses: PoseFile[],
  a: number | null,
  b: number | null,
): { from: number; to: number; poses: number[] } | null {
  if (a === null || b === null || a === b) return null;
  const pa = poses[a]?.at ?? 0;
  const pb = poses[b]?.at ?? 0;
  const from = Math.min(pa, pb);
  const to = Math.max(pa, pb);
  const inside = poses.flatMap((p, i) => (p.at >= from && p.at <= to ? [i] : []));
  return { from, to, poses: inside.sort((x, y) => (poses[x]?.at ?? 0) - (poses[y]?.at ?? 0)) };
}

/** What is selected in a move, in words for the agent (doc 19: "frames 6–12 selected"). */
function selectionContext(
  poses: PoseFile[],
  range: { from: number; to: number; poses: number[] } | null,
  poseIndex: number | null,
  frame: number,
): string {
  const describe = (i: number) => {
    const p = poses[i];
    return p ? `${p.role ?? "pose"} at ${p.at}` : "";
  };
  const joints = (list: number[]) => {
    const names = new Set<string>();
    for (const i of list) for (const k of Object.keys(goalsOf(poses[i] ?? { at: 0 }))) names.add(k);
    return names.size ? `; joints posed there: ${[...names].join(", ")}` : "";
  };
  if (range) {
    return `frames ${range.from}–${range.to} (poses ${range.poses.map(describe).join(", ")})${joints(range.poses)}. Change only these frames.`;
  }
  if (poseIndex !== null && poses[poseIndex]) {
    return `pose ${poseIndex + 1} (${describe(poseIndex)})${joints([poseIndex])}`;
  }
  return `frame ${frame}`;
}
