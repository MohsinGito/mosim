import type { Json, JsonObject } from "@mosim/runtime";
import { useEffect, useState } from "react";
import { dragRef } from "@/data/attach";
import { confirmDelete, IconButton, Input, VirtualList } from "@/kit";
import { Trash2 } from "@/kit/icons";
import { cn } from "@/lib/utils";

export interface Column {
  /** `gives.gold` for a key inside a map. */
  key: string;
  path: string[];
  kind: "number" | "text";
}

const FIRST = ["id", "name", "kind", "track", "at", "value", "currency", "amount", "curve", "per"];

/**
 * The columns a list's rows use, known fields first, then the rest as they appear. Maps of
 * numbers (`gives`, `costs`) become one column per key.
 */
export function columnsOf(rows: JsonObject[]): Column[] {
  const seen = new Map<string, Column>();
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (k.startsWith("$")) continue;
      if (v && typeof v === "object" && !Array.isArray(v)) {
        for (const [sub, sv] of Object.entries(v)) {
          if (typeof sv === "number") {
            const key = `${k}.${sub}`;
            if (!seen.has(key)) seen.set(key, { key, path: [k, sub], kind: "number" });
          }
        }
      } else if (typeof v === "number" || typeof v === "string" || v === null) {
        const known = seen.get(k);
        const kind = typeof v === "number" ? "number" : "text";
        if (!known) seen.set(k, { key: k, path: [k], kind });
        else if (known.kind === "text" && typeof v === "number" && k !== "id")
          known.kind = "number";
      }
    }
  }
  const rank = (c: Column) => {
    const i = FIRST.indexOf(c.path[0] ?? "");
    return i < 0 ? FIRST.length : i;
  };
  return [...seen.values()].sort((a, b) => rank(a) - rank(b));
}

function get(row: JsonObject, path: string[]): Json | undefined {
  let v: Json | undefined = row;
  for (const k of path) v = v && typeof v === "object" && !Array.isArray(v) ? v[k] : undefined;
  return v;
}

/** A cell you type in; commits on Enter or blur. */
function Cell({
  value,
  kind,
  readOnly,
  label,
  drag,
  onCommit,
}: {
  value: Json | undefined;
  kind: Column["kind"];
  readOnly: boolean;
  label: string;
  /** Makes a read-only cell draggable into Ask Mosim as this row. */
  drag?: ReturnType<typeof dragRef> | undefined;
  onCommit: (v: Json) => void;
}) {
  const text = value === undefined || value === null ? "" : String(value);
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const commit = () => {
    if (draft === text) return;
    if (kind === "number") {
      const n = Number(draft);
      if (draft.trim() === "" || !Number.isFinite(n)) {
        setDraft(text);
        return;
      }
      onCommit(n);
    } else onCommit(draft);
  };
  if (readOnly) {
    return (
      <span {...drag} className="truncate px-2 tabular-nums text-muted">
        {text || "–"}
      </span>
    );
  }
  return (
    <Input
      aria-label={label}
      value={draft}
      inputMode={kind === "number" ? "decimal" : undefined}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(text);
      }}
      className={cn(
        "h-7 border-transparent bg-transparent shadow-none",
        kind === "number" && "text-right tabular-nums",
      )}
    />
  );
}

/**
 * Rows of one economy list as an editable grid. `note` adds the simulator's sentence per row;
 * the id column is read-only (ids are what the game and the index refer to).
 */
export function Grid({
  rows,
  columns,
  note,
  readOnly = false,
  refOf,
  labelOf,
  onSet,
  onRemove,
  fit = false,
}: {
  rows: JsonObject[];
  columns: Column[];
  note?: ((row: JsonObject) => string) | undefined;
  readOnly?: boolean;
  /** The ref a row drags into Ask Mosim as (by its id cell and note); none, not draggable. */
  refOf?: ((row: JsonObject) => string | undefined) | undefined;
  /** The name a dragged row shows by. */
  labelOf?: ((row: JsonObject) => string | undefined) | undefined;
  onSet: (index: number, path: string[], value: Json) => void;
  onRemove?: ((index: number) => void) | undefined;
  /** Columns at their own width (the grid scrolls sideways past its box) instead of filling it. */
  fit?: boolean;
}) {
  const template = [
    ...columns.map((c) =>
      fit
        ? c.kind === "number"
          ? "96px"
          : "140px"
        : c.key === "id" || c.key === "name"
          ? "minmax(120px,1.4fr)"
          : "minmax(80px,1fr)",
    ),
    ...(note ? ["minmax(200px,2.4fr)"] : []),
    ...(onRemove ? ["32px"] : []),
  ].join(" ");
  const items = rows.map((row, index) => ({ row, index }));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-auto rounded-[var(--radius-card)] border border-line">
      <div className={cn("flex min-h-0 flex-1 flex-col", fit ? "w-max min-w-full" : "w-full")}>
        <div
          className="grid shrink-0 items-center gap-1 border-b border-line bg-bg-2 px-1 py-1.5 text-2xs font-medium tracking-wide text-faint uppercase"
          style={{ gridTemplateColumns: template }}
        >
          {columns.map((c) => (
            <span key={c.key} className={cn("truncate px-2", c.kind === "number" && "text-right")}>
              {c.key}
            </span>
          ))}
          {note ? <span className="px-2">What it does</span> : null}
          {onRemove ? <span /> : null}
        </div>
        <VirtualList
          items={items}
          rowHeight={34}
          getKey={(it) => `${String(it.row.id ?? "")}-${it.index}`}
          className={fit ? "flex-1" : "min-h-[120px] flex-1"}
          render={({ row, index }) => {
            const ref = refOf?.(row);
            const drag = ref ? dragRef(ref, labelOf?.(row)) : undefined;
            return (
              <div
                className="grid h-[34px] items-center gap-1 border-b border-line/60 px-1 text-sm hover:bg-surface-2"
                style={{ gridTemplateColumns: template }}
              >
                {columns.map((c) => (
                  <Cell
                    key={c.key}
                    label={`${String(row.id ?? index)} ${c.key}`}
                    value={get(row, c.path)}
                    kind={c.kind}
                    readOnly={readOnly || c.key === "id"}
                    drag={c.key === "id" ? drag : undefined}
                    onCommit={(v) => onSet(index, c.path, v)}
                  />
                ))}
                {note ? (
                  <span {...drag} className="truncate px-2 text-xs text-muted">
                    {note(row)}
                  </span>
                ) : null}
                {onRemove ? (
                  <IconButton
                    icon={Trash2}
                    label={`Remove ${String(row.id ?? "")}`}
                    size="sm"
                    onClick={async () => {
                      const name = String(row.id ?? "this row");
                      if (await confirmDelete({ title: `Remove ${name}?`, action: "Remove" })) {
                        onRemove(index);
                      }
                    }}
                  />
                ) : null}
              </div>
            );
          }}
        />
      </div>
    </div>
  );
}
