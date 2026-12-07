import type { Amounts, JsonObject } from "@mosim/runtime";
import { type ReactNode, useState } from "react";
import { useTabName } from "@/app/gameTabs";
import { dragRef } from "@/data/attach";
import { useProjectId, useRun } from "@/data/project";
import {
  AreaHeader,
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  Segmented,
  Select,
  Skeleton,
  Slider,
} from "@/kit";
import { AlertTriangle, Plus, Sparkles } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Sparkline } from "../../run/Chart";
import { CustomPage, pageName } from "../../run/CustomPage";
import { BeforeAfter } from "./BeforeAfter";
import { DayChart } from "./DayChart";
import {
  addRow,
  type EconomyData,
  fileOf,
  type ListName,
  rawRows,
  removeRow,
  setField,
  useEconomy,
} from "./data";
import { columnsOf, Grid } from "./Grid";
import { CopiedBanner, currencyNames, useEconomyJob } from "./shared";
import {
  currencySentence,
  DEFAULT_SIM,
  fmt,
  type SimWarning,
  sinkSentence,
  unlockSentence,
} from "./sim";

type Sub = "overview" | "currencies" | "sources" | "sinks" | "knobs" | "tables";

const NEW_ROW: Record<ListName, (n: number) => JsonObject> = {
  currencies: (n) => ({
    id: n ? `currency-${n + 1}` : "gold",
    name: n ? "New currency" : "Gold",
    kind: "soft",
    start: n ? 0 : 100,
  }),
  sources: (n) => ({
    id: `source-${n + 1}`,
    name: "New reward",
    currency: "gold",
    amount: 10,
    per: "level",
  }),
  sinks: (n) => ({ id: `sink-${n + 1}`, name: "New cost", currency: "gold", amount: 100 }),
  unlocks: (n) => ({ id: `unlock-${n + 1}`, name: "New unlock", track: "level", at: 5 }),
  tuning: (n) => ({
    id: `knob-${n + 1}`,
    name: "New knob",
    value: 1,
    min: 0,
    max: 10,
    group: "General",
  }),
};

/** A view's name with its count after it, faint. */
function counted(label: string, n: number): ReactNode {
  return (
    <>
      {label}
      <span className="font-normal tabular-nums text-faint">{n.toLocaleString("en-US")}</span>
    </>
  );
}

/**
 * Economy (doc 17): what players earn and spend, in plain words first (from the simulator),
 * then a picture, then the numbers as grids. Edits reach the running game live.
 */
export function EconomyView() {
  const data = useEconomy();
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const openJob = useEconomyJob(data);
  const sub: Sub =
    (["overview", "currencies", "sources", "sinks", "knobs", "tables"] as const).find(
      (s) => s === path[0],
    ) ?? "overview";
  const ready = data && data.files.length > 0;
  const section = useRun()?.sections.find((s) => s.id === "economy");
  const pages = section?.views.filter((v) => v.page) ?? [];
  const custom = pages.find((p) => p.id === path[0]);

  const title = useTabName("economy", "Economy");
  const header = (
    <AreaHeader
      title={title}
      tabs={
        ready || pages.length ? (
          <Segmented<string>
            value={custom?.id ?? sub}
            onChange={(s) => navigate("economy", [s])}
            label="Economy view"
            options={[
              ...(ready ? economyTabs(data) : []),
              ...pages.map((p) => ({ value: p.id, label: pageName(p.id) })),
            ]}
          />
        ) : undefined
      }
      actions={
        data ? (
          ready ? (
            <Button
              variant="iris"
              icon={Sparkles}
              onClick={() =>
                openJob({
                  job: "balance",
                  title: "Balance this",
                  task: "Change the economy data to reach this goal, then say in one line what changes for the player.",
                  ask: "What should change? e.g. “the early game is too slow”, “gems pile up after a week”",
                })
              }
            >
              Balance this
            </Button>
          ) : null
        ) : null
      }
    />
  );

  if (custom && section) {
    return (
      <>
        {header}
        <CustomPage section={section} path={custom.path} />
      </>
    );
  }

  if (!data) {
    return (
      <>
        {header}
        <Skeleton lines={6} className="p-8" />
      </>
    );
  }

  if (data.files.length === 0) {
    return (
      <>
        {header}
        <EmptyState
          art="coin"
          title="No economy yet"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" icon={Plus} onClick={() => void addCurrency(data)}>
                Add a currency
              </Button>
              <Button onClick={() => navigate("study")}>Fill from a reference</Button>
              <Button
                variant="iris"
                icon={Sparkles}
                onClick={() =>
                  openJob({
                    job: "balance",
                    title: "Describe the economy",
                    task: "Write the economy the built game uses into .mosim/content/economy (currencies, sources, sinks, unlocks, curves) from the user's description and the docs; what isn't built yet stays in the docs. Set `per` on every source.",
                    ask: "What do players earn and spend? e.g. “gold from levels, gems from daily login, upgrades cost gold”",
                  })
                }
              >
                Describe it to the agent
              </Button>
            </div>
          }
        >
          What players earn and spend in the game so far. It fills in as features are built; the
          plan's numbers stay in the docs. Changes here show up in the game without touching code.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      {header}
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto px-6 pt-5 pb-10">
        <BeforeAfter data={data} />
        {sub === "overview" ? (
          <Overview
            data={data}
            onOpen={(s) => navigate("economy", [s])}
            onFix={(w) =>
              openJob({
                job: "balance",
                title: `Fix: ${w.message}`,
                task: `The economy simulation says: “${w.message}”${w.ref ? ` (${w.ref})` : ""}. Change the economy data so it no longer happens, then say in one line what changes for the player.`,
              })
            }
          />
        ) : sub === "knobs" ? (
          <Knobs data={data} />
        ) : sub === "tables" ? (
          <Tables data={data} />
        ) : (
          <ListEditor data={data} list={sub} />
        )}
      </div>
    </>
  );
}

