import { useState } from "react";
import {
  AxisField,
  Button,
  Input,
  InspectorSection,
  Kbd,
  NumberField,
  PanelHead,
  Popover,
  PopoverClose,
  PropGrid,
  PropLabel,
  Segmented,
  Select,
  SliderField,
  Switch,
} from "@/kit";
import { BrushIcon, EraserIcon, LassoIcon, Sparkles } from "@/kit/icons";
import { cn } from "@/lib/utils";
import type { BrushSettings, PaintTool } from "./ScenePaint";
import { type Change, isPlaced, type ScenePiece } from "./scene";

type Reference = "grey" | "colour" | "off";

/** The joint picker's "not set" (a select can't hold an empty value). */
const NONE = "__none";

/**
 * The Scene's right panel: only what is picked. A layer shows its picture, the tools that change
 * it right on the canvas, where it sits and what it moves with; the Reference
 * (the bottom layer) shows how it is shown.
 */
export function SceneInspector({
  piece,
  many,
  reference,
  referencePicked,
  referenceName,
  referenceUrl,
  fade,
  joints,
  pose,
  url,
  onReference,
  onFade,
  onChange,
  onRedraw,
  tool,
  canEdit,
  brushes,
  color,
  swatches,
  onTool,
  onBrush,
  onColor,
  onCutNew,
}: {
  /** The first picked layer. */
  piece: ScenePiece | undefined;
  /** How many layers are picked. */
  many: number;
  reference: Reference;
  referencePicked: boolean;
  referenceName: string;
  referenceUrl: string;
  /** How strongly the Reference shows, 0–100. */
  fade: number;
  /** The body's joint names, for what a layer moves with. */
  joints: string[];
  /** The pose tab open (`null` is the main one). */
  pose: string | null;
  url: (rel: string) => string;
  onReference: (r: Reference) => void;
  onFade: (fade: number) => void;
  onChange: (change: Change<ScenePiece>) => void;
  onRedraw: () => void;
  /** The picture tool in use, if a picture is open. */
  tool: PaintTool | null;
  /** Whether the picked layer's picture can be edited (one placed, unlocked layer). */
  canEdit: boolean;
  /** The brush's and the eraser's settings. */
  brushes: Record<"draw" | "erase", BrushSettings>;
  color: string;
  /** Colours to pick from: the last used first. */
  swatches: string[];
  onTool: (tool: PaintTool) => void;
  onBrush: (tool: "draw" | "erase", change: Partial<BrushSettings>) => void;
  onColor: (color: string) => void;
  /** Cuts a new layer out of the Reference. */
  onCutNew: () => void;
}) {
  if (referencePicked) {
    return (
      <Panel title="Reference">
        <InspectorSection title="Picture">
          <div className="flex items-center gap-3 px-2.5 pb-2.5">
            <span className="checker grid size-14 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] border border-line">
              <img
                src={referenceUrl}
                alt=""
                draggable={false}
                className="max-h-12 max-w-12 object-contain"
              />
            </span>
            <span className="grid min-w-0 text-xs">
              <span className="truncate text-fg capitalize">
                {referenceName.replaceAll("_", " ")}
              </span>
              <span className="text-faint">Changes with the pose tab</span>
            </span>
          </div>
        </InspectorSection>
        <InspectorSection title="Look">
          <PropGrid className="px-2.5 pb-2.5">
            <PropLabel>Show</PropLabel>
            <Segmented
              size="sm"
              label="How the Reference shows"
              value={reference}
              onChange={onReference}
              options={[
                { value: "grey", label: "Grey" },
                { value: "colour", label: "Colour" },
                { value: "off", label: "Hidden" },
              ]}
            />
            <PropLabel>Strength</PropLabel>
            <SliderField label="Strength" value={fade} min={5} max={100} onCommit={onFade} />
          </PropGrid>
          <p className="px-2.5 pb-2.5 text-2xs text-faint">
            Always the bottom layer: tools never change it.
          </p>
        </InspectorSection>
        <InspectorSection title="New layer">
          <div className="px-2.5 pb-2.5">
            <Button size="sm" icon={LassoIcon} className="w-full" onClick={onCutNew}>
              Cut a new layer from it
            </Button>
          </div>
        </InspectorSection>
      </Panel>
    );
  }

  if (!piece) return null;

  const placed = isPlaced(piece);
  const name = piece.name.replaceAll("_", " ");
  const locked = piece.locked === true;
  const one = many === 1;
  return (
    <Panel title={many > 1 ? `${many} layers` : name}>
      {one ? (
        <PaintSection
          tool={tool}
          canEdit={canEdit}
          locked={locked}
          brushes={brushes}
          color={color}
          swatches={swatches}
          onTool={onTool}
          onBrush={onBrush}
          onColor={onColor}
        />
      ) : null}
      <InspectorSection title="Picture">
        <div className="flex items-center gap-3 px-2.5 pb-2.5">
          <span className="checker grid size-14 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] border border-line">
            {piece.image ? (
              <img
                src={url(piece.image)}
                alt=""
                draggable={false}
                className="max-h-12 max-w-12 object-contain"
              />
            ) : null}
          </span>
          <Button size="sm" variant="iris" icon={Sparkles} onClick={onRedraw}>
            Redraw
          </Button>
        </div>
      </InspectorSection>
      {placed && many === 1 ? (
        <InspectorSection
          title="Place"
          meta={
            <span className="text-2xs text-faint capitalize">
              {pose ? pose.replaceAll("_", " ") : "main"} pose
            </span>
          }
        >
          <PropGrid className="px-2.5 pb-2.5">
            <PropLabel>Position</PropLabel>
            <div className="grid grid-cols-2 gap-1">
              <AxisField
                axis="x"
                value={Math.round(piece.x ?? 0)}
                onCommit={(x) => onChange({ x })}
              />
              <AxisField
                axis="y"
                value={Math.round(piece.y ?? 0)}
                onCommit={(y) => onChange({ y })}
              />
            </div>
            <PropLabel>Turn</PropLabel>
            <NumberField
              label="Turn"
              suffix="°"
              min={-180}
              max={180}
              value={Math.round((piece.rotate ?? 0) * 10) / 10}
              onCommit={(r) => onChange({ rotate: r || undefined })}
            />
            <PropLabel>Size</PropLabel>
            <NumberField
              label="Size"
              suffix="%"
              min={1}
              value={Math.round((piece.scale ?? 1) * 1000) / 10}
              onCommit={(v) => onChange({ scale: v === 100 ? undefined : v / 100 })}
            />
            <PropLabel>Mirror</PropLabel>
            <Switch
              label="Mirror"
              checked={piece.flip === true}
              onChange={(on) => onChange({ flip: on ? true : undefined })}
            />
          </PropGrid>
        </InspectorSection>
      ) : null}
      {many === 1 && joints.length ? (
        <InspectorSection title="Moves with">
          <PropGrid className="px-2.5 pb-2.5">
            <PropLabel>Joint</PropLabel>
            <Select
              size="sm"
              label="Joint this layer moves with"
              value={piece.joint ?? NONE}
              onChange={(j) => onChange({ joint: j === NONE ? undefined : j })}
              options={[
                { value: NONE, label: "Not set" },
                ...joints.map((j) => ({ value: j, label: j.replaceAll("_", " ") })),
              ]}
            />
          </PropGrid>
        </InspectorSection>
      ) : null}
    </Panel>
  );
}

