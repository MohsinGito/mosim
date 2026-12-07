import { useState } from "react";
import { useProjectId } from "@/data/project";
import type { RealSource } from "@/generated/RealSource";
import { Button, Card, Illustration } from "@/kit";
import { RefreshCw, Sparkles } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { pullReal } from "./data";

const STEPS = [
  ["The agent marks key moments", "Like “beats the first boss”. The game plays the same."],
  ["You and testers play", "Mosim counts how far each player gets."],
  ["Fix the biggest drop", "One click hands it to the agent."],
] as const;

/** When real players were last read, in plain words. */
function lastRead(real: RealSource): string {
  if (real.error) return `The last read failed: ${real.error}`;
  if (!real.pulledAt) return "Not read yet.";
  const when = new Date(real.pulledAt).toLocaleString();
  return real.added > 0
    ? `Last read ${when}: ${real.added} new events.`
    : `Last read ${when}: no players found yet.`;
}

/**
 * Retention before the game reports how far players get (doc 22): what's missing in one line, and
 * one main button. A game with its own analytics reads its real players; any game can ask the
 * agent to mark its steps so your own plays count too.
 */
export function Setup({
  plays,
  real,
  onMark,
}: {
  plays: number;
  real: RealSource;
  onMark: () => void;
}) {
  const projectId = useProjectId() ?? "";
  const navigate = useApp((s) => s.navigate);
  const [busy, setBusy] = useState(false);
  const played =
    plays > 0
      ? `Your game was played ${plays} time${plays === 1 ? "" : "s"} here, but it doesn't report how far players get yet.`
      : "Your game doesn't report how far players get yet.";
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-3 py-12 text-center">
      <Illustration name="signal" className="mb-1 h-24 w-36 text-line-2" />
      <h2 className="text-xl font-semibold tracking-[-0.02em]">See where players quit</h2>
      {real.adapter ? (
        <>
          <p className="max-w-md text-sm text-muted">
            Your game sends player data to its own analytics. Read it in to see where real players
            quit.
          </p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Button
              variant="primary"
              size="lg"
              icon={RefreshCw}
              loading={busy}
              onClick={() => {
                setBusy(true);
                void pullReal(projectId).finally(() => setBusy(false));
              }}
            >
              Read real players
            </Button>
            <Button size="lg" variant="ghost" icon={Sparkles} onClick={onMark}>
              Count my own plays too
            </Button>
          </div>
          <p className="text-xs text-faint">{lastRead(real)}</p>
        </>
      ) : (
        <>
          <p className="max-w-md text-sm text-muted">{played} The agent can hook that up.</p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Button variant="iris" size="lg" icon={Sparkles} onClick={onMark}>
              Set it up for me
            </Button>
            <Button size="lg" variant="ghost" onClick={() => navigate("retention", ["funnel"])}>
              I'll add steps myself
            </Button>
          </div>
        </>
      )}
      <ol className="mt-6 grid w-full gap-3 text-left sm:grid-cols-3">
        {STEPS.map(([title, says], i) => (
          <Card key={title} className="grid gap-1 px-3.5 py-3">
            <span className="text-xs font-semibold text-iris-2">{i + 1}</span>
            <span className="text-sm font-semibold">{title}</span>
            <span className="text-xs text-muted">{says}</span>
          </Card>
        ))}
      </ol>
    </div>
  );
}
