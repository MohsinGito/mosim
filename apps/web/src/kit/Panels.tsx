import { forwardRef, type ReactNode, useState } from "react";
import { ChevronDown, ChevronRight, type IconType } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { NumberField } from "./NumberField";
import { Slider } from "./Slider";

/*
 * The docked-panel pieces every editor screen builds from (doc 28): a panel's head strip, tree
 * rows, inspector sections with a label/field grid, axis and slider fields, floating canvas
 * toolbars and the in-place ask box.
 */

/** A panel's 32px head: tabs or a title on the left, icon actions on the right. */
export function PanelHead({
  title,
  children,
  actions,
  className,
}: {
  title?: ReactNode;
  /** Tabs (`Tabs size="sm"`) or anything else that leads the strip. */
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-8 shrink-0 items-center gap-1.5 border-b border-line pr-1.5 pl-2.5",
        className,
      )}
    >
      {title ? <span className="truncate text-xs font-semibold text-fg">{title}</span> : null}
      {children}
      {actions ? <div className="ml-auto flex shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
  );
}

/**
 * A card's head strip: an icon, a title, a badge, a short faint description, and actions on the
 * right, over a hairline. The card's body sits flush under it.
 */
export function CardHead({
  icon,
  title,
  badge,
  description,
  actions,
  className,
}: {
  /** A small leading mark (a warning icon, a currency dot). */
  icon?: ReactNode;
  title: ReactNode;
  badge?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-11 shrink-0 items-center gap-2 border-b border-line px-3.5 py-2",
        className,
      )}
    >
      {icon}
      <h3 className="shrink-0 text-sm font-semibold text-fg">{title}</h3>
      {badge}
      {description ? (
        <span className="min-w-0 truncate text-xs text-faint">{description}</span>
      ) : null}
      {actions ? <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

/**
 * One row of a tree or list: chevron, icon, name, a badge, and actions shown on hover (and while
 * selected). Selected = a light accent tint, never a side bar.
 */
export function TreeRow({
  icon: Icon,
  name,
  depth = 0,
  open,
  onToggle,
  selected,
  muted,
  badge,
  actions,
  onClick,
  onDoubleClick,
  title,
  className,
  ...rest
}: {
  icon?: IconType | undefined;
  name: ReactNode;
  depth?: number;
  /** Has children: open or closed; undefined for a leaf. */
  open?: boolean | undefined;
  onToggle?: (() => void) | undefined;
  selected?: boolean;
  /** Dimmed (hidden, or made by code). */
  muted?: boolean;
  badge?: ReactNode;
  actions?: ReactNode;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  title?: string | undefined;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "onClick" | "onDoubleClick" | "title">) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div
      role="treeitem"
      tabIndex={-1}
      aria-selected={selected}
      aria-expanded={open}
      title={title}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onKeyDown={(e) => {
        if (e.key === "Enter") onClick?.(e as unknown as React.MouseEvent);
      }}
      style={{ paddingLeft: 6 + depth * 16 }}
      className={cn(
        "group/row flex h-[var(--row-h)] cursor-default items-center gap-1.5 rounded-[var(--radius-small)] pr-1.5 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-fg",
        selected &&
          "bg-selected text-fg outline -outline-offset-1 outline-accent/25 hover:bg-selected-2",
        muted && !selected && "text-faint",
        className,
      )}
      {...rest}
    >
      <span className="grid w-3 shrink-0 place-items-center text-faint">
        {open !== undefined ? (
          <button
            type="button"
            aria-label={open ? "Fold" : "Unfold"}
            onClick={(e) => {
              e.stopPropagation();
              onToggle?.();
            }}
            className="grid place-items-center hover:text-fg"
          >
            <Chevron className="size-3" />
          </button>
        ) : null}
      </span>
      {Icon ? (
        <Icon
          aria-hidden
          className={cn("size-3.5 shrink-0", selected ? "text-accent" : "text-faint")}
        />
      ) : null}
      <span className="min-w-0 truncate">{name}</span>
      {badge}
      {actions ? (
        <span
          className={cn(
            "ml-auto flex shrink-0 items-center gap-1 text-faint opacity-0 group-hover/row:opacity-100",
            selected && "opacity-100",
          )}
        >
          {actions}
        </span>
      ) : null}
    </div>
  );
}

/** A collapsible inspector section: a 30px header (chevron, title, meta, actions) over its body. */
export function InspectorSection({
  title,
  meta,
  actions,
  defaultOpen = true,
  children,
  className,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  defaultOpen?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className={cn("border-b border-line", className)}>
      <header className="flex h-[30px] items-center gap-1.5 pr-2 pl-2.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-fg"
        >
          <Chevron className="size-3 shrink-0 text-faint" />
          <span className="truncate">{title}</span>
        </button>
        {meta}
        {actions ? <div className="ml-auto flex items-center gap-0.5">{actions}</div> : null}
      </header>
      {open && children ? <div className="px-2.5 pt-0.5 pb-2.5">{children}</div> : null}
    </section>
  );
}

/** The inspector's two-column grid: a label column, then the field. */
export function PropGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "grid grid-cols-[72px_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A label in a `PropGrid`; bold when the value is this copy's own (not inherited). */
export function PropLabel({
  children,
  own,
  title,
}: {
  children: ReactNode;
  own?: boolean;
  title?: string | undefined;
}) {
  return (
    <span
      title={title}
      className={cn("truncate text-xs text-muted", own && "font-semibold text-fg")}
    >
      {children}
    </span>
  );
}

