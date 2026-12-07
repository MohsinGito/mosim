import type { MarkResult } from "@/generated/MarkResult";
import type { RetentionState } from "@/generated/RetentionState";
import { Badge, Card, CardHead } from "@/kit";
import { cn } from "@/lib/utils";

const STATUS: Record<MarkResult["status"], { label: string; tone: "ok" | "bad" | "neutral" }> = {
  hit: { label: "hit", tone: "ok" },
  missed: { label: "missed", tone: "bad" },
  "not-measured": { label: "not measured yet", tone: "neutral" },
};

/**
 * The v0.1 mark the user set in Design (doc 24) next to what was measured: real players when
 * there are any, else your own plays. Mosim only shows a miss; what to do is the user's call.
 */
export function MarkPanel({ state }: { state: RetentionState }) {
  const mark = state.mark;
  if (!mark || mark.lines.length === 0) return null;
  const when = mark.shipped
    ? `${mark.release ?? "v0.1"} shipped`
    : `${mark.release ?? "v0.1"} not shipped yet: your own plays only`;
  return (
    <Card className="overflow-hidden p-0">
      <CardHead title="v0.1 mark" description={`set in Design · ${when}`} />
      <ul className="grid gap-1.5 p-3.5">
        {mark.lines.map((l) => {
          const s = STATUS[l.status];
          return (
            <li
              key={l.metric}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-3 text-sm"
            >
              <span className="min-w-0 truncate text-fg" title={`Source: ${l.source}`}>
                {l.label} <span className="text-xs text-faint">· {l.source}</span>
              </span>
              <span className="text-xs text-muted tabular-nums">at least {l.target}</span>
              <span
                className={cn(
                  "text-right tabular-nums",
                  l.status === "hit"
                    ? "text-ok"
                    : l.status === "missed"
                      ? "text-bad"
                      : "text-faint",
                )}
                title={
                  l.measured !== undefined
                    ? `${l.players} ${l.origin === "real" ? "real players" : "of your plays"}`
                    : undefined
                }
              >
                {l.measured !== undefined
                  ? `${l.measured} (${l.players} ${l.origin === "real" ? "players" : "dev"})`
                  : "–"}
              </span>
              <Badge tone={s.tone}>{s.label}</Badge>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
