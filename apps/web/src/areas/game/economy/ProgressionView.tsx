import type { JsonObject } from "@mosim/runtime";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useTabName } from "@/app/gameTabs";
import { dragRef } from "@/data/attach";
import { useItems, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import {
  AreaHeader,
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  IconButton,
  Input,
  NumberField,
  Resizable,
  SearchInput,
  Section,
  Segmented,
  Select,
  Skeleton,
  TreeRow,
} from "@/kit";
import { Activity, Copy, Plus, Sparkles } from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Sparkline } from "../../run/Chart";
import { matches, NavFolder, useOpenGroups } from "../NavGroups";
import { BeforeAfter, useBaseline } from "./BeforeAfter";
import { CurveEditor } from "./CurveEditor";
import {
  type CurveTable,
  closestShape,
  curveFamilies,
  inFamily,
  newCurve,
  readCurve,
  SHAPES,
  type Shape,
  shapeValues,
  writeCurve,
} from "./curves";
import {
  addRow,
  type EconomyData,
  economyOf,
  fileOf,
  rawRows,
  removeRow,
  setField,
  useEconomy,
  writeCsv,
} from "./data";
import { columnsOf, Grid } from "./Grid";
import { CopiedBanner, currencyNames, useEconomyJob } from "./shared";
import { fmt, minutesToLevel, type SimResult, sinkSentence, unlockSentence } from "./sim";

/**
 * Progression (doc 17): curves as shapes you drag, and what opens when. Each leads with
 * what it means for the player ("level 20 takes about 3 h of play"). Curves and Unlocks are tabs in
 * the header; the side list finds a curve by words and groups curves by family.
 */
export function ProgressionView() {
  const data = useEconomy();
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const [query, setQuery] = useState("");
  const families = useOpenGroups("game.progression");
  const openJob = useEconomyJob(data);
  const title = useTabName("progression", "Progression");
  const header = (
    <AreaHeader
      title={title}
      tabs={
        data ? (
          <Segmented<"all" | "unlocks">
            value={path[0] === "unlocks" || data.curves.length === 0 ? "unlocks" : "all"}
            onChange={(t) => navigate("progression", [t])}
            options={[
              ...(data.curves.length > 0
                ? [{ value: "all" as const, label: counted("Curves", data.curves.length) }]
                : []),
              { value: "unlocks", label: counted("Unlocks", rawRows(data, "unlocks").length) },
            ]}
            label="Progression view"
          />
        ) : undefined
      }
      actions={
        data ? (
          <Button
            variant="iris"
            icon={Sparkles}
            onClick={() =>
              openJob({
                job: "balance",
                title: "Balance progression",
                task: "Change curves and unlocks to reach this goal, then say in one line what changes for the player.",
                ask: "What should change? e.g. “levels 10–20 drag”, “the arena should open on day 2”",
              })
            }
          >
            Balance this
          </Button>
        ) : null
      }
    />
  );
  if (!data) {
    return (
      <>
        {header}
        <Skeleton lines={6} className="p-8" />
      </>
    );
  }
  const open = path[0] ?? (data.curves.length > 0 ? "all" : "unlocks");
  const go = (id: string) => navigate("progression", [id]);
  const find = query.trim();
  const shown = find ? data.curves.filter((id) => matches(find, id)) : data.curves;
  const xp = data.sim.xpCurve;
  const row = (id: string, label = id, depth = 0) => (
    <TreeRow
      key={id}
      {...dragRef(`curve:${id}`, label)}
      icon={Activity}
      name={label}
      depth={depth}
      selected={id === open}
      onClick={() => go(id)}
      title={id}
      badge={
        id === xp ? (
          <Badge className="ml-auto">xp</Badge>
        ) : fileOf(data, `economy/curves/${id}.csv`)?.generated ? (
          <Badge className="ml-auto">copied</Badge>
        ) : null
      }
    />
  );

  return (
    <>
      {header}
      <div className="flex min-h-0 flex-1">
        <Resizable
          as="nav"
          id="game.progression.nav"
          edge="right"
          size={248}
          min={180}
          max={420}
          aria-label="Curves and unlocks"
          className="flex min-h-0 flex-col border-r border-line"
        >
          <form
            className="shrink-0 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (shown[0]) go(shown[0]);
            }}
          >
            <SearchInput value={query} onChange={setQuery} placeholder="Find a curve" />
          </form>
          <div className="grid min-h-0 flex-1 content-start gap-1 overflow-auto px-1.5 pb-2">
            {find ? (
              <div className="grid gap-px">
                {shown.length === 0 ? (
                  <p className="px-2 py-1 text-sm text-muted">
                    No curve is called “{find}”. Try part of its id.
                  </p>
                ) : (
                  shown.map((id) => row(id))
                )}
              </div>
            ) : (
              <>
                <div className="grid gap-px">
                  {xp && data.curves.includes(xp) && data.curves.length > 8 ? row(xp) : null}
                </div>
                {curveFamilies(data.curves).map((f) =>
                  f.label === null ? (
                    <div key={f.key} className="grid gap-px">
                      {f.items.map((id) => row(id))}
                    </div>
                  ) : (
                    <NavFolder
                      key={f.key}
                      label={f.label}
                      count={f.items.length}
                      open={families.isOpen(f, f.items.includes(open))}
                      onToggle={(o) => families.toggle(f.key, o)}
                    >
                      {f.items.map((id) => row(id, inFamily(id, f), 1))}
                    </NavFolder>
                  ),
                )}
              </>
            )}
          </div>
          <div className="shrink-0 border-t border-line p-2">
            <NewCurve data={data} onMade={go} />
          </div>
        </Resizable>
        <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-auto px-6 pt-5 pb-10">
          <BeforeAfter data={data} />
          {open === "unlocks" ? (
            <Unlocks data={data} />
          ) : data.curveFiles[open] !== undefined ? (
            <CurvePage key={open} data={data} id={open} />
          ) : data.curves.length > 0 ? (
            <AllCurves data={data} ids={shown} query={find} onOpen={go} />
          ) : (
            <EmptyState art="coin" title="No curves yet">
              Curves show up here as the features that use them are built. A curve is a CSV in{" "}
              <code className="font-mono">economy/curves/</code>: the level first, then values (XP
              to the next level, upgrade cost). Make one on the left, or ask the agent with “Balance
              this”.
            </EmptyState>
          )}
        </div>
      </div>
    </>
  );
}

