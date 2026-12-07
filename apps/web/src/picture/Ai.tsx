import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useRpc } from "@/data/queries";
import type { AiJob } from "@/generated/AiJob";
import type { AiTool } from "@/generated/AiTool";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PictureAiParams } from "@/generated/PictureAiParams";
import {
  Button,
  Dialog,
  InspectorSection,
  Menu,
  type MenuItem,
  NumberField,
  PropGrid,
  PropLabel,
  Segmented,
  Select,
  Spinner,
  Textarea,
} from "@/kit";
import { Sparkles } from "@/kit/icons";
import { blobBase64 } from "@/lib/image";
import type { PictureEngine, Selection } from "./engine/engine";

/*
 * AI tools in the picture editor (plan `studio-content`, Phase 4). Each runs as a job of the
 * picture: the art agent (the user's own Codex) or a paid provider makes it, and it lands as new
 * layers (the subject as a mask) that say what made them and what they cost. The layer it worked
 * on is hidden, never changed.
 */

interface ToolInfo {
  id: AiTool;
  name: string;
  /** What it does, in a few words. */
  tip: string;
  /** Works on one layer only. */
  layer?: boolean;
  /** Works on a layer or the whole picture. */
  either?: boolean;
  /** Words: needed, optional, or none. */
  words?: "need" | "may";
  placeholder?: string;
}

export const AI_TOOLS: ToolInfo[] = [
  {
    id: "remove-background",
    name: "Remove background",
    tip: "Keeps the subject on a see-through background",
    layer: true,
  },
  {
    id: "subject",
    name: "Select subject",
    tip: "Hides all but the subject, through the layer's mask",
    layer: true,
  },
  {
    id: "fill",
    name: "Fill selection",
    tip: "Redraws what's selected so it blends in",
    words: "may",
    placeholder: "What goes there (optional): “clouds”, “nothing, just the background”",
  },
  {
    id: "extend",
    name: "Extend canvas",
    tip: "More room, with the scene carried on past the edges",
    words: "may",
    placeholder: "What's out there (optional)",
  },
  { id: "upscale", name: "Upscale", tip: "The layer at a higher resolution", layer: true },
  {
    id: "restyle",
    name: "Restyle",
    tip: "The same thing in another look",
    either: true,
    words: "need",
    placeholder: "The look: “night time, cold blue light”, “pixel art, 16 colours”",
  },
  {
    id: "variations",
    name: "Variations",
    tip: "Other takes, the first one shown",
    either: true,
    words: "may",
    placeholder: "What to vary (optional)",
  },
  {
    id: "make",
    name: "Make from words",
    tip: "A new picture from a description",
    words: "need",
    placeholder: "What to make: “a glowing red gem, painted, transparent background”",
  },
];

const toolOf = (id: AiTool) => AI_TOOLS.find((t) => t.id === id) as ToolInfo;

/** Picture and game layers have pixels an AI tool can start from. */
const hasPixels = (l: PicLayer | null) =>
  Boolean(l && (l.source.kind === "picture" || l.source.kind === "game"));

/** The AI menu in the editor's bar: the tools, and what's being made now. */
export function AiMenu({
  project,
  image,
  doc,
  active,
  selection,
  engine,
  editable,
  jobs,
}: {
  project: string;
  image: string;
  doc: PicDoc;
  active: PicLayer | null;
  selection: Selection;
  engine: PictureEngine;
  editable: boolean;
  jobs: AiJob[];
}) {
  const [asking, setAsking] = useState<AiTool | null>(null);
  const running = jobs.filter((j) => j.status === "running");
  useJobToasts(jobs);
  const items: MenuItem[] = AI_TOOLS.map((t) => {
    const why = !editable
      ? "Can't change this picture now"
      : t.layer && !hasPixels(active)
        ? "Pick a picture layer first"
        : t.id === "fill" && !selection
          ? "Select what to fill first"
          : null;
    return { label: t.name, disabled: Boolean(why), onSelect: () => setAsking(t.id) };
  });
  return (
    <>
      {running.length ? (
        <span
          className="flex items-center gap-1.5 px-1 text-2xs text-muted"
          title={running.map((j) => toolOf(j.tool).name).join(", ")}
        >
          <Spinner className="size-3" />
          Making {running.length === 1 ? toolOf(running[0]?.tool ?? "make").name : running.length}…
        </span>
      ) : null}
      <Menu
        trigger={
          <Button size="sm" variant="ghost" icon={Sparkles}>
            AI
          </Button>
        }
        items={items}
      />
      <AiDialog
        project={project}
        image={image}
        doc={doc}
        active={active}
        engine={engine}
        tool={asking}
        onClose={() => setAsking(null)}
      />
    </>
  );
}