async function addCurrency(data: EconomyData) {
  const project = useApp.getState().projectId;
  if (project) await addRow(project, data, "currencies", NEW_ROW.currencies(0));
}

/** Each currency's colour, by its place in the list (the chart series tokens). */
function colorsOf(data: EconomyData): Map<string, string> {
  return new Map(data.economy.currencies().map((c, i) => [c.id, `var(--chart-${(i % 6) + 1})`]));
}

/** A currency's mark: its colour as a dot on a faint tile. */
function CurrencyMark({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)]"
      style={{ background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      <span className="size-3 rounded-full" style={{ background: color }} />
    </span>
  );
}

/** "● 150 + ● 20": each currency's amount after its colour dot. */
function AmountText({
  amounts,
  names,
  colors,
}: {
  amounts: Amounts;
  names: Map<string, string>;
  colors: Map<string, string>;
}) {
  const parts = Object.entries(amounts).filter(([, n]) => n !== 0);
  if (parts.length === 0) return <span className="text-faint">nothing</span>;
  return (
    <>
      {parts.map(([c, n], i) => (
        <span key={c} title={names.get(c) ?? c}>
          {i > 0 ? <span className="text-faint"> + </span> : null}
          <span
            aria-hidden
            className="mr-1 inline-block size-2.5 rounded-full align-[-1px]"
            style={{ background: colors.get(c) ?? "var(--faint)" }}
          />
          <span className="tabular-nums text-fg">{fmt(n)}</span>
        </span>
      ))}
    </>
  );
}