/** Every curve as a card by family: its shape, its range, and whether the game reads it. */
function AllCurves({
  data,
  ids,
  query,
  onOpen,
}: {
  data: EconomyData;
  ids: string[];
  query: string;
  onOpen: (id: string) => void;
}) {
  const items = useItems("curve");
  const tables = useMemo(
    () => new Map(ids.map((id) => [id, readCurve(data.curveFiles[id] ?? "")])),
    [ids, data.curveFiles],
  );
  if (ids.length === 0) {
    return (
      <p className="text-sm text-muted">
        No curve is called “{query}”. Clear the search to see all {data.curves.length}.
      </p>
    );
  }
  return (
    <div className="grid gap-5">
      {curveFamilies(ids).map((f) => (
        <Section
          key={f.key}
          title={f.label ?? "Curves"}
          actions={<span className="text-xs text-faint">{f.items.length}</span>}
        >
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2">
            {f.items.map((id) => {
              const t = tables.get(id);
              const values = t?.values[0] ?? [];
              const uses = items?.find((i) => i.id === id)?.codeUses ?? 0;
              return (
                <Card
                  key={id}
                  {...dragRef(`curve:${id}`, inFamily(id, f))}
                  interactive
                  onClick={() => onOpen(id)}
                  className="grid gap-1.5 p-3"
                >
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium" title={id}>
                      {inFamily(id, f)}
                    </span>
                    {id === data.sim.xpCurve ? <Badge className="ml-auto">xp</Badge> : null}
                  </div>
                  <Sparkline values={values} />
                  <span className="truncate text-xs tabular-nums text-faint">
                    {t?.xs.length ?? 0} {t?.x ?? "level"}s · {fmt(values[0] ?? 0)} →{" "}
                    {fmt(values[values.length - 1] ?? 0)}
                    {t && t.columns.length > 1 ? ` · ${plural(t.columns.length, "column")}` : ""}
                    {uses === 0 ? " · not read in code" : ""}
                  </span>
                </Card>
              );
            })}
          </div>
        </Section>
      ))}
    </div>
  );
}