/** A toast when a job lands or fails (once each, while the editor is open). */
function useJobToasts(jobs: AiJob[]) {
  const seen = useRef<Map<string, AiJob["status"]> | null>(null);
  useEffect(() => {
    const before = seen.current;
    seen.current = new Map(jobs.map((j) => [j.id, j.status]));
    if (!before) return;
    for (const j of jobs) {
      if (before.get(j.id) !== "running" || j.status === "running") continue;
      const name = toolOf(j.tool).name;
      if (j.status === "done") {
        toast.success(`${name} landed`);
      } else toast.error(`${name} didn't work`, { description: j.error ?? "" });
    }
  }, [jobs]);
}

/** What one AI tool is asked: words, how far to extend, how many, and who makes it. */
function AiDialog({
  project,
  image,
  doc,
  active,
  engine,
  tool,
  onClose,
}: {
  project: string;
  image: string;
  doc: PicDoc;
  active: PicLayer | null;
  engine: PictureEngine;
  tool: AiTool | null;
  onClose: () => void;
}) {
  const makers = useRpc("picture.aiMakers", {}, { staleTime: Number.POSITIVE_INFINITY });
  const [by, setBy] = useState("art-agent");
  const [prompt, setPrompt] = useState("");
  const [scope, setScope] = useState<"layer" | "canvas">("layer");
  const [count, setCount] = useState(2);
  const [pad, setPad] = useState<[number, number, number, number]>([0, 0, 0, 0]);
  const [busy, setBusy] = useState(false);
  const info = tool ? toolOf(tool) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: start over each time it opens
  useEffect(() => {
    if (!tool) return;
    setPrompt("");
    setScope(hasPixels(active) ? "layer" : "canvas");
    setCount(tool === "variations" ? 2 : 1);
    const side = Math.round(Math.min(doc.width, doc.height) / 4);
    setPad([side, 0, side, 0]);
  }, [tool]);
  if (!info || !tool) return null;
  const maker = makers.data?.find((m) => m.id === by);
  const onLayer = info.layer || (info.either && scope === "layer" && hasPixels(active));
  const missing =
    info.words === "need" && !prompt.trim()
      ? "Say what to make"
      : tool === "extend" && pad.every((p) => p <= 0)
        ? "Add some room on a side"
        : null;

  const run = async () => {
    setBusy(true);
    try {
      const params: PictureAiParams = { project, image, tool, by };
      if (prompt.trim()) params.prompt = prompt.trim();
      if (onLayer && active) params.layer = active.id;
      if (tool === "variations") params.count = count;
      if (tool === "extend") params.pad = pad.map((p) => Math.max(0, Math.round(p))) as typeof pad;
      // The canvas as it looks now (not as last saved), and the selection to fill.
      if (!onLayer && tool !== "make") {
        const { blob } = await engine.ask<"export">({ t: "export", scale: 1, type: "image/png" });
        params.canvas = await blobBase64(blob);
      }
      if (tool === "fill") {
        const { blob } = await engine.ask<"selectionPng">({ t: "selectionPng" });
        if (!blob) throw new Error("Select what to fill first");
        params.mask = await blobBase64(blob);
      }
      await rpc("picture.ai", params);
      toast(`Making: ${info.name}`, {
        description: "It lands as a new layer when it's done. You can keep working.",
      });
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={info.name}
      description={info.tip}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={Sparkles}
            loading={busy}
            disabled={Boolean(missing)}
            title={missing ?? undefined}
            onClick={() => void run()}
          >
            Make
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {info.either && hasPixels(active) ? (
          <Segmented
            value={scope}
            onChange={setScope}
            options={[
              { value: "layer", label: active?.name ?? "This layer" },
              { value: "canvas", label: "Whole picture" },
            ]}
          />
        ) : null}
        {info.words ? (
          <Textarea
            aria-label="What to make"
            autoFocus
            rows={3}
            placeholder={info.placeholder}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !missing) void run();
            }}
          />
        ) : null}
        {tool === "extend" ? (
          <div className="grid grid-cols-4 gap-1.5">
            {(["Left", "Top", "Right", "Bottom"] as const).map((side, i) => (
              <NumberField
                key={side}
                label={side}
                suffix="px"
                min={0}
                max={4096}
                value={pad[i] ?? 0}
                onCommit={(v) => setPad((p) => p.map((x, j) => (j === i ? v : x)) as typeof pad)}
              />
            ))}
          </div>
        ) : null}
        <PropGrid>
          {tool === "variations" ? (
            <>
              <PropLabel>How many</PropLabel>
              <Segmented
                value={String(count)}
                onChange={(v) => setCount(Number(v))}
                options={["1", "2", "3", "4"].map((v) => ({ value: v, label: v }))}
              />
            </>
          ) : null}
          <PropLabel>Made by</PropLabel>
          <Select
            label="Made by"
            size="sm"
            value={by}
            onChange={setBy}
            options={(makers.data ?? [{ id: "art-agent", label: "Art agent", paid: false }]).map(
              (m) => ({ value: m.id, label: m.label }),
            )}
          />
        </PropGrid>
        <p className="text-2xs text-faint">
          {maker?.paid
            ? `${maker.label} is paid per picture with your key. What it cost shows on the new layer.`
            : "Your own art agent (Codex) makes it in a session you can watch."}
        </p>
      </div>
    </Dialog>
  );
}

