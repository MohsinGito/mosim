import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProject, useProjectId } from "@/data/project";
import type { RunSection } from "@/generated/RunSection";
import type { ViewSpec } from "@/generated/ViewSpec";
import type { Widget } from "@/generated/Widget";
import {
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  IconButton,
  InspectorSection,
  Kpi,
  Markdown,
  Menu,
  PanelHead,
  PropGrid,
  PropLabel,
  SearchInput,
  Skeleton,
  VirtualList,
} from "@/kit";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  CircleAlert,
  MoreHorizontal,
  Play,
  RefreshCw,
  Table2,
  X,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { ActionDialog, type ActionRequest } from "./ActionDialog";
import { Chart, Sparkline } from "./Chart";
import { ago, useSchema, useWidgetData, type WidgetData } from "./data";
import {
  columnKey,
  columnLabel,
  formatValue,
  type Json,
  patchOps,
  requiredProblems,
  rowsOf,
  statOf,
} from "./model";
import { SchemaForm } from "./SchemaForm";

/** A table row picked on a view: its fields and the row actions, in the side panel. */
interface Picked {
  widget: Widget;
  row: Record<string, unknown>;
}

/** One view spec, rendered with Mosim's widgets (doc 09). */
export function ViewPage({ section, view }: { section: RunSection; view: ViewSpec }) {
  const [nonce, setNonce] = useState(0);
  const [action, setAction] = useState<ActionRequest | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const refresh = view.refresh ?? section.refresh;
  const rows = view.layout.filter((r) => r.length > 0);
  // Each number card gets its own colour from the chart palette, in page order.
  const stats = rows
    .flat()
    .filter((c) => view.widgets[c.slice(c.indexOf(":") + 1)]?.type === "stat");
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-bg-2">
        <div className="mx-auto grid max-w-[1260px] gap-5 px-7 pt-8 pb-16">
          <header className="flex items-start gap-3">
            <div className="grid min-w-0 gap-0.5">
              <h2 className="text-lg font-semibold tracking-[-0.01em]">{view.title}</h2>
              {view.description ? (
                <p className="max-w-[70ch] text-xs text-faint">{view.description}</p>
              ) : null}
            </div>
            <Button
              className="ml-auto"
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              onClick={() => setNonce((n) => n + 1)}
            >
              Refresh
            </Button>
          </header>
          {rows.length === 0 ? (
            <EmptyState art="signal" title="This view is empty" compact>
              Ask the dock to add widgets.
            </EmptyState>
          ) : null}
          {rows.map((row) => (
            <div
              key={row.join(",")}
              className="grid gap-3"
              style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}
            >
              {row.map((cell) => {
                const name = cell.slice(cell.indexOf(":") + 1);
                const widget = view.widgets[name];
                return widget ? (
                  <WidgetCard
                    key={cell}
                    section={section}
                    name={name}
                    widget={widget}
                    refresh={widget.refresh ?? refresh}
                    nonce={nonce}
                    onAction={setAction}
                    picked={picked?.widget === widget ? picked.row : undefined}
                    onPick={(r) => setPicked(r ? { widget, row: r } : null)}
                    tint={stats.indexOf(cell)}
                  />
                ) : (
                  <Card key={cell} className="p-3 text-sm text-bad">
                    No widget {name}
                  </Card>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      {picked ? (
        <RowPanel
          section={section}
          picked={picked}
          onAction={setAction}
          onClose={() => setPicked(null)}
        />
      ) : null}
      <ActionDialog request={action} onClose={() => setAction(null)} />
    </div>
  );
}

/** A row's name: its `name`, `title` or `id`. */
function rowName(row: Record<string, unknown>): string {
  return String(row.name ?? row.title ?? row.id ?? "Row");
}

/** The picked row: every field, then the game's actions on it (each previews and confirms). */
function RowPanel({
  section,
  picked,
  onAction,
  onClose,
}: {
  section: RunSection;
  picked: Picked;
  onAction: (request: ActionRequest) => void;
  onClose: () => void;
}) {
  const { widget, row } = picked;
  const actions = widget.rowActions ?? [];
  const state = row.state ?? row.status;
  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-line">
      <PanelHead
        title={rowName(row)}
        actions={<IconButton icon={X} size="sm" label="Close" onClick={onClose} />}
      >
        {typeof state === "string" ? <Badge tone={toneOfState(state)}>{state}</Badge> : null}
      </PanelHead>
      <div className="min-h-0 flex-1 overflow-auto">
        <InspectorSection title="Details">
          <PropGrid>
            {Object.entries(row).map(([k, v]) => (
              <Fragment key={k}>
                <PropLabel title={k}>{columnLabel(k)}</PropLabel>
                <span
                  className={cn(
                    "min-w-0 truncate text-xs text-fg",
                    typeof v === "number" && "tabular-nums",
                    k === "id" && "font-mono text-muted",
                  )}
                  title={typeof v === "object" ? JSON.stringify(v) : String(v)}
                >
                  {formatValue(v)}
                </span>
              </Fragment>
            ))}
          </PropGrid>
        </InspectorSection>
        {actions.length > 0 ? (
          <InspectorSection title="Actions">
            <div className="grid gap-1.5">
              {actions.map((fn) => (
                <Button
                  key={fn}
                  size="sm"
                  icon={Play}
                  className="justify-start"
                  onClick={() =>
                    onAction({
                      section: section.id,
                      fn,
                      title: `${actionLabel(fn)}: ${rowName(row)}`,
                      args: { row },
                      confirm: undefined,
                    })
                  }
                >
                  {actionLabel(fn)}
                </Button>
              ))}
              <p className="text-2xs text-faint">
                Each action shows a preview to confirm before it changes anything.
              </p>
            </div>
          </InspectorSection>
        ) : null}
      </div>
    </aside>
  );
}

/** `live` → ok, `scheduled` → neutral, `ended` → neutral, `failed` → bad. */
function toneOfState(state: string): "ok" | "warn" | "bad" | "neutral" {
  const s = state.toLowerCase();
  if (/live|active|running|on|open/.test(s)) return "ok";
  if (/fail|error|broken/.test(s)) return "bad";
  if (/pause|warn|draft/.test(s)) return "warn";
  return "neutral";
}

interface WidgetProps {
  section: RunSection;
  name: string;
  widget: Widget;
  refresh: number;
  nonce: number;
  onAction: (request: ActionRequest) => void;
  picked?: Record<string, unknown> | undefined;
  onPick?: (row: Record<string, unknown> | null) => void;
  /** A number card's place among the page's numbers, for its colour. */
  tint?: number;
}

export function WidgetCard(props: WidgetProps) {
  const { section, widget, refresh, nonce } = props;
  const data = useWidgetData(section.id, widget, refresh, section.adapter.hash);
  const [asTable, setAsTable] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view's Refresh button bumps the nonce
  useEffect(() => {
    if (nonce > 0) void data.refresh();
  }, [nonce]);

  if (widget.type === "stat") return <StatWidget {...props} data={data} />;
  if (widget.type === "action") return <ActionWidget {...props} />;
  const flush = widget.type === "table";
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden">
      <CardHead
        title={widget.label ?? columnLabel(props.name)}
        description={widget.description}
        actions={
          <>
            <Freshness data={data} />
            {widget.type === "chart" ? (
              <IconButton
                icon={asTable ? BarChart3 : Table2}
                label={asTable ? "Show the chart" : "Show as a table"}
                size="sm"
                onClick={() => setAsTable((t) => !t)}
              />
            ) : null}
          </>
        }
        className="min-h-[38px] py-1.5"
      />
      <div className={flush ? "min-w-0" : "min-w-0 p-3.5"}>
        <WidgetBody {...props} data={data} asTable={asTable} />
      </div>
    </Card>
  );
}

function Freshness({ data }: { data: WidgetData }) {
  if (!data.at) return null;
  return (
    <span
      className="text-2xs text-faint tabular-nums"
      title={`${data.cached ? "Cached" : "Ran"} in ${data.ms ?? 0} ms`}
    >
      {ago(data.at)}
    </span>
  );
}

function Problem({ message, fn }: { message: string; fn?: string | undefined }) {
  return (
    <div className="flex items-start gap-2 rounded-[var(--radius-card)] bg-[color-mix(in_srgb,var(--bad)_10%,transparent)] p-3 text-sm">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" />
      <div className="grid gap-1">
        <span className="selectable text-fg">{message}</span>
        {fn ? (
          <span className="text-xs text-muted">
            Run <code className="font-mono">mosim ops check</code> to see every function's result,
            or ask an agent to fix <code className="font-mono">{fn}</code>.
          </span>
        ) : null}
      </div>
    </div>
  );
}

function WidgetBody(props: WidgetProps & { data: WidgetData; asTable: boolean }) {
  const { widget, data } = props;
  if (data.loading) return <Skeleton lines={3} className="p-0" />;
  if (data.error) return <Problem message={data.error} fn={widget.fn} />;
  switch (widget.type) {
    case "chart":
      return (
        <Chart
          rows={rowsOf(data.value)}
          x={widget.x ?? "x"}
          y={widget.y ?? []}
          kind={widget.kind}
          format={widget.format}
          asTable={props.asTable}
        />
      );
    case "table":
      return <TableWidget {...props} />;
    case "list":
      return <ListWidget {...props} />;
    case "timeline":
      return <TimelineWidget {...props} />;
    case "text":
      return typeof data.value === "string" ? (
        <Markdown>{data.value}</Markdown>
      ) : (
        <Problem message="This text widget's data is not a string." fn={widget.fn} />
      );
    case "form":
      return <FormWidget {...props} />;
    default:
      return null;
  }
}

function StatWidget(props: WidgetProps & { data: WidgetData }) {
  const { widget, data, tint = -1 } = props;
  const stat = statOf(data.value);
  const measured = stat.value !== undefined && stat.value !== null;
  const color = tint >= 0 ? `var(--chart-${(tint % 6) + 1})` : undefined;
  return (
    <Card className="relative min-w-0 overflow-hidden">
      {color ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: `radial-gradient(120% 140% at 100% 0%, color-mix(in srgb, ${color} 18%, transparent), transparent 60%)`,
          }}
        />
      ) : null}
      {data.loading ? (
        <Skeleton lines={2} className="p-3.5" />
      ) : data.error ? (
        <div className="p-3">
          <Problem message={data.error} fn={widget.fn} />
        </div>
      ) : (
        <Kpi
          className="relative"
          label={widget.label ?? columnLabel(props.name)}
          value={measured ? formatValue(stat.value, widget.format) : undefined}
          badge={
            <>
              {stat.delta !== undefined && stat.delta !== 0 ? (
                <span className="flex items-center text-xs text-muted tabular-nums">
                  {stat.delta > 0 ? (
                    <ArrowUp className="size-3 text-ok" />
                  ) : (
                    <ArrowDown className="size-3 text-bad" />
                  )}
                  {formatValue(Math.abs(stat.delta), widget.format)}
                </span>
              ) : null}
              {stat.spark ? (
                <span className="ml-auto">
                  <Sparkline values={stat.spark} />
                </span>
              ) : null}
            </>
          }
          hint={widget.description}
          source={
            widget.fn
              ? `adapter · ${widget.fn}`
              : widget.file
                ? `${widget.file}${widget.pointer ?? ""}`
                : undefined
          }
        />
      )}
    </Card>
  );
}

