import { useState } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { GameDetail } from "@/generated/GameDetail";
import type { IntakeTableInfo } from "@/generated/IntakeTableInfo";
import type { Source } from "@/generated/Source";
import { EmptyState, SearchInput, Segmented, Skeleton } from "@/kit";
import { cn } from "@/lib/utils";
import { foundTable } from "./model";
import { NotMeasured, SectionTitle } from "./parts";

const KINDS: Record<string, string> = {
  content: "Things",
  config: "Settings",
  level: "Levels",
  narrative: "Words",
};

/** Numbers: the game's decoded tables, a search over every word and number, and curves. */
export function Numbers({
  game,
  detail,
  picked,
  onPick,
}: {
  game: Source;
  detail: GameDetail;
  picked: string | undefined;
  onPick: (table: string) => void;
}) {
  const project = useProjectId();
  const [query, setQuery] = useState("");
  const [word, setWord] = useState("");
  const list = useRpc(
    "intake.table",
    project && detail.tables ? { project, source: game.id, ...(word ? { find: word } : {}) } : null,
  );
  if (!detail.tables) {
    return (
      <div className="mx-auto grid w-full max-w-[1120px] gap-3 px-7 py-6">
        <SectionTitle title="Numbers" />
        <p className="text-sm text-muted">
          No tables yet: <NotMeasured />. They come straight from the game's files once its app or
          web game is taken apart.
        </p>
      </div>
    );
  }
  if (!list.data) return <Skeleton lines={8} className="mx-auto max-w-[1120px] p-7" />;
  const q = query.trim().toLowerCase();
  // While a find is shown, every table stays listed; else the box filters table names.
  const tables = list.data.tables.filter((t) => word || !q || t.name.toLowerCase().includes(q));
  const groups = new Map<string, IntakeTableInfo[]>();
  for (const t of tables) {
    const g = KINDS[t.kind] ?? "Other";
    groups.set(g, [...(groups.get(g) ?? []), t]);
  }
  const table = picked ?? tables[0]?.name;

  return (
    <div className="mx-auto grid w-full max-w-[1120px] gap-4 px-7 py-6 lg:grid-cols-[260px_minmax(0,1fr)]">
      <div className="grid content-start gap-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setWord(query.trim());
          }}
        >
          <SearchInput
            value={query}
            onChange={(v) => {
              setQuery(v);
              setWord("");
            }}
            placeholder="Find any word or number…"
          />
        </form>
        {word ? (
          <div className="grid gap-1 rounded-[var(--radius-control)] border border-line p-2 text-2xs text-muted">
            <span className="font-semibold text-faint">Found “{word}”</span>
            {list.data.found.length === 0 ? <NotMeasured>nowhere</NotMeasured> : null}
            {list.data.found.map((f) => (
              <button
                key={f}
                type="button"
                className="truncate text-left hover:text-fg"
                title={f}
                onClick={() => {
                  const name = foundTable(f);
                  if (name) onPick(name);
                }}
              >
                {f}
              </button>
            ))}
          </div>
        ) : null}
        {[...groups].map(([g, items]) => (
          <div key={g} className="grid gap-0.5">
            <span className="px-2 pt-2 text-2xs font-semibold tracking-wide text-faint uppercase">
              {g} · {items.length}
            </span>
            {items.map((t) => (
              <button
                key={t.name}
                type="button"
                {...dragRef(`study:${game.id}/table/${t.name}`, t.name)}
                onClick={() => onPick(t.name)}
                className={cn(
                  "flex items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 text-left text-xs",
                  t.name === table
                    ? "bg-selected text-fg"
                    : "text-muted hover:bg-surface-2 hover:text-fg",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                <span className="text-faint tabular-nums">{t.rows}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      {table && project ? <TableView project={project} source={game.id} table={table} /> : null}
    </div>
  );
}

function TableView({ project, source, table }: { project: string; source: string; table: string }) {
  const rows = useRpc("intake.table", { project, source, table, limit: 200 });
  const [view, setView] = useState<"table" | "curve">("table");
  const [column, setColumn] = useState<string | null>(null);
  if (rows.error) return <p className="text-sm text-bad">{rows.error.message}</p>;
  if (!rows.data) return <Skeleton lines={8} />;
  const { columns } = rows.data;
  const data = rows.data.rows;
  const numeric = columns.filter(
    (_, i) => data.length > 1 && data.every((r) => typeof r[i] === "number"),
  );
  const info = rows.data.tables.find((t) => t.name === rows.data?.table);
  const col = column && numeric.includes(column) ? column : numeric[numeric.length - 1];

  return (
    <section className="grid min-w-0 content-start gap-3 rounded-[var(--radius-card)] border border-line bg-surface">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
        <b className="text-sm">{rows.data.table}</b>
        <span className="text-xs text-faint">
          {info ? `${info.rows} rows · ` : ""}straight from the game
        </span>
        <span className="flex-1" />
        {numeric.length > 0 && data.length >= 3 ? (
          <Segmented
            size="sm"
            label="Show as"
            value={view}
            onChange={setView}
            options={[
              { value: "table", label: "Table" },
              { value: "curve", label: "Curve" },
            ]}
          />
        ) : null}
      </header>
      {view === "curve" && col ? (
        <div className="grid gap-2 px-4 pb-4">
          {numeric.length > 1 ? (
            <div className="flex flex-wrap gap-1">
              {numeric.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColumn(c)}
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-2xs",
                    c === col ? "bg-surface-3 text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
          ) : null}
          <Curve values={data.map((r) => r[columns.indexOf(col)] as number)} name={col} />
        </div>
      ) : data.length === 0 ? (
        <EmptyState art="compass" title="No rows" compact>
          This table is empty.
        </EmptyState>
      ) : (
        <div className="max-h-[60vh] overflow-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 bg-surface">
              <tr>
                {columns.map((c) => (
                  <th
                    key={c}
                    className="border-b border-line px-3 py-1.5 text-left font-medium text-muted"
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((r, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: table rows have no ids, only their place
                <tr key={i} className="hover:bg-surface-2">
                  {r.map((v, j) => (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: cells are columns by position
                      key={j}
                      className={cn(
                        "max-w-[240px] truncate border-b border-line px-3 py-1",
                        typeof v === "number" && "text-right tabular-nums",
                      )}
                    >
                      {v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const W = 800;
const H = 200;
const PAD = 8;

/** One column as a line, row by row, with a crosshair readout. */
function Curve({ values, name }: { values: number[]; name: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const min = Math.min(0, ...values);
  const max = Math.max(...values, min + 1);
  const x = (i: number) => PAD + (i / Math.max(1, values.length - 1)) * (W - PAD * 2);
  const y = (v: number) => H - PAD - ((v - min) / (max - min)) * (H - PAD * 2);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const h = hover != null ? values[hover] : undefined;
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-[200px] w-full text-accent"
        role="img"
        aria-label={`${name}, row by row`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const i = Math.round(((e.clientX - r.left) / r.width) * (values.length - 1));
          setHover(Math.max(0, Math.min(values.length - 1, i)));
        }}
      >
        <line
          x1={0}
          x2={W}
          y1={y(min)}
          y2={y(min)}
          className="stroke-line"
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
        {hover != null && h != null ? (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={0}
            y2={H}
            className="stroke-line-2"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
      <div className="flex justify-between text-2xs text-faint tabular-nums">
        <span>row 1</span>
        <span>
          {hover != null && h != null ? (
            <span className="text-fg">
              row {hover + 1}: {h.toLocaleString()}
            </span>
          ) : (
            `${name} · ${min.toLocaleString()}–${max.toLocaleString()}`
          )}
        </span>
        <span>row {values.length}</span>
      </div>
    </div>
  );
}