/** What made an AI layer, what it cost, and making it again. */
export function AiSection({
  project,
  image,
  layer: l,
  off,
}: {
  project: string;
  image: string;
  layer: PicLayer;
  off: boolean;
}) {
  const makers = useRpc("picture.aiMakers", {}, { staleTime: Number.POSITIVE_INFINITY });
  const [busy, setBusy] = useState(false);
  if (l.source.kind !== "picture" || !l.source.ai) return null;
  const ai = l.source.ai;
  const by = makers.data?.find((m) => m.id === ai.by)?.label ?? ai.by;
  const again = async () => {
    setBusy(true);
    try {
      await rpc("picture.ai", { project, image, again: ai.job });
      toast(`Making again: ${toolOf(ai.tool).name}`, {
        description: "It lands as a new layer; this one stays.",
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <InspectorSection title="Made with AI">
      <PropGrid>
        <PropLabel>Tool</PropLabel>
        <span className="truncate text-xs text-fg">{toolOf(ai.tool).name}</span>
        <PropLabel>Made by</PropLabel>
        <span className="truncate text-xs text-fg">{by}</span>
        {ai.prompt ? (
          <>
            <PropLabel>Words</PropLabel>
            <span className="line-clamp-3 text-xs text-muted">{ai.prompt}</span>
          </>
        ) : null}
      </PropGrid>
      <Button
        size="sm"
        variant="outline"
        className="mt-2 w-full"
        icon={Sparkles}
        loading={busy}
        disabled={off}
        onClick={() => void again()}
      >
        Make again
      </Button>
    </InspectorSection>
  );
}
