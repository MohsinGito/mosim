import { ease, SPACING_CURVES, type Spacing } from "@mosim/runtime/rig";
import { cn } from "@/lib/utils";
import { type PlainSpacing, SPACING_WORDS } from "./words";

const GLYPH: Record<PlainSpacing | "custom", string> = {
  snap: "M1 15 C2 3, 6 1, 15 1",
  smooth: "M1 15 C9 15, 7 1, 15 1",
  hold: "M1 15 H12 V1 H15",
  linear: "M1 15 L15 1",
  custom: "M1 15 C4 15, 4 6, 8 8 S12 1, 15 1",
};

/** A tiny picture of how the motion travels between two poses. */
export function SpacingGlyph({
  spacing,
  className,
}: {
  spacing: PlainSpacing | "custom";
  className?: string;
}) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true">
      <path
        d={GLYPH[spacing]}
        className="fill-none stroke-current"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function plainOf(s: Spacing | undefined): PlainSpacing | "custom" {
  return Array.isArray(s) ? "custom" : (s ?? "smooth");
}

/** "Travel to next pose": four tiles and a live curve of the chosen one. */
export function SpacingPicker({
  value,
  seconds,
  onChange,
}: {
  value: Spacing | undefined;
  /** Length of the gap, for the curve's axis. */
  seconds: number;
  onChange: (s: PlainSpacing) => void;
}) {
  const plain = plainOf(value);
  const curve = Array.isArray(value) ? value : SPACING_CURVES[plain as PlainSpacing];
  const W = 220;
  const H = 96;
  const pts: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const u = i / 40;
    const v = curve ? ease(curve, u) : u < 1 ? 0 : 1;
    pts.push(`${(u * W).toFixed(1)},${(H - v * H).toFixed(1)}`);
  }
  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-4 gap-1.5">
        {SPACING_WORDS.map((w) => (
          <button
            key={w.value}
            type="button"
            title={w.about}
            aria-pressed={plain === w.value}
            onClick={() => onChange(w.value)}
            className={cn(
              "grid place-items-center gap-1 rounded-[var(--radius-control)] border py-2 text-2xs",
              plain === w.value
                ? "border-accent bg-selected text-fg [&_svg]:text-accent"
                : "border-line-2 bg-surface-2 text-muted hover:border-muted hover:text-fg",
            )}
          >
            <SpacingGlyph spacing={w.value} className="size-5" />
            {w.label}
          </button>
        ))}
      </div>
      <div className="rounded-[var(--radius-control)] border border-line bg-bg-2 p-3">
        <svg viewBox={`-4 -4 ${W + 8} ${H + 8}`} className="h-24 w-full" aria-hidden="true">
          {[0, 0.5, 1].map((g) => (
            <line
              key={g}
              x1={0}
              x2={W}
              y1={H - g * H}
              y2={H - g * H}
              className="stroke-line"
              strokeWidth={1}
            />
          ))}
          <polyline
            points={pts.join(" ")}
            className="fill-none stroke-accent"
            strokeWidth={2.5}
            strokeLinejoin="round"
          />
          <circle cx={0} cy={H} r={3.5} className="fill-bg stroke-accent" strokeWidth={2} />
          <circle cx={W} cy={0} r={3.5} className="fill-accent" />
        </svg>
        <div className="mt-1 flex justify-between font-mono text-2xs text-faint">
          <span>0.00 s</span>
          <span>{seconds.toFixed(2)} s</span>
        </div>
      </div>
    </div>
  );
}
