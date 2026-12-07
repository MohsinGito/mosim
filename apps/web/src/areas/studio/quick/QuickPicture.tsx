import { useState } from "react";
import { IconButton } from "@/kit";
import {
  BrushIcon,
  CropFrameIcon,
  FlipHorizontal,
  Palette,
  Redo2,
  RotateCcw,
  RotateCw,
  SlidersIcon,
  Undo2,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { type EmbedApi, PictureEditor } from "@/picture/PictureEditor";
import { quickLook, quickLookOps, withLook } from "@/picture/quick";
import type { Tool } from "@/picture/tools";
import { artUrl } from "../../art/stamps";
import {
  AdjustSliders,
  LookStrip,
  QuickButton,
  QuickFoot,
  type QuickMode,
  SaveButtons,
} from "./parts";

/*
 * A picture from Studio's files (a screenshot, an import) in a quick editor, like a phone's:
 * crop and turn, a look, four color sliders, and drawing on top. The picture editor underneath,
 * with only those tools; the full tools are for work made in Studio.
 */

type Mode = "crop" | "looks" | "adjust" | "draw";

const MODES: QuickMode<Mode>[] = [
  { id: "crop", label: "Crop", icon: CropFrameIcon },
  { id: "looks", label: "Looks", icon: Palette },
  { id: "adjust", label: "Adjust", icon: SlidersIcon },
  { id: "draw", label: "Draw", icon: BrushIcon },
];

const TOOL: Record<Mode, Tool> = { crop: "crop", looks: "move", adjust: "move", draw: "brush" };

/** Paint colors offered at a tap (any other from the picker). */
const PAINTS = ["#ffffff", "#111111", "#ef4444", "#facc15", "#22c55e", "#3b82f6", "#ec4899"];

export function QuickPicture({
  project,
  image,
  onSaved,
}: {
  project: string;
  image: string;
  onSaved: (path: string) => void;
}) {
  const [mode, setMode] = useState<Mode>("crop");
  const tool = TOOL[mode];
  return (
    <PictureEditor
      key={image}
      project={project}
      image={image}
      onSaved={onSaved}
      embed={{
        tools: tool === "move" ? [] : [tool],
        tool,
        noRail: true,
        simple: true,
        flat: true,
        bar: (api) => <Bar api={api} image={image} />,
        foot: (api) => (
          <QuickFoot modes={MODES} mode={mode} onMode={setMode}>
            <Controls mode={mode} api={api} project={project} image={image} />
          </QuickFoot>
        ),
      }}
    />
  );
}

/** Undo, redo, Save (over the picture) and Save as (a new picture), at the end of the bar. */
function Bar({ api, image }: { api: EmbedApi; image: string }) {
  const { kit, doc } = api;
  const [saving, setSaving] = useState(false);
  const save = async (name?: string) => {
    setSaving(true);
    try {
      await api.save(name);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <span className="flex-1" />
      <IconButton
        icon={Undo2}
        label="Undo"
        shortcut="Mod+Z"
        disabled={!kit.state?.steps.length}
        onClick={() => kit.undo()}
      />
      <IconButton
        icon={Redo2}
        label="Redo"
        shortcut="Shift+Mod+Z"
        disabled={!kit.state?.redo.length}
        onClick={() => kit.redo()}
      />
      <SaveButtons
        name={(image.split("/").pop() ?? image).replace(/\.[^.]+$/, "")}
        canSave={doc.unsaved && !kit.state?.blocked}
        busy={saving || kit.busy}
        onSave={() => void save()}
        onSaveAs={(name) => save(name)}
      />
    </>
  );
}

function Controls({
  mode,
  api,
  project,
  image,
}: {
  mode: Mode;
  api: EmbedApi;
  project: string;
  image: string;
}) {
  const { kit } = api;
  // Changes are worked out on the picture as kept, not on a slider's preview.
  const kept = kit.state?.doc ?? api.doc;
  const look = quickLook(api.doc);
  const setLook = (l: typeof look, label: string) => {
    kit.show(null);
    void kit.apply(quickLookOps(kept, l), label);
  };
  if (mode === "crop")
    return (
      <>
        <QuickButton
          icon={RotateCcw}
          label="Turn left"
          onClick={() => void kit.apply([{ op: "turn", by: -90 }], "Turn left")}
        />
        <QuickButton
          icon={RotateCw}
          label="Turn right"
          onClick={() => void kit.apply([{ op: "turn", by: 90 }], "Turn right")}
        />
        <QuickButton
          icon={FlipHorizontal}
          label="Flip"
          onClick={() => void kit.apply([{ op: "flip", axis: "x" }], "Flip across")}
        />
      </>
    );
  if (mode === "looks")
    return (
      <LookStrip still={artUrl(project, image)} look={look} onPick={(l) => setLook(l, "Look")} />
    );
  if (mode === "adjust")
    return (
      <AdjustSliders
        look={look}
        onChange={(l) => kit.show(withLook(kept, l))}
        onCommit={(l) => setLook(l, "Adjust")}
      />
    );
  const color = api.settings.brush.color.toLowerCase();
  const paint = (c: string) => api.setSettings({ brush: { ...api.settings.brush, color: c } });
  return (
    <div className="flex items-center gap-2">
      {PAINTS.map((c) => (
        <button
          key={c}
          type="button"
          aria-label={`Paint ${c}`}
          aria-pressed={color === c}
          onClick={() => paint(c)}
          style={{ background: c }}
          className={cn(
            "size-7 rounded-full border border-line-2",
            color === c && "ring-2 ring-accent ring-offset-2 ring-offset-surface",
          )}
        />
      ))}
      <input
        type="color"
        aria-label="Another color"
        value={api.settings.brush.color}
        onChange={(e) => paint(e.target.value)}
        className="size-7 cursor-pointer rounded-full border border-line-2 p-0"
      />
    </div>
  );
}
