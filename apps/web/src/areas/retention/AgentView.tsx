import { useProjectId } from "@/data/project";
import type { RetentionState } from "@/generated/RetentionState";
import { Badge, Card, CardHead, NumberField } from "@/kit";
import { cn } from "@/lib/utils";
import { setMode } from "./data";

const MODES = [
  {
    value: "drive",
    title: "Only when I ask",
    says: "The agent stays out of it until you press a fix button.",
  },
  {
    value: "propose",
    title: "Suggests, I decide",
    says: "The agent fixes the drop you pick, then you keep or undo it.",
  },
  {
    value: "agent",
    title: "Fixes on its own",
    says: "The agent keeps fixing the biggest drop, up to a weekly token limit.",
  },
] as const;

/** Agent help (doc 22, Tokens): how much the agent does on retention, as three plain choices. */
export function AgentView({ state }: { state: RetentionState }) {
  const projectId = useProjectId() ?? "";
  const mode = MODES.find((m) => m.value === state.mode)?.value ?? "propose";
  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4">
      <Card className="overflow-hidden p-0">
        <CardHead title="How much should the agent do?" />
        <div className="grid gap-2.5 p-3.5 md:grid-cols-3">
          {MODES.map((m) => {
            const on = m.value === mode;
            return (
              <Card
                key={m.value}
                selected={on}
                onClick={() => void setMode(projectId, m.value, state.budget)}
                className="grid content-start gap-1 px-3.5 py-3"
              >
                <span className="flex items-center gap-2 text-sm font-semibold">
                  <span
                    aria-hidden
                    className={cn(
                      "grid size-3.5 place-items-center rounded-full border-2",
                      on ? "border-accent" : "border-line-2",
                    )}
                  >
                    {on ? <span className="size-1.5 rounded-full bg-accent" /> : null}
                  </span>
                  {m.title}
                </span>
                <span className="pl-5.5 text-xs text-muted">{m.says}</span>
              </Card>
            );
          })}
        </div>
        {mode === "agent" ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-line px-3.5 py-3 text-sm">
            <span className="flex-1 text-muted">
              Weekly token limit, so it never spends more than you want
            </span>
            <NumberField
              label="tokens/wk"
              value={state.budget ?? 0}
              min={0}
              step={10_000}
              className="w-40"
              onCommit={(b) => void setMode(projectId, "agent", b)}
            />
            {!state.budget ? <Badge tone="warn">set a limit to start</Badge> : null}
          </div>
        ) : null}
      </Card>
      <p className="text-xs text-faint">
        Looking at this page, trying changes and simulations cost nothing. Only agent work uses
        tokens.
      </p>
    </div>
  );
}
