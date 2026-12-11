import { useState } from "react";
import {
  Button,
  IconButton,
  Input,
  Menu,
  NumberField,
  Popover,
  PopoverClose,
  SliderField,
} from "@/kit";
import {
  ArrowDown,
  ArrowUp,
  BoneIcon,
  BrushIcon,
  CropFrameIcon,
  EraserIcon,
  FlipHorizontal,
  HistoryIcon,
  type IconType,
  LassoIcon,
  PointerIcon,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import {
  type BrushSettings,
  type BrushTool,
  isBrush,
  MAX_BRUSH,
  type PaintTool,
} from "./ScenePaint";

const TOOLS: { tool: PaintTool; icon: IconType; label: string; key: string }[] = [
  { tool: "draw", icon: BrushIcon, label: "Brush", key: "B" },
  { tool: "erase", icon: EraserIcon, label: "Eraser", key: "E" },
  { tool: "restore", icon: HistoryIcon, label: "Restore: paint the picture back", key: "R" },
  { tool: "crop", icon: CropFrameIcon, label: "Crop: drag the box's edges", key: "C" },
  { tool: "cut", icon: LassoIcon, label: "Cut: draw around the part to keep", key: "T" },
];

const rule = <span aria-hidden className="my-0.5 h-px w-5 shrink-0 bg-line" />;

/** What the palette can do to the picked layer (none while a picture tool is open). */
export interface LayerActions {
  locked: boolean;
  mirrored: boolean;
  onTurn: (by: number) => void;
  onMirror: () => void;
  onFlip: () => void;
  /** Moves it forward (1) or back (-1). */
  onStep: (by: 1 | -1) => void;
  canForward: boolean;
  canBackward: boolean;
  /** The body's joints and the one it moves with (none when the body has no joints). */
  joints: string[];
  joint: string | undefined;
  onJoint: (joint: string | undefined) => void;
  onRedraw: () => void;
  onRemove: () => void;
}

/**
 * The Scene's tools, top left like Photoshop's: move, the brushes, crop and cut, then what the
 * picked layer can do.
 */
export function ToolPalette({
  tool,
  canEdit,
  layer,
  onTool,
  onMove,
}: {
  tool: PaintTool | null;
  /** Whether the picked layer's picture can be changed (one placed, unlocked layer). */
  canEdit: boolean;
  layer: LayerActions | null;
  onTool: (tool: PaintTool) => void;
  /** Back to moving layers (an open picture is kept). */
  onMove: () => void;
}) {
  const side = "right" as const;
  return (
    <>
      <IconButton
        icon={PointerIcon}
        label="Move"
        shortcut="V"
        active={!tool}
        tooltipSide={side}
        onClick={onMove}
      />
      {TOOLS.map((t) => (
        <IconButton
          key={t.tool}
          icon={t.icon}
          label={t.label}
          shortcut={t.key}
          active={tool === t.tool}
          // With nothing picked, the cut makes a new layer from the Reference.
          disabled={!canEdit && !(t.tool === "cut" && !layer)}
          tooltipSide={side}
          onClick={() => onTool(t.tool)}
        />
      ))}
      {layer && !tool ? (
        <>
          {rule}
          <IconButton
            icon={RotateCcw}
            label="Rotate left"
            disabled={layer.locked}
            tooltipSide={side}
            onClick={() => layer.onTurn(-90)}
          />
          <IconButton
            icon={RotateCw}
            label="Rotate right"
            disabled={layer.locked}
            tooltipSide={side}
            onClick={() => layer.onTurn(90)}
          />
          <IconButton
            icon={FlipHorizontal}
            label="Mirror"
            active={layer.mirrored}
            disabled={layer.locked}
            tooltipSide={side}
            onClick={layer.onMirror}
          />
          <IconButton
            icon={FlipHorizontal}
            className="[&_svg]:rotate-90"
            label="Flip upside down"
            disabled={layer.locked}
            tooltipSide={side}
            onClick={layer.onFlip}
          />
          {rule}
          <IconButton
            icon={ArrowUp}
            label="Bring forward"
            shortcut="]"
            disabled={!layer.canForward}
            tooltipSide={side}
            onClick={() => layer.onStep(1)}
          />
          <IconButton
            icon={ArrowDown}
            label="Send backward"
            shortcut="["
            disabled={!layer.canBackward}
            tooltipSide={side}
            onClick={() => layer.onStep(-1)}
          />
          {rule}
          {layer.joints.length ? (
            <Menu
              align="start"
              trigger={
                <IconButton
                  icon={BoneIcon}
                  label={
                    layer.joint ? `Moves with ${layer.joint.replaceAll("_", " ")}` : "Moves with"
                  }
                  tooltipSide={side}
                />
              }
              items={[
                {
                  label: "Not set",
                  checked: !layer.joint,
                  onSelect: () => layer.onJoint(undefined),
                },
              ]}
              list={layer.joints.map((j) => ({
                id: j,
                label: j.replaceAll("_", " "),
                checked: layer.joint === j,
                onSelect: () => layer.onJoint(j),
              }))}
            />
          ) : null}
          <IconButton
            icon={Sparkles}
            label="Redraw with the agent"
            tooltipSide={side}
            onClick={layer.onRedraw}
          />
          <IconButton
            icon={Trash2}
            label="Delete"
            shortcut="Delete"
            tooltipSide={side}
            onClick={layer.onRemove}
          />
        </>
      ) : null}
    </>
  );
}

/**
 * The bar over the canvas while a picture tool is open, like Photoshop's options bar: the open
 * tool's settings. Save (top right) keeps the picture.
 */
export function SceneTools({
  tool,
  brush,
  color,
  swatches,
  onBrush,
  onColor,
  onApply,
}: {
  tool: PaintTool;
  /** The open brush tool's settings. */
  brush: BrushSettings;
  color: string;
  /** Colours to pick from: the last used first. */
  swatches: string[];
  onBrush: (change: Partial<BrushSettings>) => void;
  onColor: (color: string) => void;
  /** Applies the crop box. */
  onApply: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5 px-1">
      {isBrush(tool) ? (
        <BrushOptions
          tool={tool}
          brush={brush}
          color={color}
          swatches={swatches}
          onBrush={onBrush}
          onColor={onColor}
        />
      ) : tool === "crop" ? (
        <>
          <span className="truncate px-1 text-xs text-faint">Drag the box's edges</span>
          <Button size="sm" variant="primary" className="ml-1" onClick={onApply}>
            Apply
          </Button>
        </>
      ) : (
        <span className="truncate px-1 text-xs text-faint">Draw around the part to keep</span>
      )}
    </div>
  );
}

function BrushOptions({
  tool,
  brush,
  color,
  swatches,
  onBrush,
  onColor,
}: {
  tool: BrushTool;
  brush: BrushSettings;
  color: string;
  swatches: string[];
  onBrush: (change: Partial<BrushSettings>) => void;
  onColor: (color: string) => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {tool === "draw" ? <ColourPick color={color} swatches={swatches} onColor={onColor} /> : null}
      <div className="flex w-48 min-w-24 items-center gap-1.5" title="Size: [ and ] change it">
        <span className="text-2xs font-semibold text-faint">Size</span>
        <div className="min-w-0 flex-1">
          <SliderField
            label="Size"
            value={brush.size}
            min={1}
            max={MAX_BRUSH}
            curve
            onCommit={(size) => onBrush({ size })}
          />
        </div>
      </div>
      <NumberField
        label="Hardness"
        suffix="%"
        min={0}
        max={100}
        value={brush.hardness}
        onCommit={(hardness) => onBrush({ hardness })}
        className="w-28 shrink-0"
      />
      <NumberField
        label="Opacity"
        suffix="%"
        min={1}
        max={100}
        value={brush.opacity}
        onCommit={(opacity) => onBrush({ opacity })}
        className="w-28 shrink-0"
      />
    </div>
  );
}

/** The brush's colour: a swatch that opens recent colours, any colour and its code. */
function ColourPick({
  color,
  swatches,
  onColor,
}: {
  color: string;
  swatches: string[];
  onColor: (color: string) => void;
}) {
  const [hex, setHex] = useState<string | null>(null);
  return (
    <Popover
      side="bottom"
      align="start"
      className="w-56 p-2.5"
      trigger={
        <button
          type="button"
          aria-label="Brush colour"
          title="Brush colour"
          className="size-6 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-2 shadow-raised transition-transform duration-[var(--dur-fast)] hover:scale-105"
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
        <div className="flex items-center gap-1.5">
          <label
            className="relative size-7 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-2"
            style={{ background: color }}
            title="Any colour"
          >
            <input
              type="color"
              aria-label="Any colour"
              value={color}
              onChange={(e) => onColor(e.target.value)}
              className="sr-only"
            />
          </label>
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
      </div>
    </Popover>
  );
}