function NewCurve({ data, onMade }: { data: EconomyData; onMade: (id: string) => void }) {
  const projectId = useProjectId();
  const [adding, setAdding] = useState(false);
  const [id, setId] = useState("");
  const clean = id
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-");
  const taken = data.curves.includes(clean);
  if (!adding) {
    return (
      <Button
        size="sm"
        variant="ghost"
        icon={Plus}
        className="w-full justify-start"
        onClick={() => setAdding(true)}
      >
        New curve
      </Button>
    );
  }
  return (
    <form
      className="flex gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (!projectId || !clean || taken) return;
        const column = clean.includes("xp") ? "xp" : "value";
        void writeCsv(
          projectId,
          `economy/curves/${clean}.csv`,
          writeCurve(newCurve(column, 20, 100, 10_000)),
        );
        setId("");
        setAdding(false);
        onMade(clean);
      }}
    >
      <Input
        autoFocus
        value={id}
        onChange={(e) => setId(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setAdding(false);
        }}
        onBlur={() => !id && setAdding(false)}
        placeholder="new curve id"
        aria-label="New curve id"
        className="h-7 text-sm"
      />
      <Button
        type="submit"
        size="sm"
        icon={Plus}
        disabled={!clean || taken}
        aria-label="Add curve"
      />
    </form>
  );
}

/** What a non-XP curve means for the player, from the simulation and what uses it. */
function curveMeaning(data: EconomyData, id: string): string[] {
  const out: string[] = [];
  const names = currencyNames(data);
  for (const list of ["sinks", "sources"] as const) {
    for (const r of data.economy.rows(list).filter((x) => x.curve === id)) {
      const rid = String(r.id ?? "");
      const name = typeof r.name === "string" ? r.name : rid;
      if (list === "sinks") out.push(`${name}: ${sinkSentence(data.sim, rid)}`);
      else {
        const cur = typeof r.currency === "string" ? (names.get(r.currency) ?? r.currency) : "";
        out.push(`${name} gives ${cur || "its amounts"} from this curve.`);
      }
    }
  }
  return out.filter(Boolean);
}

