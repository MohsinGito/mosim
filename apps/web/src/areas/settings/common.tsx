import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useRpc } from "@/data/queries";
import type { Settings } from "@/generated/Settings";
import { Input } from "@/kit";

/** The user's settings and a saver that sends the whole object back (`settings.set`). */
export function useSettings(): [Settings | undefined, (patch: Partial<Settings>) => Promise<void>] {
  const settings = useRpc("settings.get", {});
  const save = async (patch: Partial<Settings>) => {
    if (!settings.data) return;
    try {
      await rpc("settings.set", { settings: { ...settings.data, ...patch } });
      await settings.refetch();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return [settings.data, save];
}

/**
 * A group on a Settings page (doc 28): a plain heading, a line saying what it's for, then its card
 * of rows.
 */
export function Group({
  title,
  description,
  actions,
  children,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div className="grid gap-1">
        <div className="flex min-h-6 items-center gap-2">
          <h2 className="text-md font-semibold text-fg">{title}</h2>
          {actions ? <div className="ml-auto flex items-center gap-1">{actions}</div> : null}
        </div>
        {description ? <p className="text-sm text-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** One setting: a plain sentence on the left, its control on the right. */
export function SettingRow({
  icon,
  title,
  hint,
  children,
}: {
  /** A leading tile (an agent app's logo). */
  icon?: React.ReactNode;
  title: React.ReactNode;
  hint?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-6 px-4 py-3.5">
      {icon ? (
        <span className="-mr-3 grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)] bg-surface-3">
          {icon}
        </span>
      ) : null}
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="font-medium text-fg">{title}</span>
        {hint ? <span className="text-xs text-faint">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** A dollar amount; empty means no limit. */
export function BudgetInput({
  value,
  onCommit,
}: {
  value: number | null;
  onCommit: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  useEffect(() => setDraft(value === null ? "" : String(value)), [value]);
  return (
    <div className="flex w-32 items-center gap-1">
      <span className="text-faint">$</span>
      <Input
        mono
        value={draft}
        placeholder="no limit"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const n = Number(draft);
          onCommit(draft.trim() === "" || !Number.isFinite(n) ? null : n);
        }}
      />
    </div>
  );
}

/** A USD rate (`$ per credit`); empty means the default shown as the placeholder. */
export function RateInput({
  value,
  placeholder,
  unit,
  onCommit,
}: {
  value: number | undefined;
  placeholder: string;
  unit: string;
  onCommit: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  useEffect(() => setDraft(value === undefined ? "" : String(value)), [value]);
  return (
    <div className="flex w-56 items-center gap-1">
      <span className="text-faint">$</span>
      <Input
        mono
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const n = Number(draft);
          onCommit(draft.trim() === "" || !Number.isFinite(n) || n < 0 ? null : n);
        }}
      />
      <span className="shrink-0 text-sm text-faint">{unit}</span>
    </div>
  );
}

/** A text field that commits on blur or Enter. */
export function TextCommit({
  value,
  placeholder,
  onCommit,
  mono,
  className,
}: {
  value: string;
  placeholder?: string;
  onCommit: (v: string) => void;
  mono?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Input
      mono={mono ?? false}
      value={draft}
      placeholder={placeholder}
      className={className}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
