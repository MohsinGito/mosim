import { money } from "@/areas/shared/Session";
import { useCost } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { CostRow } from "@/generated/CostRow";
import { Card, EmptyState, Meter, Section, Skeleton, Stat } from "@/kit";

function CostTable({
  title,
  rows,
  keyLabel,
  name = (key) => key,
}: {
  title: string;
  rows: CostRow[];
  keyLabel: string;
  /** How a row's key reads (an agent's id as its name). */
  name?: (key: string) => string;
}) {
  if (rows.length === 0) return null;
  return (
    <Section title={title}>
      <Card className="overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-bg-2 text-left text-xs text-faint">
            <tr>
              <th className="px-3 py-2 font-medium">{keyLabel}</th>
              <th className="px-3 py-2 text-right font-medium">Cost</th>
              <th className="px-3 py-2 text-right font-medium">Sessions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="px-3 py-1.5 font-mono text-xs text-fg">{name(r.key)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-fg">
                  {r.unmeasured === r.sessions && r.cost === 0 ? (
                    <span className="text-faint">not measured</span>
                  ) : (
                    money(r.cost)
                  )}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted">{r.sessions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </Section>
  );
}

/** Agents · cost view (doc 10 cost control, doc 14 "how to measure"). */
export function CostView() {
  const cost = useCost();
  const agents = useRpc("harness.list", {}).data ?? [];
  const agentName = (id: string) => agents.find((h) => h.id === id)?.label ?? id;
  if (!cost) return <Skeleton lines={6} className="p-6" />;
  const max = Math.max(0.01, ...cost.byDay.map((d) => d.cost));
  const budget = cost.perDayBudget;
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto grid max-w-[1000px] gap-8 px-6 py-6">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat
            label="Today"
            value={money(cost.today)}
            hint={budget != null ? `of ${money(budget)} budget` : "no daily budget"}
            tone={
              budget != null && cost.today >= budget
                ? "bad"
                : budget != null && cost.today >= 0.8 * budget
                  ? "warn"
                  : undefined
            }
          />
          <Stat label="This week" value={money(cost.week)} />
          <Stat label="All time" value={money(cost.total)} hint={`${cost.sessions} sessions`} />
          <Stat label="Running" value={cost.running} hint="sessions now" />
        </div>
        {budget != null ? (
          <Meter
            value={cost.today}
            max={budget}
            tone={cost.today >= budget ? "bad" : cost.today >= 0.8 * budget ? "warn" : "iris"}
          />
        ) : null}
        {cost.sessions === 0 ? (
          <Card>
            <EmptyState art="agents" title="No spend yet" compact>
              Costs show once a session runs.
            </EmptyState>
          </Card>
        ) : (
          <>
            <Section title="Last 14 days">
              <Card className="p-4">
                <div className="flex h-36 items-end gap-1.5" role="img" aria-label="Spend per day">
                  {cost.byDay.map((d) => (
                    <div
                      key={d.key}
                      className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1"
                    >
                      <div
                        title={`${d.key}: ${money(d.cost)} · ${d.sessions} sessions`}
                        className="w-full rounded-t-[3px] bg-[var(--chart-1)]"
                        style={{ height: `${Math.max(d.cost > 0 ? 3 : 0, (d.cost / max) * 100)}%` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex gap-1.5">
                  {cost.byDay.map((d, i) => (
                    <span
                      key={d.key}
                      className="min-w-0 flex-1 text-center font-mono text-2xs text-faint"
                    >
                      {i % 2 === 0 ? d.key.slice(5) : ""}
                    </span>
                  ))}
                </div>
              </Card>
            </Section>
            <CostTable title="By section" keyLabel="Section" rows={cost.bySection} />
            <CostTable title="By agent" keyLabel="Agent" rows={cost.byAgent} name={agentName} />
            <CostTable title="By job" keyLabel="Job" rows={cost.byJob} />
            <CostTable title="By week" keyLabel="Week of" rows={[...cost.byWeek].reverse()} />
            <CostTable title="By task" keyLabel="Task" rows={cost.byTask} />
          </>
        )}
      </div>
    </div>
  );
}