function TableWidget(props: WidgetProps & { data: WidgetData }) {
  const { widget, data, section } = props;
  const rows = rowsOf(data.value);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(null);
  const columns = widget.columns?.length ? widget.columns : Object.keys(rows[0] ?? {}).slice(0, 8);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = q
      ? rows.filter((r) => JSON.stringify(Object.values(r)).toLowerCase().includes(q))
      : rows;
    if (!sort) return out;
    const sorted = [...out].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (typeof x === "number" && typeof y === "number") return x - y;
      return String(x ?? "").localeCompare(String(y ?? ""));
    });
    return sort.desc ? sorted.reverse() : sorted;
  }, [rows, query, sort]);
  const actions = widget.rowActions ?? [];
  const template = `${columns.map(() => "minmax(0,1fr)").join(" ")}${actions.length ? " 32px" : ""}`;

  if (rows.length === 0) {
    return (
      <p className="p-3.5 text-sm text-faint">No rows yet. The function returned an empty list.</p>
    );
  }
  return (
    <div className="grid">
      {rows.length > 8 ? (
        <div className="border-b border-line p-2">
          <SearchInput value={query} onChange={setQuery} placeholder="Search rows" />
        </div>
      ) : null}
      <div className="grid" style={{ gridTemplateColumns: template }}>
        {columns.map((c) => {
          const key = columnKey(c);
          return (
            <button
              key={key}
              type="button"
              className="flex h-7 items-center gap-1 border-b border-line px-3 text-left text-2xs font-medium text-faint hover:text-fg"
              onClick={() =>
                setSort((s) => (s?.key === key ? { key, desc: !s.desc } : { key, desc: false }))
              }
            >
              {columnLabel(c)}
              {sort?.key === key ? (
                sort.desc ? (
                  <ArrowDown className="size-3" />
                ) : (
                  <ArrowUp className="size-3" />
                )
              ) : null}
            </button>
          );
        })}
        {actions.length ? <span className="border-b border-line" /> : null}
      </div>
      <VirtualList
        items={shown}
        rowHeight={32}
        className="max-h-[360px]"
        getKey={(_r, i) => String(i)}
        render={(row) => (
          // biome-ignore lint/a11y/useSemanticElements: a virtualized grid row
          <div
            role="row"
            tabIndex={-1}
            aria-selected={props.picked === row}
            onClick={() => props.onPick?.(props.picked === row ? null : row)}
            onKeyDown={(e) => e.key === "Enter" && props.onPick?.(row)}
            className={cn(
              "grid h-8 cursor-default items-center border-b border-line text-sm text-muted hover:bg-surface-2",
              props.picked === row && "bg-selected text-fg hover:bg-selected-2",
            )}
            style={{ gridTemplateColumns: template }}
          >
            {columns.map((c, i) => {
              const v = row[columnKey(c)];
              return (
                <span
                  key={columnKey(c)}
                  className={cn(
                    "truncate px-3",
                    i === 0 && "font-medium text-fg",
                    typeof v === "number" && "tabular-nums",
                  )}
                >
                  {/^(state|status)$/i.test(columnKey(c)) && typeof v === "string" ? (
                    <Badge tone={toneOfState(v)}>{v}</Badge>
                  ) : (
                    formatValue(v, typeof c === "string" ? undefined : c.format)
                  )}
                </span>
              );
            })}
            {actions.length ? (
              // biome-ignore lint/a11y/noStaticElementInteractions: keeps the row from picking itself
              // biome-ignore lint/a11y/useKeyWithClickEvents: the menu has its own keys
              <span onClick={(e) => e.stopPropagation()}>
                <Menu
                  trigger={<IconButton icon={MoreHorizontal} label="Row actions" size="sm" />}
                  items={actions.map((fn) => ({
                    label: actionLabel(fn),
                    icon: Play,
                    onSelect: () =>
                      props.onAction({
                        section: section.id,
                        fn,
                        title: `${actionLabel(fn)}: ${rowName(row)}`,
                        args: { row },
                        confirm: undefined,
                      }),
                  }))}
                />
              </span>
            ) : null}
          </div>
        )}
      />
      <span className="px-3 py-1.5 text-2xs text-faint">
        {shown.length === rows.length
          ? `${rows.length} rows`
          : `${shown.length} of ${rows.length} rows`}
      </span>
    </div>
  );
}

