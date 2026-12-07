import { type ReactNode, useState } from "react";
import type { ClipLook } from "@/generated/ClipLook";
import { Button, Input, SliderField } from "@/kit";
import { CheckIcon, type IconType } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { LOOKS, lookAt, lookFilter, lookPreset } from "../editor/actions";

/*
 * The quick editors' shared pieces (a picture or a video opened from Studio's files): a row of
 * big tools along the bottom, like a phone's editor, with the open tool's few controls above it.
 * Color is the same for both: a look from the video editor's looks, or four sliders.
 */

export interface QuickMode<T extends string> {
  id: T;
  label: string;
  icon: IconType;
}

/** The open tool's controls, then the tools. */
export function QuickFoot<T extends string>({
  modes,
  mode,
  onMode,
  children,
}: {
  modes: readonly QuickMode<T>[];
  mode: T;
  onMode: (m: T) => void;
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 border-line border-t bg-surface">
      {children ? (
        <div className="flex min-h-16 items-center justify-center gap-3 overflow-x-auto px-4 py-3">
          {children}
        </div>
      ) : null}
      <div
        role="toolbar"
        aria-label="Tools"
        className="flex items-center justify-center gap-1 border-line border-t px-2 py-1.5"
      >
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={mode === m.id}
            onClick={() => onMode(m.id)}
            className={cn(
              "grid w-18 justify-items-center gap-1 rounded-[var(--radius-control)] px-2 py-1.5 text-2xs transition-colors duration-[var(--dur-fast)]",
              mode === m.id ? "bg-selected text-fg" : "text-muted hover:bg-surface-3 hover:text-fg",
            )}
          >
            <m.icon aria-hidden className="size-5" />
            {m.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The looks as small pictures of what's open, the current one ringed. */
export function LookStrip({
  still,
  look,
  onPick,
}: {
  /** A small picture of what's open (null while it's made). */
  still: string | null;
  look: ClipLook;
  onPick: (look: ClipLook) => void;
}) {
  const current = lookPreset(look)?.preset.id;
  return (
    <div className="flex gap-2">
      {LOOKS.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onPick(lookAt(p, 1))}
          className="grid w-18 shrink-0 justify-items-center gap-1"
        >
          <span
            className={cn(
              "aspect-square w-full overflow-hidden rounded-[var(--radius-control)] border-2 bg-surface-2",
              current === p.id ? "border-accent" : "border-transparent",
            )}
          >
            {still ? (
              <img
                src={still}
                alt=""
                className="size-full object-cover"
                style={{ filter: lookFilter(p.look) }}
              />
            ) : null}
          </span>
          <span
            className={cn(
              "w-full truncate text-center text-2xs",
              current === p.id ? "text-fg" : "text-muted",
            )}
          >
            {p.name}
          </span>
        </button>
      ))}
    </div>
  );
}

const ADJUST: { key: keyof ClipLook; label: string }[] = [
  { key: "brightness", label: "Brightness" },
  { key: "contrast", label: "Contrast" },
  { key: "saturation", label: "Saturation" },
  { key: "warmth", label: "Warmth" },
];

/** Brightness, contrast, saturation and warmth, -100 to 100. */
export function AdjustSliders({
  look,
  onChange,
  onCommit,
}: {
  look: ClipLook;
  onChange: (look: ClipLook) => void;
  onCommit: (look: ClipLook) => void;
}) {
  return (
    <div className="grid w-full max-w-3xl grid-cols-2 gap-x-6 gap-y-2 lg:grid-cols-4">
      {ADJUST.map((a) => (
        <div key={a.key} className="grid gap-1">
          <span className="text-2xs text-muted">{a.label}</span>
          <SliderField
            label={a.label}
            value={Math.round(look[a.key] * 100)}
            min={-100}
            max={100}
            onChange={(v) => onChange({ ...look, [a.key]: v / 100 })}
            onCommit={(v) => onCommit({ ...look, [a.key]: v / 100 })}
          />
        </div>
      ))}
    </div>
  );
}

/** A big round tool button with its name under it (turn, flip, a shape…). */
export function QuickButton({
  icon: Icon,
  label,
  on,
  onClick,
  children,
}: {
  icon?: IconType;
  label: string;
  on?: boolean;
  onClick: () => void;
  /** Drawn instead of an icon (a shape's outline). */
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className="grid w-16 shrink-0 justify-items-center gap-1 text-2xs"
    >
      <span
        className={cn(
          "grid size-10 place-items-center rounded-full border transition-colors duration-[var(--dur-fast)]",
          on
            ? "border-accent bg-selected text-fg"
            : "border-line-2 text-muted hover:border-line-2 hover:bg-surface-3 hover:text-fg",
        )}
      >
        {Icon ? <Icon aria-hidden className="size-4.5" /> : children}
      </span>
      <span className={on ? "text-fg" : "text-muted"}>{label}</span>
    </button>
  );
}

/**
 * Save (over the file it was opened from) and Save as (a new file, named here). Busy while
 * either runs.
 */
export function SaveButtons({
  name,
  canSave,
  busy,
  onSave,
  onSaveAs,
}: {
  /** The name Save as starts from. */
  name: string;
  /** Something changed since it was opened or saved. */
  canSave: boolean;
  busy: boolean;
  onSave: () => void;
  /** Answers `false` when it didn't save (the name stays open). */
  onSaveAs: (name: string) => Promise<unknown>;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  const go = async () => {
    const n = naming?.trim();
    if (!n) return;
    if ((await onSaveAs(n)) !== false) setNaming(null);
  };
  if (naming !== null)
    return (
      <span className="flex items-center gap-1">
        <Input
          aria-label="New file's name"
          className="h-6 w-40 text-xs"
          autoFocus
          value={naming}
          onChange={(e) => setNaming(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") void go();
            if (e.key === "Escape") setNaming(null);
          }}
        />
        <Button size="sm" variant="ghost" onClick={() => setNaming(null)}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={CheckIcon}
          loading={busy}
          disabled={!naming.trim()}
          onClick={() => void go()}
        >
          Save as
        </Button>
      </span>
    );
  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => setNaming(name)}>
        Save as
      </Button>
      <Button
        size="sm"
        variant="primary"
        icon={CheckIcon}
        loading={busy}
        disabled={!canSave}
        onClick={onSave}
      >
        Save
      </Button>
    </>
  );
}
