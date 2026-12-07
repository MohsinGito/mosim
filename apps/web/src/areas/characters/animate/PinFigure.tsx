import { HandIcon } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { partName } from "./words";

/** Where each limb sits on the figure (the character faces you: its right is on your left). */
const SPOTS: Record<string, { x: number; y: number; foot?: boolean }> = {
  "hand.r": { x: 22, y: 50 },
  "hand.l": { x: 78, y: 50 },
  "foot.r": { x: 38, y: 90, foot: true },
  "foot.l": { x: 62, y: 90, foot: true },
};

function Foot({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true">
      <path
        d="M6 2c2 0 3 2 3 5s-1 7-3 7-3-2-3-5 1-7 3-7Zm5 1.5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm1.5 2.8a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8Z"
        className="fill-current"
      />
    </svg>
  );
}

/**
 * "Keep in place": tap a hand or foot on a little figure to pin it (it stays where it is while
 * the rest of the body moves). Limbs the figure doesn't have are listed as chips.
 */
export function PinFigure({
  handles,
  pinned,
  onToggle,
}: {
  handles: string[];
  pinned: (name: string) => boolean;
  onToggle: (name: string) => void;
}) {
  const onFigure = handles.filter((h) => SPOTS[h]);
  const others = handles.filter((h) => !SPOTS[h]);
  return (
    <div className="grid gap-2">
      {onFigure.length ? (
        <div className="relative mx-auto aspect-[5/6] w-full max-w-[180px] rounded-[var(--radius-control)] border border-line bg-bg-2">
          <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true">
            <g className="fill-surface-3">
              <circle cx={50} cy={14} r={7} />
              <rect x={46.5} y={20} width={7} height={5} rx={2} />
              <path d="M38 26 Q50 23 62 26 L60 56 Q50 59 40 56 Z" />
              <path d="M38 27 L27 48 L23 50 L26 52 L31 49 L41 31 Z" />
              <path d="M62 27 L73 48 L77 50 L74 52 L69 49 L59 31 Z" />
              <path d="M41 55 L38 88 L42 89 L49 58 Z" />
              <path d="M59 55 L62 88 L58 89 L51 58 Z" />
            </g>
          </svg>
          {onFigure.map((h) => {
            const s = SPOTS[h];
            if (!s) return null;
            const on = pinned(h);
            return (
              <button
                key={h}
                type="button"
                aria-pressed={on}
                aria-label={`${on ? "Unpin" : "Pin"} ${partName(h).toLowerCase()}`}
                title={`${partName(h)}: ${on ? "pinned (stays put)" : "free"}`}
                onClick={() => onToggle(h)}
                className={cn(
                  "absolute grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 transition-colors",
                  on
                    ? "border-accent bg-accent/20 text-accent"
                    : "border-line-2 bg-surface-2 text-muted hover:border-muted hover:text-fg",
                )}
                style={{ left: `${s.x}%`, top: `${s.y}%` }}
              >
                {s.foot ? <Foot className="size-4" /> : <HandIcon className="size-4" />}
              </button>
            );
          })}
        </div>
      ) : null}
      {others.length ? (
        <div className="flex flex-wrap gap-1.5">
          {others.map((h) => {
            const on = pinned(h);
            return (
              <button
                key={h}
                type="button"
                aria-pressed={on}
                onClick={() => onToggle(h)}
                className={cn(
                  "h-7 rounded-full border px-2.5 text-xs",
                  on
                    ? "border-accent bg-selected text-fg"
                    : "border-line-2 text-muted hover:text-fg",
                )}
              >
                {partName(h)}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