/** `events.endNow` → "End now". */
export function actionLabel(fn: string): string {
  const name = fn.split(".").pop() ?? fn;
  return columnLabel(name);
}

function field(widget: Widget, name: string): string {
  return widget.fields?.[name] ?? name;
}

function ListWidget({ widget, data }: WidgetProps & { data: WidgetData }) {
  const projectId = useProjectId();
  const rows = rowsOf(data.value);
  if (rows.length === 0) return <p className="text-sm text-faint">Nothing to list yet.</p>;
  const image = (v: unknown) =>
    typeof v !== "string"
      ? undefined
      : /^(https?:|data:)/.test(v)
        ? v
        : projectId
          ? fileUrl(projectId, v)
          : undefined;
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
      {rows.slice(0, 200).map((r, i) => {
        const src = image(r[field(widget, "image")]);
        const badge = r[field(widget, "badge")];
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
            key={i}
            className="flex items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface-2 p-2.5"
          >
            {src ? (
              <img
                src={src}
                alt=""
                className="size-10 shrink-0 rounded-[var(--radius-small)] object-cover"
              />
            ) : null}
            <div className="grid min-w-0 gap-0.5">
              <span className="truncate text-sm text-fg">
                {formatValue(r[field(widget, "title")])}
              </span>
              {r[field(widget, "sub")] !== undefined ? (
                <span className="truncate text-xs text-muted">
                  {formatValue(r[field(widget, "sub")])}
                </span>
              ) : null}
            </div>
            {badge !== undefined && badge !== null ? (
              <Badge className="ml-auto shrink-0">{formatValue(badge)}</Badge>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

const DAY = 86_400_000;
const dayOf = (v: unknown) => {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const t = new Date(typeof v === "string" && v.length === 10 ? `${v}T00:00:00Z` : v).getTime();
  return Number.isNaN(t) ? undefined : t;
};

/** Items on as few tracks as fit: each goes on the first track it doesn't overlap. */
function pack<T extends { start: number; end: number }>(items: T[]): T[][] {
  const tracks: T[][] = [];
  for (const it of items) {
    const free = tracks.find((t) => t.every((o) => o.end < it.start || o.start > it.end));
    if (free) free.push(it);
    else tracks.push([it]);
  }
  return tracks;
}

/** Dated items on a calendar: one lane per `lane` field (or one lane), today marked. */
function TimelineWidget({ widget, data }: WidgetProps & { data: WidgetData }) {
  const items = rowsOf(data.value)
    .map((r) => {
      const start = dayOf(r[field(widget, "start")] ?? r.date);
      const end = dayOf(r[field(widget, "end")]) ?? start;
      return { r, start, end };
    })
    .filter(
      (x): x is { r: Record<string, unknown>; start: number; end: number } =>
        x.start !== undefined && x.end !== undefined,
    )
    .sort((a, b) => a.start - b.start);
  if (items.length === 0) return <p className="text-sm text-faint">Nothing scheduled.</p>;
  const today = Math.floor(Date.now() / DAY) * DAY;
  const lo = Math.min(today, ...items.map((i) => i.start)) - 2 * DAY;
  const hi = Math.max(today, ...items.map((i) => i.end)) + 3 * DAY;
  const pct = (t: number) => ((t - lo) / (hi - lo)) * 100;
  const fmt = (t: number) =>
    new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  // Day ticks: about eight across.
  const step = Math.max(1, Math.round((hi - lo) / DAY / 8)) * DAY;
  const ticks: number[] = [];
  for (let t = lo + 2 * DAY; t < hi; t += step) ticks.push(t);
  const laneKey = field(widget, "lane");
  const lanes = new Map<string, typeof items>();
  for (const it of items) {
    const name = it.r[laneKey] !== undefined ? formatValue(it.r[laneKey]) : "";
    lanes.set(name, [...(lanes.get(name) ?? []), it]);
  }
  const named = !(lanes.size === 1 && lanes.has(""));
  return (
    <div className={cn("grid gap-1", named && "grid-cols-[110px_minmax(0,1fr)]")}>
      {named ? <span /> : null}
      <div className="relative h-4 font-mono text-2xs text-faint">
        {ticks.map((t) => (
          <span key={t} className="absolute -translate-x-1/2" style={{ left: `${pct(t)}%` }}>
            {fmt(t)}
          </span>
        ))}
      </div>
      {[...lanes].map(([lane, its]) => (
        <Fragment key={lane}>
          {named ? <span className="truncate self-center text-xs text-muted">{lane}</span> : null}
          <div className="relative grid gap-1">
            <div
              className="pointer-events-none absolute -top-1 -bottom-1 w-px bg-accent"
              style={{ left: `${pct(today)}%` }}
            />
            {pack(its).map((track, t) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: tracks are positional
              <div key={t} className="relative h-6">
                {track.map(({ r, start, end }, i) => {
                  const left = pct(start);
                  const width = Math.max(pct(end + DAY) - left, 1.5);
                  const live = start <= today && end >= today;
                  const past = end < today;
                  return (
                    <div
                      // biome-ignore lint/suspicious/noArrayIndexKey: items are positional
                      key={i}
                      className={cn(
                        "absolute flex h-6 items-center gap-2 overflow-hidden rounded-[var(--radius-small)] px-2 text-xs font-medium whitespace-nowrap",
                        live
                          ? "bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] text-accent-2"
                          : past
                            ? "bg-surface-2 text-faint"
                            : "bg-surface-3 text-muted",
                      )}
                      style={{ left: `${left}%`, minWidth: `${width}%` }}
                      title={`${fmt(start)} → ${fmt(end)}`}
                    >
                      <span>{formatValue(r[field(widget, "title")])}</span>
                      {r[field(widget, "badge")] !== undefined ? (
                        <span className="font-normal opacity-80">
                          · {formatValue(r[field(widget, "badge")])}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </Fragment>
      ))}
      {named ? <span /> : null}
      <div className="relative h-3">
        <span
          className="absolute -translate-x-1/2 text-2xs font-semibold text-accent"
          style={{ left: `${pct(today)}%` }}
        >
          Today
        </span>
      </div>
    </div>
  );
}

function ActionWidget({ section, widget, name, onAction }: WidgetProps) {
  const schema = useSchema(widget.schema, undefined);
  const needsSchema = widget.schema !== undefined;
  return (
    <Card className="flex min-w-0 flex-col items-start gap-2 p-3.5">
      <h3 className="text-sm font-medium text-fg">
        {widget.label ?? actionLabel(widget.fn ?? name)}
      </h3>
      {widget.description ? <p className="text-xs text-muted">{widget.description}</p> : null}
      <Button
        className="mt-auto"
        disabled={!widget.fn || (needsSchema && !schema.schema)}
        onClick={() =>
          widget.fn &&
          onAction({
            section: section.id,
            fn: widget.fn,
            title: widget.label ?? actionLabel(widget.fn),
            description: widget.description,
            args: widget.args ?? {},
            schema: schema.schema ? { schema: schema.schema, root: schema.root } : undefined,
            confirm: widget.confirm,
          })
        }
      >
        <Play /> Preview…
      </Button>
      {needsSchema && !schema.loading && !schema.schema ? (
        <span className="text-xs text-bad">
          Its schema ({String(widget.schema)}) was not found.
        </span>
      ) : null}
    </Card>
  );
}

/** A config file edited as a form; saving goes through the edit loop (undo works). */
function FormWidget(props: WidgetProps & { data: WidgetData }) {
  const { widget, data, section } = props;
  const project = useProject();
  const projectId = useProjectId();
  const schema = useSchema(widget.schema, widget.file);
  const [draft, setDraft] = useState<Json | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new file value resets the draft
  useEffect(() => setDraft(undefined), [JSON.stringify(data.value)]);
  const content = project?.config.content ?? "mosim";
  const inContent = widget.file?.startsWith(`${content}/`) ?? false;
  const value = (draft ?? data.value ?? {}) as Json;
  const dirty = draft !== undefined && JSON.stringify(draft) !== JSON.stringify(data.value);

  if (schema.loading) return <Skeleton lines={3} className="p-0" />;
  if (!schema.schema) {
    return (
      <p className="text-sm text-muted">
        Add a schema ({schema.path ? <code className="font-mono">{schema.path}</code> : "`schema`"})
        so Mosim can edit this as a form.
      </p>
    );
  }
  const problems = requiredProblems(schema.schema, value, schema.root);
  const save = async () => {
    if (!projectId || !widget.file) return;
    if (widget.fn) {
      props.onAction({
        section: section.id,
        fn: widget.fn,
        title: widget.label ?? "Submit",
        args: widget.args ?? {},
        values: value,
        confirm: widget.confirm,
      });
      return;
    }
    setSaving(true);
    try {
      await rpc("content.patch", {
        project: projectId,
        file: widget.file.slice(content.length + 1),
        ops: patchOps(data.value, value, widget.pointer ?? ""),
        label: `Edit ${widget.label ?? widget.file}`,
      });
      toast.success("Saved");
      setDraft(undefined);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const editable = widget.fn !== undefined || inContent;
  return (
    <div className="grid gap-3">
      <SchemaForm
        schema={schema.schema}
        root={schema.root}
        value={value}
        onChange={setDraft}
        disabled={!editable}
      />
      <div className="flex items-center gap-2">
        {problems.length ? (
          <span className="text-xs text-warn">
            Fill in: {problems.map((p) => p.split(":")[0]?.slice(1)).join(", ")}
          </span>
        ) : !editable ? (
          <span className="text-xs text-faint">
            Only files under {content}/ are edited here; use an action for others.
          </span>
        ) : null}
        <Button
          className="ml-auto"
          variant="ghost"
          size="sm"
          disabled={!dirty}
          onClick={() => setDraft(undefined)}
        >
          Reset
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!editable || !dirty || problems.length > 0 || saving}
          onClick={() => void save()}
        >
          {widget.fn ? "Preview…" : saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}
