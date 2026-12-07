import type { CardView } from "@/generated/CardView";
import { cn } from "@/lib/utils";

/** Where a step without its own length ends, for drawing (ms). */
const BARE = 80;

/**
 * Steps: every step in order with a thin bar for when it plays and how long. Yellow is a step not
 * in the game yet; "a guess" is a step Mosim guessed.
 */
export function Steps({ view }: { view: CardView }) {
  if (view.steps.length === 0) return <p className="p-3 text-sm text-faint">No steps yet.</p>;
  const end = Math.max(1, ...view.steps.map((s) => (s.t ?? 0) + (s.duration ?? BARE)));
  return (
    <ol className="grid size-full content-start gap-1 overflow-auto p-3" data-ui>
      {view.steps.map((s) => {
        const left = ((s.t ?? 0) / end) * 100;
        const width = Math.max(2, ((s.duration ?? BARE) / end) * 100);
        return (
          <li
            key={s.id}
            title={s.what ?? undefined}
            className="grid grid-cols-[150px_minmax(0,1fr)] items-center gap-3 text-xs"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn("truncate", s.notBuilt ? "text-warn" : "text-fg")}>
                {s.label}
              </span>
              {s.target ? <span className="truncate text-faint">{s.target}</span> : null}
              {s.source === "guess" ? (
                <span className="shrink-0 text-2xs text-faint italic">a guess</span>
              ) : null}
            </span>
            <span className="relative h-1.5 rounded-full bg-surface-2">
              <span
                className={cn(
                  "absolute inset-y-0 rounded-full",
                  s.notBuilt
                    ? "border border-dashed border-warn bg-transparent"
                    : s.source === "user"
                      ? "bg-accent"
                      : s.source === "guess"
                        ? "bg-faint"
                        : "bg-iris",
                )}
                style={{ left: `${left}%`, width: `${width}%` }}
              />
            </span>
          </li>
        );
      })}
    </ol>
  );
}