/** "48 min", "2 h 10 min", "9 h". */
function clock(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/**
 * Three levels worth reading on an XP curve: a quarter, half way and the last; when the simulated
 * player stops short of the last, half of where they get to and where they get to come first.
 */
function keyLevels(last: number, reached: number): number[] {
  const marks =
    reached >= last
      ? [Math.round(last / 4), Math.round(last / 2), last]
      : [Math.round(reached / 2), reached, last];
  return [...new Set(marks)].filter((l) => l >= 2);
}

/** Play time to reach key levels, simulated; the change since Mosim's last job when there is one. */
function LevelTimes({ sim, before, last }: { sim: SimResult; before?: SimResult; last: number }) {
  const levels = keyLevels(last, Math.max(1, ...sim.levels));
  if (levels.length === 0) return null;
  return (
    <Card className="grid grid-flow-col auto-cols-fr overflow-hidden">
      {levels.map((l) => {
        const now = minutesToLevel(sim, l);
        const was = before ? minutesToLevel(before, l) : null;
        const delta = now !== null && was !== null ? now - was : 0;
        return (
          <div key={l} className="grid gap-0.5 border-line px-3.5 py-3 not-last:border-r">
            <span className="text-2xs font-semibold tracking-wide text-faint uppercase">
              Level {l}
            </span>
            <span className="text-2xl font-semibold tracking-[-0.02em] tabular-nums text-fg">
              {now === null ? "Not reached" : clock(now)}
            </span>
            <span className="text-xs text-faint">
              {now === null ? `in ${sim.settings.days} days · simulated` : "of play · simulated"}
              {delta !== 0 ? (
                <span className={cn("ml-1.5", delta < 0 ? "text-ok" : "text-warn")}>
                  {delta < 0 ? "−" : "+"}
                  {clock(Math.abs(delta))}
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
    </Card>
  );
}

function CurvePage({ data, id }: { data: EconomyData; id: string }) {
  const projectId = useProjectId();
  const file = fileOf(data, `economy/curves/${id}.csv`);
  const text = data.curveFiles[id] ?? "";
  const table = useMemo(() => readCurve(text), [text]);
  const [column, setColumn] = useState(0);
  const [draft, setDraft] = useState<number[] | null>(null);
  const [asTable, setAsTable] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new file text drops the drag draft
  useEffect(() => setDraft(null), [text]);
  const col = Math.min(column, Math.max(table.columns.length - 1, 0));
  const values = draft ?? table.values[col] ?? [];
  const readOnly = Boolean(file?.generated);
  const usage = useItems("curve")?.find((i) => i.id === id);
  const reference = useRpc(
    "economy.reference",
    projectId ? { project: projectId, file: `economy/curves/${id}.csv` } : null,
  );
  const ghost = useMemo(() => {
    const ref = reference.data;
    const name = table.columns[col];
    if (!ref?.source || !name) return undefined;
    const byX = new Map(ref.rows.map((r) => [Number(r[table.x]), Number(r[name])]));
    const g = table.xs.map((x) => byX.get(x) ?? Number.NaN);
    return g.every(Number.isFinite) ? g : undefined;
  }, [reference.data, table, col]);
  // The economy before Mosim's last job: its curve as a faint line, its sim for the time change.
  const baseline = useBaseline((s) => s.baseline);
  const old = baseline && baseline.project === projectId ? baseline.files : null;
  const beforeSim = useMemo(() => (old ? economyOf(old).sim : undefined), [old]);
  const before = useMemo(() => {
    const oldText = old?.curveFiles[id];
    const name = table.columns[col];
    if (oldText === undefined || oldText === text || !name) return undefined;
    const t = readCurve(oldText);
    const k = t.columns.indexOf(name);
    if (k < 0) return undefined;
    const byX = new Map(t.xs.map((x, i) => [x, t.values[k]?.[i] ?? Number.NaN]));
    const b = table.xs.map((x) => byX.get(x) ?? Number.NaN);
    return b.every(Number.isFinite) ? b : undefined;
  }, [old, id, text, table, col]);

  const save = (next: CurveTable) =>
    projectId && void writeCsv(projectId, `economy/curves/${id}.csv`, writeCurve(next));
  const withColumn = (vals: number[]): CurveTable => ({
    ...table,
    values: table.values.map((v, i) => (i === col ? vals : v)),
  });
  const shape = closestShape(values);
  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? 0;
  const isXp = id === data.sim.xpCurve;
  const meaning = isXp ? [] : curveMeaning(data, id);
  const call = `economy.curve("${id}")`;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-baseline gap-2.5">
        <h2 className="text-lg font-semibold">{id}</h2>
        <span className="text-sm text-muted">
          {plural(table.xs.length, table.x)} ·{" "}
          {usage ? `read in code ${usage.codeUses}×` : "not read in code yet"}
        </span>
        <span className="ml-auto flex items-center gap-1 self-center">
          <code className="font-mono text-xs text-faint">{call}</code>
          <IconButton
            size="sm"
            icon={Copy}
            label="Copy"
            onClick={() =>
              void navigator.clipboard.writeText(call).then(() => toast.success("Copied"))
            }
          />
        </span>
      </div>
      {isXp ? (
        <LevelTimes
          sim={data.sim}
          last={table.xs[table.xs.length - 1] ?? 1}
          {...(beforeSim ? { before: beforeSim } : {})}
        />
      ) : meaning.length > 0 ? (
        <Card className="grid gap-1 px-3.5 py-3 text-sm">
          {meaning.map((m) => (
            <p key={m}>{m}</p>
          ))}
        </Card>
      ) : null}
      <CopiedBanner file={file} />
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
          {table.columns.length > 1 ? (
            <Select
              value={String(col)}
              onChange={(v) => {
                setColumn(Number(v));
                setDraft(null);
              }}
              options={table.columns.map((c, i) => ({ value: String(i), label: c }))}
              label="Column"
              size="sm"
            />
          ) : null}
          {!readOnly ? (
            <>
              <span className="text-2xs text-faint">Shape</span>
              <Segmented<Shape | "custom">
                value={shape ?? "custom"}
                onChange={(s) =>
                  s !== "custom" && save(withColumn(shapeValues(s, values.length, first, last)))
                }
                options={[
                  ...SHAPES.map((s) => ({ value: s.value, label: s.label, hint: s.hint })),
                  ...(shape ? [] : [{ value: "custom" as const, label: "Custom" }]),
                ]}
                size="sm"
                label="Shape"
              />
              <span aria-hidden className="mx-1 h-4 w-px bg-line-2" />
              <NumberField
                label="from"
                value={first}
                onCommit={(v) =>
                  save(withColumn(shapeValues(shape ?? "steep", values.length, v, last)))
                }
                className="w-28"
              />
              <NumberField
                label="to"
                value={last}
                onCommit={(v) =>
                  save(withColumn(shapeValues(shape ?? "steep", values.length, first, v)))
                }
                className="w-28"
              />
              <NumberField
                label={`${table.x}s`}
                value={table.xs.length}
                min={2}
                max={500}
                onCommit={(n) => save(resize(table, n, shape ?? "steep"))}
                className="w-24"
              />
            </>
          ) : null}
          <Segmented<"curve" | "numbers">
            value={asTable ? "numbers" : "curve"}
            onChange={(v) => setAsTable(v === "numbers")}
            size="sm"
            label="Show as"
            className="ml-auto"
            options={[
              { value: "curve", label: "Curve" },
              { value: "numbers", label: "Numbers" },
            ]}
          />
        </div>
        {asTable ? (
          <div className="flex h-[360px] flex-col">
            <Grid
              rows={table.xs.map((x, i) => {
                const row: JsonObject = { [table.x]: x };
                table.columns.forEach((c, ci) => {
                  row[c] = table.values[ci]?.[i] ?? 0;
                });
                return row;
              })}
              columns={[table.x, ...table.columns].map((c) => ({
                key: c,
                path: [c],
                kind: "number",
              }))}
              readOnly={readOnly}
              onSet={(i, p, v) => {
                const ci = table.columns.indexOf(p[0] ?? "");
                if (ci < 0 || typeof v !== "number") return;
                save({
                  ...table,
                  values: table.values.map((vals, k) =>
                    k === ci ? vals.map((x, j) => (j === i ? v : x)) : vals,
                  ),
                });
              }}
            />
          </div>
        ) : (
          <>
            <div className="px-2 pt-2">
              <CurveEditor
                xs={table.xs}
                values={values}
                ghost={ghost}
                before={before}
                xLabel={table.x}
                yLabel={table.columns[col] ?? ""}
                readOnly={readOnly}
                onChange={setDraft}
                onCommit={(v) => save(withColumn(v))}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4 px-3.5 pb-3 text-xs">
              <Legend className="h-[2.2px] bg-accent">Now</Legend>
              {before ? (
                <Legend className="h-[1.5px] bg-iris opacity-60">Before the agent's change</Legend>
              ) : null}
              {ghost ? (
                <Legend className="border-t-[1.5px] border-dashed border-muted">
                  Reference
                  {reference.data?.source ? ` · ${reference.data.source}` : ""}
                </Legend>
              ) : null}
              {!readOnly ? <span className="ml-auto text-faint">Drag a point</span> : null}
            </div>
          </>
        )}
      </Card>
      {isXp && rawRows(data, "unlocks").length > 0 ? <UnlocksCard data={data} /> : null}
    </div>
  );
}

function Legend({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-muted">
      <span aria-hidden className={cn("inline-block w-[18px]", className)} />
      {children}
    </span>
  );
}

/** More or fewer rows, keeping each column's start and end and its shape. */
function resize(t: CurveTable, n: number, shape: Shape): CurveTable {
  const first = t.xs[0] ?? 1;
  const xs = Array.from({ length: n }, (_, i) => first + i);
  return {
    ...t,
    xs,
    values: t.values.map((v) => shapeValues(shape, n, v[0] ?? 0, v[v.length - 1] ?? 0)),
  };
}

/** The unlocks timeline in a card: one lane per track, Add unlock in the head. */
function UnlocksCard({ data }: { data: EconomyData }) {
  const projectId = useProjectId();
  const rows = rawRows(data, "unlocks");
  const file = fileOf(data, "economy/unlocks.json");
  const tracks = [...new Set(rows.map((r) => (typeof r.track === "string" ? r.track : "level")))];
  const editable = Boolean(projectId);
  return (
    <Card className="overflow-hidden">
      <CardHead
        title="Unlocks"
        description={`What opens when${editable ? " · drag a marker to move it" : ""}`}
        actions={
          projectId && !file?.generated ? (
            <Button
              size="sm"
              variant="ghost"
              icon={Plus}
              onClick={() =>
                void addRow(projectId, data, "unlocks", {
                  id: `unlock-${rows.length + 1}`,
                  name: "New unlock",
                  track: tracks[0] ?? "level",
                  at: 10,
                })
              }
            >
              Add unlock
            </Button>
          ) : null
        }
      />
      <div className="pt-2">
        {tracks.map((track) => (
          <Lane
            key={track}
            rows={rows}
            track={track}
            editable={editable}
            note={(id) => unlockSentence(data.sim, id)}
            onMove={(i, at) =>
              projectId && void setField(projectId, data, "unlocks", i, ["at"], at)
            }
          />
        ))}
        <div className="mr-3.5 ml-[90px] flex justify-between pt-1.5 pb-3 font-mono text-2xs text-faint">
          <span>start</span>
          <span>25%</span>
          <span>50%</span>
          <span>75%</span>
          <span>end</span>
        </div>
      </div>
    </Card>
  );
}

/** Unlocks on a timeline per track; drag a marker to move it, or edit the grid. */
function Unlocks({ data }: { data: EconomyData }) {
  const projectId = useProjectId();
  const rows = rawRows(data, "unlocks");
  const file = fileOf(data, "economy/unlocks.json");
  if (rows.length === 0) {
    return (
      <EmptyState
        art="coin"
        title="Nothing opens over time yet"
        action={
          projectId ? (
            <Button
              variant="primary"
              icon={Plus}
              onClick={() =>
                void addRow(projectId, data, "unlocks", {
                  id: "arena",
                  name: "Arena",
                  track: "level",
                  at: 5,
                })
              }
            >
              Add an unlock
            </Button>
          ) : null
        }
      >
        Modes, features and areas that open at a level (or chapter, day) go in{" "}
        <code className="font-mono">economy/unlocks.json</code>; the game checks them with{" "}
        <code className="font-mono">economy.unlocked(id, {"{ level }"})</code>.
      </EmptyState>
    );
  }
  return (
    <div className="grid gap-4">
      <CopiedBanner file={file} />
      <UnlocksCard data={data} />
      <div className="flex h-[300px] flex-col">
        <Grid
          rows={rows}
          columns={columnsOf(rows)}
          note={(r) => unlockSentence(data.sim, String(r.id ?? ""))}
          refOf={(r) => (typeof r.id === "string" && r.id ? `unlock:${r.id}` : undefined)}
          labelOf={(r) =>
            typeof r.name === "string" ? r.name : typeof r.id === "string" ? r.id : undefined
          }
          onSet={(i, p, v) => projectId && void setField(projectId, data, "unlocks", i, p, v)}
          onRemove={
            file?.generated || !projectId
              ? undefined
              : (i) => void removeRow(projectId, "unlocks", i, String(rows[i]?.id ?? ""))
          }
        />
      </div>
    </div>
  );
}

/** Rough label size for laying out the lane (text-2xs). */
const CHAR_PX = 6.5;
const LINE_PX = 16;

/**
 * One track's lane. Unlocks at the same value share one diamond with their names listed under it;
 * groups whose labels would collide drop to a lower row. Drag a name to move that unlock.
 */
function Lane({
  rows,
  track,
  editable,
  note,
  onMove,
}: {
  rows: JsonObject[];
  track: string;
  editable: boolean;
  note: (id: string) => string;
  onMove: (index: number, at: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [drag, setDrag] = useState<{ index: number; at: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const items = rows
    .map((r, index) => ({
      index,
      at: typeof r.at === "number" ? r.at : 0,
      id: String(r.id ?? ""),
      name: typeof r.name === "string" ? r.name : String(r.id ?? ""),
      track: typeof r.track === "string" ? r.track : "level",
    }))
    .filter((i) => i.track === track)
    .sort((a, b) => a.at - b.at);
  const max = Math.max(10, ...items.map((i) => i.at)) * 1.15;
  const atFrom = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return 0;
    return Math.max(0, Math.round(((clientX - box.left) / box.width) * max));
  };
  const groups: { at: number; items: typeof items }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.at === item.at) last.items.push(item);
    else groups.push({ at: item.at, items: [item] });
  }
  // Each group takes the first row whose last label ends before this one starts.
  const rowEnds: number[] = [];
  const rowLines: number[] = [];
  const placed = groups.map((g) => {
    const x = (g.at / max) * width;
    const half = (Math.max(...g.items.map((i) => `${i.name} · ${fmt(i.at)}`.length)) * CHAR_PX) / 2;
    let row = rowEnds.findIndex((end) => end + 8 < x - half);
    if (row === -1) row = rowEnds.length;
    rowEnds[row] = x + half;
    rowLines[row] = Math.max(rowLines[row] ?? 0, g.items.length);
    return { ...g, row };
  });
  const rowTop = (row: number) =>
    28 + rowLines.slice(0, row).reduce((sum, n) => sum + n * LINE_PX + 6, 0);
  const height = rowTop(rowLines.length) + 8;
  const dragged = drag ? items.find((i) => i.index === drag.index) : undefined;
  return (
    <div ref={ref} className="relative mr-3.5 ml-[90px] border-t border-line" style={{ height }}>
      <span className="absolute top-[18px] -left-[84px] text-xs text-muted">By {track}</span>
      {placed.map((g) => {
        const left = `${(g.at / max) * 100}%`;
        const top = rowTop(g.row);
        return (
          <div key={g.at}>
            <i
              aria-hidden
              className="absolute top-3 block size-2.5 -translate-x-1/2 rotate-45 rounded-[3px] border-[1.5px] border-fg bg-surface-3"
              style={{ left }}
            />
            {g.row > 0 ? (
              <i
                aria-hidden
                className="absolute w-px -translate-x-1/2 bg-line"
                style={{ left, top: 26, height: top - 26 }}
              />
            ) : null}
            <div
              className="absolute flex -translate-x-1/2 flex-col items-center"
              style={{ left, top }}
            >
              {g.items.map((item) => (
                <button
                  key={item.index}
                  type="button"
                  aria-label={`${item.name} at ${track} ${item.at}${editable ? " (drag to move)" : ""}`}
                  title={note(item.id)}
                  className={cn(
                    "touch-none text-2xs leading-4 whitespace-nowrap tabular-nums select-none hover:text-fg",
                    drag?.index === item.index ? "text-faint" : "text-muted",
                  )}
                  style={{ cursor: editable ? "ew-resize" : "default" }}
                  onPointerDown={(e) => {
                    if (!editable) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDrag({ index: item.index, at: item.at });
                  }}
                  onPointerMove={(e) =>
                    drag?.index === item.index &&
                    setDrag({ index: item.index, at: atFrom(e.clientX) })
                  }
                  onPointerUp={() => {
                    if (drag?.index === item.index && drag.at !== item.at)
                      onMove(item.index, drag.at);
                    setDrag(null);
                  }}
                >
                  {item.name} · {fmt(item.at)}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {drag && dragged ? (
        <div
          aria-hidden
          className="pointer-events-none absolute top-3 flex -translate-x-1/2 flex-col items-center gap-1"
          style={{ left: `${(drag.at / max) * 100}%` }}
        >
          <i className="block size-2.5 rotate-45 rounded-[3px] border-[1.5px] border-accent bg-accent" />
          <span className="rounded bg-surface-3 px-1 text-2xs whitespace-nowrap text-fg tabular-nums">
            {dragged.name} · {fmt(drag.at)}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** A tab's name with its count, like Economy's tabs. */
function counted(label: string, n: number): ReactNode {
  return (
    <>
      {label}
      <span className="font-normal tabular-nums text-faint">{n.toLocaleString("en-US")}</span>
    </>
  );
}