function Overview({
  data,
  onOpen,
  onFix,
}: {
  data: EconomyData;
  onOpen: (s: Sub) => void;
  onFix: (w: SimWarning) => void;
}) {
  const currencies = data.economy.currencies();
  const [selected, setSelected] = useState<string | null>(null);
  const [asTable, setAsTable] = useState(false);
  const pick = selected ?? currencies.find((c) => c.kind !== "xp")?.id ?? currencies[0]?.id;
  const names = currencyNames(data);
  const colors = colorsOf(data);
  const sim = data.sim;
  const lastDay = sim.days[sim.days.length - 1];
  const sourceRows = firstById(data.economy.rows("sources"));
  const sinkRows = firstById(data.economy.rows("sinks"));
  const sources = [...sourceRows.keys()];
  const sinks = [...sinkRows.keys()];
  const nameIn = (rows: Map<string, JsonObject>, id: string) => {
    const name = rows.get(id)?.name;
    return typeof name === "string" ? name : id;
  };
  const perOf = (id: string) => {
    const per = sourceRows.get(id)?.per;
    return typeof per === "string" ? per : null;
  };
  const marks = pick
    ? sim.sinks.flatMap((s) =>
        s.first.day !== null && (data.economy.cost(s.id, { level: 1 })[pick] ?? 0) > 0
          ? [{ day: s.first.day, label: s.name }]
          : [],
      )
    : [];
  return (
    <div className="grid gap-5">
      {currencies.length === 0 ? (
        <Card className="p-4 text-sm text-muted">
          No currencies yet.{" "}
          <button type="button" className="text-accent" onClick={() => onOpen("currencies")}>
            Add one
          </button>{" "}
          so rewards and costs have something to move.
        </Card>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
          {currencies.map((c) => {
            const warn = sim.warnings.find((w) => w.ref === `currency:${c.id}`);
            const start = data.economy.start()[c.id] ?? 0;
            const cap = typeof c.cap === "number" ? c.cap : undefined;
            return (
              <Card
                key={c.id}
                {...dragRef(`currency:${c.id}`, names.get(c.id) ?? c.id)}
                interactive
                selected={c.id === pick}
                onClick={() => setSelected(c.id)}
                className="grid content-start gap-2.5 p-3.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <CurrencyMark color={colors.get(c.id) ?? "var(--faint)"} />
                  <h3 className="truncate text-sm font-semibold text-fg">{names.get(c.id)}</h3>
                  {typeof c.kind === "string" ? <Badge>{c.kind}</Badge> : null}
                  <span className="ml-auto shrink-0">
                    {warn ? (
                      <Badge tone="warn" title={warn.message}>
                        <AlertTriangle className="size-3" /> {WARNING_KINDS[warn.kind]}
                      </Badge>
                    ) : cap !== undefined ? (
                      <span className="text-xs text-faint">max {fmt(cap)}</span>
                    ) : start > 0 ? (
                      <span className="text-xs text-faint">starts at {fmt(start)}</span>
                    ) : null}
                  </span>
                </div>
                <p className="text-sm leading-normal text-muted">
                  {currencySentence(data.economy, sim, c.id)}
                </p>
                <div className="flex items-end justify-between gap-2">
                  <Sparkline
                    values={sim.days.map((d) => d.balance[c.id] ?? 0)}
                    color={colors.get(c.id) ?? "var(--chart-1)"}
                    width={150}
                    height={34}
                  />
                  <span className="shrink-0 text-xs text-faint">
                    day {sim.settings.days} ·{" "}
                    <span className="tabular-nums text-fg">{fmt(lastDay?.balance[c.id] ?? 0)}</span>
                  </span>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {pick ? (
        <Card className="overflow-hidden">
          <CardHead
            title={`${names.get(pick) ?? pick} by day`}
            badge={<Badge tone="info">Simulated</Badge>}
            description="What the simulated player holds at the end of each day"
            actions={
              <Segmented<"chart" | "numbers">
                value={asTable ? "numbers" : "chart"}
                onChange={(v) => setAsTable(v === "numbers")}
                size="sm"
                label="Show as"
                options={[
                  { value: "chart", label: "Chart" },
                  { value: "numbers", label: "Numbers" },
                ]}
              />
            }
          />
          <div className="grid grid-cols-[minmax(0,1fr)_240px]">
            <div className="min-w-0 px-2 py-2">
              <DayChart
                values={sim.days.map((d) => Math.round(d.balance[pick] ?? 0))}
                unit={names.get(pick) ?? pick}
                color={colors.get(pick) ?? "var(--chart-1)"}
                marks={marks}
                asTable={asTable}
              />
            </div>
            <SimulatedPlayer data={data} onEdit={() => onOpen("knobs")} />
          </div>
        </Card>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHead
            title="Earn"
            description="Where currencies come from"
            actions={<AllLink count={sources.length} onClick={() => onOpen("sources")} />}
          />
          {sources.length === 0 ? (
            <p className="p-3.5 text-sm text-muted">
              Nothing gives currency yet. Add a source in Earn.
            </p>
          ) : (
            <ListTable head={["Source", "Gives", "Per"]}>
              {sources.slice(0, PREVIEW).map((id) => (
                <tr key={id} {...dragRef(`source:${id}`, nameIn(sourceRows, id))}>
                  <Td className="font-medium text-fg">{nameIn(sourceRows, id)}</Td>
                  <Td className="text-right">
                    <AmountText
                      amounts={data.economy.reward(id, { level: 1 })}
                      names={names}
                      colors={colors}
                    />
                  </Td>
                  <Td>{perOf(id) ?? <span className="text-faint">not set</span>}</Td>
                </tr>
              ))}
            </ListTable>
          )}
        </Card>
        <Card className="overflow-hidden">
          <CardHead
            title="Spend"
            description="Where it goes, and when the simulated player first buys it"
            actions={<AllLink count={sinks.length} onClick={() => onOpen("sinks")} />}
          />
          {sinks.length === 0 ? (
            <p className="p-3.5 text-sm text-muted">
              Nothing costs anything yet. Add a sink in Spend.
            </p>
          ) : (
            <ListTable head={["Sink", "Costs", "First bought"]}>
              {sinks.slice(0, PREVIEW).map((id) => {
                const s = sim.sinks.find((x) => x.id === id);
                return (
                  <tr key={id} {...dragRef(`sink:${id}`, nameIn(sinkRows, id))}>
                    <Td className="font-medium text-fg">{nameIn(sinkRows, id)}</Td>
                    <Td className="text-right">
                      <AmountText
                        amounts={data.economy.cost(id, { level: 1 })}
                        names={names}
                        colors={colors}
                      />
                    </Td>
                    <Td title={sinkSentence(sim, id)}>
                      {!s ? (
                        <span className="text-faint">not simulated</span>
                      ) : s.first.day !== null ? (
                        `day ${s.first.day}${s.tiers !== null ? ` · ${s.bought} of ${s.tiers} tiers` : ""}`
                      ) : s.bought === 0 ? (
                        <Badge tone="warn">never affordable</Badge>
                      ) : (
                        `not within ${sim.settings.days} days`
                      )}
                    </Td>
                  </tr>
                );
              })}
            </ListTable>
          )}
        </Card>
      </div>
      {sim.warnings.length > 0 ? (
        <Warnings
          warnings={sim.warnings}
          days={sim.settings.days}
          onOpen={(w) => {
            const kind = w.ref?.split(":")[0];
            if (kind === "unlock") useApp.getState().navigate("progression", ["unlocks"]);
            else if (kind === "sink") onOpen("sinks");
            else if (kind === "source") onOpen("sources");
            else if (kind === "currency") onOpen("currencies");
            else onOpen("sources");
          }}
          onFix={onFix}
        />
      ) : null}
    </div>
  );
}

function ListTable({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <table className="w-full table-fixed border-collapse text-sm">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th
              key={h}
              className={cn(
                "h-7 border-b border-line px-3.5 text-left text-2xs font-medium text-faint",
                i === 1 && "text-right",
              )}
            >
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="[&_tr:hover_td]:bg-surface-2 [&_tr:last-child_td]:border-b-0">
        {children}
      </tbody>
    </table>
  );
}

function Td({
  children,
  className,
  title,
}: {
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <td
      title={title}
      className={cn("h-8 truncate border-b border-line px-3.5 text-muted", className)}
    >
      {children}
    </td>
  );
}

/** "All 14": opens the whole list (shown when the card holds only part of it). */
function AllLink({ count, onClick }: { count: number; onClick: () => void }) {
  if (count <= PREVIEW) return null;
  return (
    <button type="button" className="text-xs text-accent hover:underline" onClick={onClick}>
      All {count.toLocaleString("en-US")}
    </button>
  );
}

/** Rows shown per list on the Overview; the full lists are virtualized grids in their own views. */
const PREVIEW = 8;

/** The first row of each id (rows with one id add up to one source or sink). */
function firstById(rows: JsonObject[]): Map<string, JsonObject> {
  const out = new Map<string, JsonObject>();
  for (const r of rows) {
    const id = String(r.id ?? "");
    if (id && !out.has(id)) out.set(id, r);
  }
  return out;
}

const WARNING_KINDS: Record<SimWarning["kind"], string> = {
  inflation: "Piles up",
  dry: "Runs out",
  unaffordable: "Never affordable",
  unreached: "Never reached",
  skipped: "Left out",
};

/** Warnings shown before "Show all". */
const WARNINGS_SHOWN = 6;

/** The simulator's warnings, one row each with Open and an AI Fix. */
function Warnings({
  warnings,
  days,
  onOpen,
  onFix,
}: {
  warnings: SimWarning[];
  days: number;
  onOpen: (w: SimWarning) => void;
  onFix: (w: SimWarning) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = warnings.slice(0, all ? 200 : WARNINGS_SHOWN);
  return (
    <Card className="overflow-hidden">
      <CardHead
        icon={<AlertTriangle aria-hidden className="size-3.5 shrink-0 text-warn" />}
        title="Worth a look"
        badge={<Badge tone="warn">{warnings.length.toLocaleString("en-US")}</Badge>}
        description={`From the ${days}-day simulation`}
      />
      {shown.map((w) => (
        <div
          key={w.message}
          className="flex items-start gap-2.5 border-b border-line px-3.5 py-2.5 last:border-b-0"
        >
          <Badge tone={w.kind === "skipped" ? "neutral" : "warn"} className="mt-px shrink-0">
            {WARNING_KINDS[w.kind]}
          </Badge>
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-sm text-fg">{w.message}</span>
            {w.ref ? <span className="font-mono text-2xs text-faint">{w.ref}</span> : null}
          </div>
          <Button size="sm" onClick={() => onOpen(w)}>
            Open
          </Button>
          {w.kind !== "skipped" ? (
            <Button
              size="sm"
              variant="ghost"
              icon={Sparkles}
              className="text-iris hover:text-iris"
              onClick={() => onFix(w)}
            >
              Fix
            </Button>
          ) : null}
        </div>
      ))}
      {warnings.length > shown.length ? (
        <button
          type="button"
          className="w-full border-t border-line px-3.5 py-2 text-left text-xs text-accent hover:underline"
          onClick={() => setAll(true)}
        >
          {all
            ? `${(warnings.length - shown.length).toLocaleString("en-US")} more not shown`
            : `Show all ${warnings.length.toLocaleString("en-US")}`}
        </button>
      ) : null}
    </Card>
  );
}

/** The simulated player beside the chart: the `sim.*` knobs as sliders. */
function SimulatedPlayer({ data, onEdit }: { data: EconomyData; onEdit: () => void }) {
  const commit = useKnobCommit(data);
  const rows = rawRows(data, "tuning");
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  return (
    <div className="flex flex-col gap-3.5 border-l border-line p-3.5">
      <div className="flex items-center">
        <span className="text-2xs font-semibold tracking-wide text-faint uppercase">
          Simulated player
        </span>
        <button type="button" className="ml-auto text-xs text-faint hover:text-fg" onClick={onEdit}>
          Edit
        </button>
      </div>
      {SIM_KNOBS.map((k) => {
        const row = rows.find((r) => r.id === k.id);
        const value = drafts[k.id] ?? (typeof row?.value === "number" ? row.value : k.value);
        return (
          <div key={k.id} className="grid gap-1.5" {...dragRef(`tune:${k.id}`, k.name)}>
            <div className="flex items-baseline text-xs">
              <span className="text-muted">{k.short}</span>
              <span className="ml-auto font-mono text-2xs text-fg tabular-nums">{fmt(value)}</span>
            </div>
            <Slider
              label={k.name}
              value={value}
              min={k.min}
              max={k.max}
              step={k.step}
              onChange={(v) => setDrafts((d) => ({ ...d, [k.id]: v }))}
              onCommit={(v) => {
                setDrafts(({ [k.id]: _, ...rest }) => rest);
                commit(k.id, v, k);
              }}
            />
          </div>
        );
      })}
      <div className="h-px bg-line" />
      <p className="text-xs text-faint">
        Real players: <span className="font-medium text-muted">not measured</span>.
      </p>
    </div>
  );
}
/** The ref kind a list's rows drag into Ask Mosim as. */
const REF_KIND: Record<ListName, string> = {
  currencies: "currency",
  sources: "source",
  sinks: "sink",
  unlocks: "unlock",
  tuning: "tune",
};

function ListEditor({ data, list }: { data: EconomyData; list: ListName }) {
  const projectId = useProjectId();
  const rows = rawRows(data, list);
  const file = fileOf(data, `economy/${list}.json`);
  const columns = columnsOf(rows.length > 0 ? rows : [NEW_ROW[list](0)]);
  const note =
    list === "currencies"
      ? (r: JsonObject) => currencySentence(data.economy, data.sim, String(r.id ?? ""))
      : list === "sinks"
        ? (r: JsonObject) => sinkSentence(data.sim, String(r.id ?? ""))
        : list === "unlocks"
          ? (r: JsonObject) => unlockSentence(data.sim, String(r.id ?? ""))
          : undefined;
  return (
    <div className="flex min-h-[360px] flex-1 flex-col gap-2">
      <CopiedBanner file={file} />
      <Grid
        rows={rows}
        columns={columns}
        note={note}
        refOf={(r) => (typeof r.id === "string" && r.id ? `${REF_KIND[list]}:${r.id}` : undefined)}
        labelOf={(r) =>
          typeof r.name === "string" ? r.name : typeof r.id === "string" ? r.id : undefined
        }
        onSet={(i, p, v) => projectId && void setField(projectId, data, list, i, p, v)}
        onRemove={
          file?.generated || !projectId
            ? undefined
            : (i) => void removeRow(projectId, list, i, String(rows[i]?.id ?? ""))
        }
      />
      {!file?.generated && projectId ? (
        <div>
          <Button
            size="sm"
            icon={Plus}
            onClick={() => void addRow(projectId, data, list, NEW_ROW[list](rows.length))}
          >
            Add
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const SIM_KNOBS = [
  {
    id: "sim.sessionsPerDay",
    name: "Sessions a day",
    short: "Sessions a day",
    min: 1,
    max: 12,
    step: 1,
    value: DEFAULT_SIM.sessionsPerDay,
  },
  {
    id: "sim.minutesPerSession",
    name: "Minutes a session",
    short: "Minutes a session",
    min: 1,
    max: 60,
    step: 1,
    value: DEFAULT_SIM.minutesPerSession,
  },
  {
    id: "sim.levelsPerSession",
    name: "Levels a session",
    short: "Levels a session",
    min: 0,
    max: 20,
    step: 1,
    value: DEFAULT_SIM.levelsPerSession,
  },
  {
    id: "sim.days",
    name: "Days to simulate",
    short: "Days",
    min: 7,
    max: 90,
    step: 1,
    value: DEFAULT_SIM.days,
  },
];

/**
 * Saves a knob: its row in `tuning.json`, or a new row for a simulated-player knob that isn't
 * written yet.
 */
function useKnobCommit(data: EconomyData) {
  const projectId = useProjectId();
  const rows = rawRows(data, "tuning");
  return (id: string, value: number, fallback: (typeof SIM_KNOBS)[number] | undefined) => {
    if (!projectId) return;
    const i = rows.findIndex((r) => r.id === id);
    if (i >= 0) void setField(projectId, data, "tuning", i, ["value"], value);
    else if (fallback) {
      void addRow(projectId, data, "tuning", {
        id,
        name: fallback.name,
        value,
        min: fallback.min,
        max: fallback.max,
        step: fallback.step,
        group: "Simulated player",
      });
    }
  };
}

/** `tuning.json` as sliders, grouped, plus the simulated player. */
function Knobs({ data }: { data: EconomyData }) {
  const rows = rawRows(data, "tuning");
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const file = fileOf(data, "economy/tuning.json");
  const commit = useKnobCommit(data);
  const game = rows.filter((r) => typeof r.id === "string" && !r.id.startsWith("sim."));
  const groups = [...new Set(game.map((r) => (typeof r.group === "string" ? r.group : "General")))];
  const slider = (
    id: string,
    name: string,
    value: number,
    min: number,
    max: number,
    step: number,
    fallback?: (typeof SIM_KNOBS)[number],
  ) => (
    <div key={id} className="grid gap-1">
      <div {...dragRef(`tune:${id}`, name)} className="flex items-baseline justify-between text-sm">
        <span className="text-fg">{name}</span>
        <span className="font-mono text-xs tabular-nums text-fg">{fmt(drafts[id] ?? value)}</span>
      </div>
      <Slider
        label={name}
        value={drafts[id] ?? value}
        min={min}
        max={max}
        step={step}
        onChange={(v) => setDrafts((d) => ({ ...d, [id]: v }))}
        onCommit={(v) => {
          setDrafts(({ [id]: _, ...rest }) => rest);
          commit(id, v, fallback);
        }}
      />
      <span className="font-mono text-2xs text-faint">{id}</span>
    </div>
  );
  return (
    <div className="grid gap-4">
      <CopiedBanner file={file} />
      {groups.length === 0 ? (
        <Card className="p-4 text-sm text-muted">
          No knobs yet. Numbers that aren't rewards or prices (enemy health, spawn rate) go in{" "}
          <code className="font-mono">economy/tuning.json</code> and the game reads them with{" "}
          <code className="font-mono">economy.tune(id, fallback)</code>. The agent can move them
          there for you.
        </Card>
      ) : (
        groups.map((g) => (
          <Card key={g} className="overflow-hidden">
            <CardHead title={g} />
            <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4 p-3.5">
              {game
                .filter((r) => (typeof r.group === "string" ? r.group : "General") === g)
                .map((r) => {
                  const id = String(r.id);
                  const value = typeof r.value === "number" ? r.value : 0;
                  const min = typeof r.min === "number" ? r.min : Math.min(0, value);
                  const max = typeof r.max === "number" ? r.max : Math.max(1, value * 2);
                  const step = typeof r.step === "number" ? r.step : max - min > 20 ? 1 : 0.1;
                  return slider(
                    id,
                    typeof r.name === "string" ? r.name : id,
                    value,
                    min,
                    max,
                    step,
                  );
                })}
            </div>
          </Card>
        ))
      )}
      <Card className="overflow-hidden">
        <CardHead
          title="Simulated player"
          badge={<Badge tone="info">Simulated</Badge>}
          description="Who the simulator plays as. These are knobs too (sim.*), so agents and the tabs agree."
        />
        <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4 p-3.5">
          {SIM_KNOBS.map((k) => {
            const row = rows.find((r) => r.id === k.id);
            const value = typeof row?.value === "number" ? row.value : k.value;
            return slider(k.id, k.name, value, k.min, k.max, k.step, k);
          })}
        </div>
      </Card>
    </div>
  );
}

/** Other economy tables (`skus.csv`, copied reference tables), read-only. */
function Tables({ data }: { data: EconomyData }) {
  const tables = data.files.filter((f) => f.kind === "table");
  const [pick, setPick] = useState<string | null>(null);
  const file = tables.find((t) => t.id === pick) ?? tables[0];
  if (!file) {
    return (
      <Card className="p-4 text-sm text-muted">
        No other tables. Any <code className="font-mono">economy/&lt;name&gt;.csv</code> or{" "}
        <code className="font-mono">.json</code> list shows here, and the game reads it with{" "}
        <code className="font-mono">economy.rows("name")</code>.
      </Card>
    );
  }
  const rows = data.economy.rows(file.id);
  return (
    <div className="flex min-h-[360px] flex-1 flex-col gap-2">
      <div className="flex items-center gap-2">
        <Select
          value={file.id}
          onChange={setPick}
          options={tables.map((t) => ({ value: t.id, label: t.file.replace("economy/", "") }))}
          label="Table"
          size="sm"
        />
        <span className={cn("text-xs text-faint")}>
          {rows.length} rows · <code className="font-mono">economy.rows("{file.id}")</code>
        </span>
      </div>
      <CopiedBanner file={file} />
      <Grid rows={rows} columns={columnsOf(rows)} readOnly onSet={() => {}} />
    </div>
  );
}

/** The built-in views, with their counts. */
function economyTabs(data: EconomyData) {
  return [
    { value: "overview", label: "Overview" },
    {
      value: "currencies",
      label: counted("Currencies", data.economy.currencies().length),
    },
    {
      value: "sources",
      label: counted("Earn", firstById(data.economy.rows("sources")).size),
    },
    {
      value: "sinks",
      label: counted("Spend", firstById(data.economy.rows("sinks")).size),
    },
    { value: "knobs", label: "Knobs" },
    { value: "tables", label: "Tables" },
  ];
}
