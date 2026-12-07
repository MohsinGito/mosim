import {
  type Analysis,
  compare,
  fingerprint,
  labelText,
  type Overrides,
  pct,
  type Row,
} from "@mosim/runtime/retention";
import { useMemo, useState } from "react";
import type { RetentionState } from "@/generated/RetentionState";
import { Badge, Button, Card, EmptyState, Section, Select, Slider } from "@/kit";
import { useApp } from "@/stores/app";
import { Chart } from "../run/Chart";
import { useAnalysis } from "./data";
import { Panel } from "./Panel";

/**
 * Simulate (doc 22): survival per player type, as the median of seeded runs, and Compare: the same
 * seeds on a tried difficulty or another set. Anything fed by guesses is labelled "with your
 * numbers". Runs on every edit; 0 tokens.
 */
export function SimulateView({
  state,
  analysis,
  set,
  onSet,
}: {
  state: RetentionState;
  analysis: Analysis;
  set: string | undefined;
  onSet: (set: string | undefined) => void;
}) {
  const navigate = useApp((s) => s.navigate);
  const [asTable, setAsTable] = useState(false);
  const [tried, setTried] = useState<Record<string, number>>({});
  const [other, setOther] = useState<string>("");
  const overrides = useMemo<Overrides | undefined>(
    () => (Object.keys(tried).length > 0 ? { difficulty: tried } : undefined),
    [tried],
  );
  const triedAnalysis = useAnalysis(overrides ? state : undefined, set, overrides);
  const otherAnalysis = useAnalysis(other ? state : undefined, other || undefined);
  const { sim } = analysis;
  if (!sim) {
    return (
      <EmptyState
        art="compass"
        title="Nothing to simulate yet"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="primary" onClick={() => navigate("retention", ["players"])}>
              Player types
            </Button>
            <Button onClick={() => navigate("retention", ["funnel"])}>Steps and levels</Button>
          </div>
        }
      >
        {analysis.simMissing}. The simulation plays your player types through the levels in order,
        day by day, for free.
      </EmptyState>
    );
  }
  const sets = (state.files.sets as Row[]).map((s) => String(s.id));
  const levels = sim.spec.levels;
  const reachRows = levels.map((l, i) => ({
    level: l.label,
    ...Object.fromEntries(sim.types.map((t) => [t.name, Math.round((t.reach[i]?.mid ?? 0) * 100)])),
  }));
  const dayRows = Array.from({ length: sim.spec.days }, (_, d) => ({
    day: d + 1,
    ...Object.fromEntries(sim.types.map((t) => [t.name, Math.round((t.days[d]?.mid ?? 0) * 100)])),
  }));
  const names = sim.types.map((t) => t.name);
  const triedLines =
    triedAnalysis?.sim && overrides
      ? compare(fingerprint(analysis), fingerprint(triedAnalysis))
      : [];
  const otherLines =
    otherAnalysis?.sim && other ? compare(fingerprint(analysis), fingerprint(otherAnalysis)) : [];
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-2">
        {sets.length > 0 ? (
          <Select
            label="Player set"
            size="sm"
            value={set ?? sets[0] ?? ""}
            onChange={(v) => onSet(v)}
            options={sets.map((s) => ({ value: s, label: s }))}
          />
        ) : (
          <Badge>every type, equally</Badge>
        )}
        <Badge tone={analysis.label.kind === "what-if" ? "warn" : "accent"}>
          {labelText(analysis.label)}
        </Badge>
        <span className="text-xs text-faint">
          {sim.spec.runs} runs × {sim.spec.cohort} players, {sim.spec.days} days, seed{" "}
          {sim.spec.seed}
        </span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setAsTable(!asTable)}>
          {asTable ? "Chart" : "Table"}
        </Button>
      </div>

      <Panel
        title="How far each type gets"
        description="Share of each type that starts each level (median of runs, %)."
      >
        <Chart rows={reachRows} x="level" y={names} kind="line" format="int" asTable={asTable} />
      </Panel>
      <Panel title="Who is still playing" description="Share of each type playing on each day (%).">
        <Chart rows={dayRows} x="day" y={names} kind="line" format="int" asTable={asTable} />
      </Panel>

      <Section
        title="Compare"
        description="The same seeds on a change. Tried difficulties are a what-if with your numbers."
      >
        <Card className="grid gap-2 p-3">
          <span className="text-sm font-medium">Try a difficulty</span>
          {levels.map((l) => (
            <div key={l.id} className="grid grid-cols-[10rem_1fr_6rem] items-center gap-2 text-sm">
              <span className="truncate">{l.label}</span>
              <Slider
                label={`Try difficulty for ${l.label}`}
                tone="accent"
                value={tried[l.id] ?? l.difficulty}
                min={0}
                max={1}
                step={0.05}
                onChange={(v) => setTried((cur) => ({ ...cur, [l.id]: v }))}
              />
              <span className="text-right tabular-nums text-muted">
                {(tried[l.id] ?? l.difficulty).toFixed(2)}{" "}
                <span className="text-faint">
                  {l.from.difficulty === "declared"
                    ? "yours"
                    : l.from.difficulty === "bots"
                      ? "bots"
                      : "real"}
                </span>
              </span>
            </div>
          ))}
          {overrides ? (
            <div className="grid gap-1 border-t border-line pt-2 text-sm">
              {(triedLines.length > 0 ? triedLines : ["No type gets further or less far"]).map(
                (l) => (
                  <span key={l} className="text-muted">
                    With your numbers: {l}
                  </span>
                ),
              )}
              <Button
                size="sm"
                variant="ghost"
                className="justify-self-start"
                onClick={() => setTried({})}
              >
                Reset
              </Button>
            </div>
          ) : null}
        </Card>
        {sets.length > 1 ? (
          <Card className="grid gap-2 p-3">
            <div className="flex items-center gap-2 text-sm">
              <span className="font-medium">Against another set</span>
              <Select
                label="Other set"
                size="sm"
                value={other}
                onChange={setOther}
                options={[
                  { value: "", label: "pick a set" },
                  ...sets
                    .filter((s) => s !== (set ?? sets[0]))
                    .map((s) => ({ value: s, label: s })),
                ]}
              />
            </div>
            {otherLines.map((l) => (
              <span key={l} className="text-sm text-muted">
                {other}: {l}
              </span>
            ))}
          </Card>
        ) : null}
      </Section>

      <Panel
        title="Lost where"
        description="Share of all simulated players who don't come back, by level."
      >
        <div className="flex flex-wrap gap-2">
          {sim.all.lost.map((b, i) =>
            b.mid > 0 ? (
              <Badge key={levels[i]?.id ?? "end"}>
                {levels[i]?.label ?? "after the last level"}: {pct(b.mid)} ({pct(b.lo)}–{pct(b.hi)})
              </Badge>
            ) : null,
          )}
        </div>
        {analysis.label.kind === "what-if" ? (
          <p className="text-sm text-faint">
            A what-if: these never become leaks. Leaks need levels measured by plays or bot runs.
          </p>
        ) : null}
      </Panel>
    </div>
  );
}