const PAINT = [
  { tool: "draw", icon: BrushIcon, label: "Brush", key: "B" },
  { tool: "erase", icon: EraserIcon, label: "Eraser", key: "E" },
] as const;

/**
 * The brush and eraser, Photoshop-like: pick one, then its tip (size, hardness, opacity) and, for
 * the brush, its colour. Settings stay put between layers; each tool keeps its own.
 */
function PaintSection({
  tool,
  canEdit,
  locked,
  brushes,
  color,
  swatches,
  onTool,
  onBrush,
  onColor,
}: {
  tool: PaintTool | null;
  canEdit: boolean;
  locked: boolean;
  brushes: Record<"draw" | "erase", BrushSettings>;
  color: string;
  swatches: string[];
  onTool: (tool: PaintTool) => void;
  onBrush: (tool: "draw" | "erase", change: Partial<BrushSettings>) => void;
  onColor: (color: string) => void;
}) {
  /** The tool whose settings show: the one in use, or the brush. */
  const shown: "draw" | "erase" = tool === "erase" ? "erase" : "draw";
  const b = brushes[shown];
  const set = (change: Partial<BrushSettings>) => onBrush(shown, change);
  const [hex, setHex] = useState<string | null>(null);
  // The tip preview: its size relative to the biggest brush, its edge and strength as set.
  const d = Math.max(4, Math.round((Math.min(b.size, 120) / 120) * 52));
  const solid = Math.min(99, b.hardness);
  const ink = shown === "erase" ? "var(--fg)" : color;
  return (
    <InspectorSection
      title="Paint"
      meta={locked ? <span className="text-2xs text-faint">Locked</span> : undefined}
    >
      <div className="grid gap-2.5 px-2.5 pb-3">
        <div className="grid grid-cols-2 gap-1">
          {PAINT.map((t) => {
            const on = tool === t.tool;
            return (
              <button
                key={t.tool}
                type="button"
                aria-pressed={on}
                disabled={!canEdit}
                title={`${t.label} (${t.key})`}
                onClick={() => onTool(t.tool)}
                className={cn(
                  "flex h-9 items-center gap-2 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors duration-[var(--dur-fast)] disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4",
                  on
                    ? "border-accent/50 bg-selected text-fg"
                    : "border-line bg-surface-2 text-muted hover:border-line-2 hover:text-fg",
                )}
              >
                <t.icon aria-hidden />
                <span className="flex-1 text-left">{t.label}</span>
                <Kbd>{t.key}</Kbd>
              </button>
            );
          })}
        </div>

        <div className="checker grid h-16 place-items-center rounded-[var(--radius-card)] border border-line">
          <span
            aria-hidden
            className="rounded-full"
            style={{
              width: d,
              height: d,
              opacity: b.opacity / 100,
              background: `radial-gradient(circle closest-side, ${ink} ${solid}%, transparent 100%)`,
            }}
          />
        </div>

        <PropGrid>
          <PropLabel>Size</PropLabel>
          <SliderField
            label="Size"
            value={b.size}
            min={1}
            max={300}
            onCommit={(size) => set({ size })}
          />
          <PropLabel>Hardness</PropLabel>
          <SliderField
            label="Hardness"
            value={b.hardness}
            min={0}
            max={100}
            onCommit={(hardness) => set({ hardness })}
          />
          <PropLabel>Opacity</PropLabel>
          <SliderField
            label="Opacity"
            value={b.opacity}
            min={1}
            max={100}
            onCommit={(opacity) => set({ opacity })}
          />
          {shown === "draw" ? (
            <>
              <PropLabel>Colour</PropLabel>
              <div className="flex min-w-0 items-center gap-1.5">
                <Popover
                  side="left"
                  align="start"
                  className="w-56 p-2.5"
                  trigger={
                    <button
                      type="button"
                      aria-label="Pick a colour"
                      title="Pick a colour"
                      className="size-7 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-2 shadow-raised transition-transform duration-[var(--dur-fast)] hover:scale-105"
                      style={{ background: color }}
                    />
                  }
                >
                  <div className="grid gap-2.5">
                    <div className="grid grid-cols-6 gap-1.5">
                      {swatches.slice(0, 12).map((c) => (
                        <PopoverClose key={c} asChild>
                          <button
                            type="button"
                            title={c.toUpperCase()}
                            aria-label={`Colour ${c}`}
                            onClick={() => onColor(c)}
                            className={cn(
                              "aspect-square rounded-[var(--radius-small)] border transition-transform duration-[var(--dur-fast)] hover:scale-110",
                              c === color ? "border-accent ring-1 ring-accent" : "border-line-2",
                            )}
                            style={{ background: c }}
                          />
                        </PopoverClose>
                      ))}
                    </div>
                    <label className="flex h-7 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-2 text-xs text-muted transition-colors duration-[var(--dur-fast)] hover:border-line-2 hover:text-fg">
                      <span
                        aria-hidden
                        className="size-3.5 rounded-full border border-line-2"
                        style={{ background: color }}
                      />
                      More colours…
                      <input
                        type="color"
                        aria-label="Any colour"
                        value={color}
                        onChange={(e) => onColor(e.target.value)}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </Popover>
                <Input
                  aria-label="Colour code"
                  value={hex ?? color.toUpperCase()}
                  onChange={(e) => setHex(e.target.value)}
                  onBlur={() => {
                    const v = (hex ?? "").trim().replace(/^#?/, "#");
                    if (/^#[0-9a-fA-F]{6}$/.test(v)) onColor(v.toLowerCase());
                    setHex(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  className="min-w-0 flex-1 font-mono text-xs"
                />
              </div>
            </>
          ) : null}
        </PropGrid>

        <p className="text-2xs text-faint">
          {!canEdit
            ? locked
              ? "Unlock this layer to paint on it."
              : "Pick one layer to paint on it."
            : tool === "draw" || tool === "erase"
              ? "Paint right on the layer. [ and ] change the size."
              : "Crop and cut are on the layer's toolbar."}
        </p>
      </div>
    </InspectorSection>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-l border-line">
      <PanelHead className="h-10" title={<span className="first-letter:uppercase">{title}</span>} />
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}