const AXIS = { x: "text-axis-x", y: "text-axis-y", z: "text-axis-z", w: "", h: "" } as const;

/** A number tinted by its axis (X red, Y green, Z blue; W/H plain); drag the letter to scrub. */
export function AxisField({
  axis,
  value,
  onCommit,
  step,
  min,
  max,
  suffix,
}: {
  axis: keyof typeof AXIS;
  value: number;
  onCommit: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  return (
    <NumberField
      label={axis.toUpperCase()}
      labelClassName={AXIS[axis]}
      value={value}
      onCommit={onCommit}
      {...(step !== undefined ? { step } : {})}
      {...(min !== undefined ? { min } : {})}
      {...(max !== undefined ? { max } : {})}
      {...(suffix !== undefined ? { suffix } : {})}
    />
  );
}

/**
 * A slider with its number beside it: drag for feel, type for exact. With `curve` the track runs
 * on the square root, so small values get more room (brush sizes).
 */
export function SliderField({
  label,
  value,
  min,
  max,
  step = 1,
  suffix,
  curve,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  curve?: boolean;
  /** While dragging (a live preview). */
  onChange?: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n / step) * step));
  const toTrack = (v: number) => {
    const t = (Math.min(max, Math.max(min, v)) - min) / (max - min || 1);
    return curve ? Math.sqrt(t) : t;
  };
  const fromTrack = (t: number) => clamp(min + (curve ? t * t : t) * (max - min));
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Slider
        label={label}
        value={curve ? toTrack(shown) : Math.min(max, Math.max(min, shown))}
        min={curve ? 0 : min}
        max={curve ? 1 : max}
        step={curve ? 0.001 : step}
        onChange={(t) => {
          const v = curve ? fromTrack(t) : t;
          setDraft(v);
          onChange?.(v);
        }}
        onCommit={(t) => {
          const v = curve ? fromTrack(t) : t;
          setDraft(null);
          if (v !== value) onCommit(v);
        }}
        className="min-w-0 flex-1"
      />
      <NumberField
        label=""
        value={shown}
        step={step}
        min={min}
        max={max}
        onCommit={(v) => onCommit(clamp(v))}
        className={cn("shrink-0", suffix ? "w-[4.5rem]" : "w-14")}
        {...(suffix ? { suffix } : {})}
      />
    </div>
  );
}

/** A toolbar floating on a canvas (tools top left, view options top right). */
export function FloatBar({
  children,
  className,
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      style={style}
      className={cn(
        "absolute z-10 flex items-center gap-0.5 rounded-[var(--radius-card)] border border-line-2 bg-surface/85 p-[3px] shadow-float backdrop-blur-md",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A short divider between groups in a `FloatBar` or toolbar. */
export function FloatDivider() {
  return <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line-2" />;
}

/**
 * A round filter chip: on = filled. With `menu`, it shows a caret and opens a `Menu` (wrap it in
 * one as the trigger; the chip forwards its ref and props).
 */
export const Chip = forwardRef<
  HTMLButtonElement,
  {
    on?: boolean;
    menu?: boolean;
    children: ReactNode;
  } & React.ButtonHTMLAttributes<HTMLButtonElement>
>(function Chip({ on, menu, children, className, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={menu ? undefined : on}
      className={cn(
        "inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border px-2.5 text-2xs font-medium whitespace-nowrap tabular-nums transition-colors",
        on ? "border-transparent bg-surface-3 text-fg" : "border-line-2 text-muted hover:text-fg",
        className,
      )}
      {...rest}
    >
      {children}
      {menu ? <ChevronDown aria-hidden className="size-3 text-faint" /> : null}
    </button>
  );
});

/**
 * A small tab on a canvas's edge, beside a panel, that hides or shows it. `name` says which
 * panel ("the inspector"); the chevron points the way the panel will go.
 */
export function PanelToggle({
  side,
  open,
  name,
  dot = false,
  onToggle,
  className,
}: {
  side: "left" | "right" | "bottom";
  open: boolean;
  name: string;
  /** A small warn dot while the panel is hidden: something in it wants a look. */
  dot?: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const turn = {
    left: open ? "rotate-180" : "",
    right: open ? "" : "rotate-180",
    bottom: open ? "rotate-90" : "-rotate-90",
  }[side];
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={`${open ? "Hide" : "Show"} ${name}`}
      title={`${open ? "Hide" : "Show"} ${name}`}
      className={cn(
        "absolute z-[1] grid place-items-center border-line-2 bg-surface/95 text-muted shadow-float hover:bg-surface-3 hover:text-fg",
        side === "left" &&
          "top-1/2 left-0 h-12 w-4 -translate-y-1/2 rounded-r-md border border-l-0",
        side === "right" &&
          "top-1/2 right-0 h-12 w-4 -translate-y-1/2 rounded-l-md border border-r-0",
        side === "bottom" &&
          "bottom-0 left-1/2 h-4 w-12 -translate-x-1/2 rounded-t-md border border-b-0",
        className,
      )}
    >
      <ChevronRight className={cn("size-3.5", turn)} aria-hidden />
      {dot && !open ? (
        <span className="absolute -top-1 -right-1 size-2 rounded-full bg-warn" />
      ) : null}
    </button>
  );
}
