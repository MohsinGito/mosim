import type { IntakeState } from "@/generated/IntakeState";
import { cn } from "@/lib/utils";
import { sourceKind, sourceStatus } from "./model";

/** What the study has to work with: every source but the user's words. */
export function References({ intake }: { intake: IntakeState }) {
  const refs = intake.sources.filter((s) => s.kind !== "idea");
  return (
    <section className="grid gap-2">
      <h3 className="px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        References · {refs.length}
      </h3>
      {refs.length === 0 ? (
        <p className="px-1 text-xs text-faint">
          Nothing brought but your words: the study searches for games like your idea and asks you
          which count.
        </p>
      ) : (
        <ul className="grid gap-1.5">
          {refs.map((s) => {
            const status = sourceStatus(s);
            return (
              <li
                key={s.id}
                className="grid gap-0.5 rounded-[var(--radius-card)] border border-line px-2.5 py-2"
              >
                <span className="truncate text-sm text-fg">{s.name}</span>
                <span className="flex items-center gap-2 text-2xs text-faint">
                  <span className="min-w-0 flex-1 truncate">{sourceKind(s)}</span>
                  <span
                    className={cn(
                      "shrink-0",
                      status.tone === "bad"
                        ? "text-bad"
                        : status.tone === "warn"
                          ? "text-warn"
                          : status.tone === "ok"
                            ? "text-ok"
                            : "text-muted",
                    )}
                  >
                    {status.label}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
