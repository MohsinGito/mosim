import { Select as S, Switch as Sw } from "radix-ui";
import { type ReactNode, useRef } from "react";
import { Check, ChevronDown, type IconType } from "@/kit/icons";
import { cn } from "@/lib/utils";

export interface Option<T extends string> {
  value: T;
  label: ReactNode;
  hint?: string | undefined;
  /** Shown but can't be picked (Segmented). */
  disabled?: boolean | undefined;
}

/** A small set of mutually exclusive choices (device, state, view). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = "md",
  className,
  label,
  tone = "neutral",
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly Option<T>[];
  size?: "sm" | "md";
  className?: string;
  label?: string;
  /** `accent` fills the chosen option in the user-action colour (a primary choice, like the dock's job). */
  tone?: "neutral" | "accent";
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-[var(--radius-control)] border border-line bg-bg-2 p-0.5",
        className,
      )}
    >
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: styled radio buttons in a segmented control
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.hint}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            // `grow`: in a group wider than its options they share the room, labels centred.
            "inline-flex grow items-center justify-center gap-1.5 whitespace-nowrap rounded-[calc(var(--radius-control)-3px)] px-2 font-medium text-muted transition-colors duration-[var(--dur-fast)] hover:text-fg disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5",
            size === "sm" ? "h-5 text-xs" : "h-[calc(var(--control-h)-6px)] text-sm",
            o.value === value &&
              (tone === "accent"
                ? "bg-accent font-semibold text-accent-fg hover:text-accent-fg"
                : "bg-surface-3 text-fg shadow-raised"),
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Underlined tabs for an area header; `sm` sits in a 32px panel head. */
export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
  size = "md",
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  tabs: readonly { value: T; label: string; badge?: ReactNode; icon?: IconType }[];
  size?: "sm" | "md";
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      role="tablist"
      className={cn("flex items-end", size === "sm" ? "gap-0.5 self-stretch" : "gap-4", className)}
    >
      {tabs.map((t, i) => (
        <button
          key={t.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          aria-selected={t.value === value}
          tabIndex={t.value === value ? 0 : -1}
          onClick={() => onChange(t.value)}
          onKeyDown={(e) => {
            const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!dir) return;
            const next = (i + dir + tabs.length) % tabs.length;
            const tab = tabs[next];
            if (tab) {
              onChange(tab.value);
              refs.current[next]?.focus();
            }
          }}
          className={cn(
            "relative -mb-px flex items-center gap-1.5 border-b-2 border-transparent font-medium whitespace-nowrap text-muted transition-colors duration-[var(--dur-fast)] hover:text-fg",
            size === "sm" ? "h-8 px-2 text-xs [&_svg]:size-3.5" : "h-9 text-base",
            t.value === value && (size === "sm" ? "border-fg text-fg" : "border-accent text-fg"),
          )}
        >
          {t.icon ? <t.icon aria-hidden /> : null}
          {t.label}
          {t.badge != null ? <span className="text-faint tabular-nums">{t.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Sw.Root
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      disabled={disabled}
      className="relative h-[18px] w-[30px] shrink-0 rounded-full border border-line-2 bg-surface-3 transition-colors duration-[var(--dur-fast)] data-[state=checked]:border-transparent data-[state=checked]:bg-accent disabled:opacity-50"
    >
      <Sw.Thumb className="block size-3 translate-x-[2px] rounded-full bg-fg shadow transition-transform duration-[var(--dur-fast)] data-[state=checked]:translate-x-[14px] data-[state=checked]:bg-white" />
    </Sw.Root>
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
  size = "md",
  display,
  open,
  onOpenChange,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly Option<T>[];
  label: string;
  className?: string;
  size?: "sm" | "md";
  /** What the closed control shows instead of the picked option's label. */
  display?: ReactNode;
  /** Controls whether the list is open, when the caller needs to close it (e.g. on a drag). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <S.Root
      value={value}
      onValueChange={(v) => onChange(v as T)}
      open={open}
      onOpenChange={onOpenChange}
    >
      <S.Trigger
        aria-label={label}
        className={cn(
          "inline-flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface-2 text-fg shadow-raised hover:border-line-2 focus:outline-none data-[state=open]:border-line-2",
          size === "sm" ? "h-6 pr-2.5 pl-2 text-xs" : "h-[var(--control-h)] pr-3 pl-2.5 text-base",
          className,
        )}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          <S.Value>{display}</S.Value>
        </span>
        <S.Icon className="shrink-0">
          <ChevronDown className="size-3.5 text-faint" />
        </S.Icon>
      </S.Trigger>
      <S.Portal>
        <S.Content
          position="popper"
          sideOffset={4}
          className="z-50 max-h-[min(360px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] animate-fade-in overflow-hidden rounded-[var(--radius-card)] border border-line-2 bg-surface-2 p-1 shadow-float"
        >
          <S.Viewport>
            {options.map((o) => (
              <S.Item
                key={o.value}
                value={o.value}
                className="relative flex h-7 cursor-default items-center gap-2 rounded-[var(--radius-small)] pr-2 pl-7 text-base text-fg outline-none data-[highlighted]:bg-surface-3"
              >
                <S.ItemIndicator className="absolute left-2">
                  <Check className="size-3.5 text-accent" />
                </S.ItemIndicator>
                <S.ItemText>{o.label}</S.ItemText>
                {o.hint ? <span className="ml-auto pl-3 text-xs text-faint">{o.hint}</span> : null}
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  );
}
