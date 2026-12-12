import { type ReactNode, useMemo, useState } from "react";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { topics, useProjectId } from "@/data/project";
import { useTopic } from "@/data/topics";
import type { Action } from "@/generated/Action";
import type { ActionsState } from "@/generated/ActionsState";
import {
  Button,
  EmptyState,
  Input,
  PanelHead,
  SearchInput,
  Select,
  Spinner,
  Switch,
  Tooltip,
} from "@/kit";
import { Check, Play, Plus, X, Zap } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { NewDot, useNewIds } from "@/news";
import type { Session } from "../link";
import { askAgent } from "../scenarios/store";

type Values = Record<string, unknown>;
export type Field = NonNullable<Action["inputs"]>[string];
type Result = { ok: boolean; message: string };

/**
 * Play › Actions: the buttons agents add for this game (`.mosim/actions/<group>/<id>.action.ts`),
 * like "Give 1000 coins" or "Clear save". They always show; the ones that need the running game
 * can't be clicked until it runs, the others run any time.
 */
export function ActionsPanel({
  tabs,
  session,
}: {
  /** Play's left side tabs, in this panel's head. */
  tabs: ReactNode;
  session: Session | undefined;
}) {
  const projectId = useProjectId();
  const state = useTopic<ActionsState>(projectId ? topics.part(projectId, "actions") : null);
  const live = Boolean(session?.connected);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});

  const newIds = useNewIds("action");
  // What's new this visit sits in its own group on top.
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const fresh: Action[] = [];
    const out = new Map<string, Action[]>();
    for (const a of state?.actions ?? []) {
      if (q && !`${a.name} ${a.group} ${a.description ?? ""}`.toLowerCase().includes(q)) continue;
      if (newIds.has(a.id)) fresh.push(a);
      else out.set(a.group, [...(out.get(a.group) ?? []), a]);
    }
    return fresh.length > 0 ? [["New and updated", fresh] as const, ...out] : [...out];
  }, [state, query, newIds]);

  const run = (a: Action, inputs: Values) => {
    if (!projectId) return;
    setBusy(a.id);
    // One way for every action (the agents' `mosim action run` too): Mosim runs it in the game
    // or without it, and answers with what it said.
    const done = (r: Result) => {
      setResults((s) => ({ ...s, [a.id]: r }));
      setBusy(null);
    };
    rpc("action.run", { project: projectId, id: a.id, inputs })
      .then((r) => done({ ok: true, message: r.message }))
      .catch((e: Error) => done({ ok: false, message: e.message }));
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHead className="pl-1.5">{tabs}</PanelHead>
      <div className="min-h-0 flex-1 overflow-auto">
        {state?.actions.length ? (
          <div className="p-2">
            <SearchInput value={query} onChange={setQuery} placeholder="Find an action" />
          </div>
        ) : (
          <EmptyState compact title="No actions yet">
            Actions are buttons that change your game, like “give 1000 coins” or “clear save”. Ask
            the agent for the ones you need.
          </EmptyState>
        )}
        <div className="grid gap-3 px-2 pb-2">
          {groups.map(([group, items], i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a folder can share the top group's name
            <section key={`${i}:${group}`} className="grid gap-1.5">
              {group ? (
                <h3 className="px-0.5 text-[10.5px] font-semibold tracking-wider text-faint uppercase">
                  {group}
                </h3>
              ) : null}
              {items.map((a) => (
                <ActionCard
                  key={a.path}
                  action={a}
                  busy={busy === a.id}
                  blocked={a.needsGame && !live}
                  result={results[a.id]}
                  onRun={(inputs) => run(a, inputs)}
                />
              ))}
            </section>
          ))}
          <button
            type="button"
            onClick={() => askAgent("Make a new action: ")}
            className="flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-card)] border border-dashed border-line-2 text-sm text-muted hover:border-faint hover:text-fg"
          >
            <Plus aria-hidden className="size-3.5" />
            New action
          </button>
        </div>
      </div>
    </div>
  );
}

function ActionCard({
  action,
  busy,
  blocked,
  result,
  onRun,
}: {
  action: Action;
  busy: boolean;
  /** Needs the running game, and it isn't running. */
  blocked: boolean;
  result: Result | undefined;
  onRun: (inputs: Values) => void;
}) {
  const projectId = useProjectId();
  const fields = Object.entries(action.inputs ?? {});
  const [values, setValues] = useState<Values>(() =>
    Object.fromEntries(fields.map(([k, f]) => [k, f.default ?? empty(f)])),
  );
  const set = (key: string, v: unknown) => setValues((s) => ({ ...s, [key]: v }));
  const can = !busy && !blocked;
  const go = () => {
    if (can) onRun(values);
  };
  const url = projectId && action.icon ? fileUrl(projectId, action.icon) : undefined;
  const picture = url && `${url}${url.includes("?") ? "&" : "?"}t=${action.iconAt ?? 0}`;
  return (
    <div
      className={cn(
        "group grid gap-2.5 rounded-[var(--radius-card)] border border-line bg-surface p-2 transition-colors duration-[var(--dur-fast)]",
        can && "hover:border-line-2 hover:bg-surface-2",
      )}
    >
      {/* Dragged into the agent chat, the action tells the agent its file, inputs and kind. */}
      <div
        {...dragRef(`action:${action.id}`, action.name)}
        className="flex cursor-grab items-center gap-3 active:cursor-grabbing"
      >
        <Tooltip content={blocked ? "Play the game to use this" : `Run “${action.name}”`}>
          <button
            type="button"
            onClick={go}
            aria-label={`Run ${action.name}`}
            aria-disabled={!can}
            className={cn(
              "dot-grid relative grid size-14 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-control)] border border-line bg-bg",
              can ? "cursor-pointer" : "cursor-default",
              blocked && "opacity-50 grayscale",
            )}
          >
            {picture ? (
              <img src={picture} alt="" draggable={false} className="size-10 object-contain" />
            ) : (
              <Zap aria-hidden className="size-5 text-accent" />
            )}
            {busy ? (
              <span className="absolute inset-0 grid place-items-center bg-bg/60">
                <Spinner className="size-4 text-accent" />
              </span>
            ) : can ? (
              <span className="absolute inset-0 grid place-items-center bg-bg/60 opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100">
                <Play aria-hidden className="size-4 text-fg" />
              </span>
            ) : null}
          </button>
        </Tooltip>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium text-fg">{action.name}</span>
            <NewDot kind="action" id={action.id} />
          </span>
          {action.description ? (
            <span className="line-clamp-2 text-xs text-faint">{action.description}</span>
          ) : null}
        </div>
        <Tooltip content={blocked ? "Play the game to use this" : `Run “${action.name}”`}>
          <span>
            <Button
              size="sm"
              variant={can ? "primary" : "default"}
              icon={Play}
              disabled={!can}
              onClick={go}
            >
              Run
            </Button>
          </span>
        </Tooltip>
      </div>
      {fields.length > 0 ? (
        <div className="grid gap-1.5 rounded-[var(--radius-control)] bg-bg/50 p-2">
          {fields.map(([key, f]) => (
            <div key={key} className="flex items-center gap-2 text-xs text-muted">
              <span className="w-24 shrink-0 truncate">{f.label ?? key}</span>
              <span className="min-w-0 flex-1">
                <InputControl
                  input={f}
                  label={f.label ?? key}
                  value={values[key]}
                  onChange={(v) => set(key, v)}
                />
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {result ? (
        <p
          className={cn(
            "flex items-start gap-1.5 px-0.5 text-xs",
            result.ok ? "text-muted" : "text-bad",
          )}
        >
          {result.ok ? (
            <Check aria-hidden className="mt-px size-3 shrink-0 text-ok" />
          ) : (
            <X aria-hidden className="mt-px size-3 shrink-0" />
          )}
          {result.message || (result.ok ? "Done" : "It didn't work")}
        </p>
      ) : null}
    </div>
  );
}

export function empty(f: Field): unknown {
  if (f.type === "number") return 0;
  if (f.type === "toggle") return false;
  if (f.type === "choice") return f.options?.[0] ?? "";
  return "";
}

export function InputControl({
  input,
  label,
  value,
  onChange,
}: {
  input: Field;
  label: string;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  if (input.type === "number")
    return (
      <Input
        type="number"
        mono
        aria-label={label}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}
      />
    );
  if (input.type === "toggle")
    return <Switch label={label} checked={Boolean(value)} onChange={onChange} />;
  if (input.type === "choice")
    return (
      <Select
        size="sm"
        label={label}
        value={String(value)}
        onChange={onChange}
        options={(input.options ?? []).map((o) => ({ value: o, label: o }))}
        className="w-full"
      />
    );
  return (
    <Input
      aria-label={label}
      value={String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
