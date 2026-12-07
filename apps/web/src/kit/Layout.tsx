import { Collapsible } from "radix-ui";
import type { DragEvent, MouseEvent, ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { ArrowLeft, ChevronRight } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { Button } from "./Button";

/** The top of every area: title (and breadcrumb), a few actions right, filters or tabs below. */
export function AreaHeader({
  title,
  crumb,
  tabs,
  center,
  actions,
  children,
  className,
}: {
  /** Left out by areas whose header is their tab row (Studio, Animation). */
  title?: ReactNode;
  crumb?: ReactNode;
  /** The area's view switch, right after the title. */
  tabs?: ReactNode;
  /** Controls centred in the bar (Play's transport). */
  center?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("shrink-0 border-b border-line bg-bg px-4", className)}>
      <div
        className={cn(
          "flex h-11 items-center gap-3",
          center && "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]",
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          {title ? (
            <h1 className="flex min-w-0 items-center gap-2 truncate text-md font-semibold tracking-[-0.01em]">
              {title}
              {crumb ? (
                <span className="flex min-w-0 items-center gap-2 truncate font-normal text-muted">
                  <span className="text-faint">/</span>
                  {crumb}
                </span>
              ) : null}
            </h1>
          ) : null}
          {tabs ? <div className="flex min-w-0 items-center">{tabs}</div> : null}
        </div>
        {center ? <div className="flex items-center gap-1">{center}</div> : null}
        <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5">{actions}</div>
      </div>
      {children}
    </header>
  );
}

/**
 * The row under a Make area's header, the same on every Make tab: Back (inside something), search,
 * the view tabs (with Requests), more filters, then tile zoom and the tab's New button on the right.
 */
export function AreaBar({
  onBack,
  search,
  tabs,
  filters,
  zoom,
  actions,
}: {
  /** Up one level (an item back to its list); the button shows only when there is one. */
  onBack?: (() => void) | undefined;
  search?: ReactNode;
  tabs?: ReactNode;
  filters?: ReactNode;
  zoom?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-4">
      {onBack ? (
        <Button size="sm" icon={ArrowLeft} onClick={onBack}>
          Back
        </Button>
      ) : null}
      {search}
      {tabs}
      {filters}
      <div className="ml-auto flex items-center gap-3">
        {zoom}
        {actions}
      </div>
    </div>
  );
}

/** A titled group inside a pane. */
export function Section({
  title,
  actions,
  children,
  className,
  description,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  description?: ReactNode;
}) {
  return (
    <section className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2", className)}>
      <div className="flex min-h-6 items-center gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted uppercase">{title}</h2>
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      {description ? <p className="-mt-1 text-sm text-faint">{description}</p> : null}
      {children}
    </section>
  );
}

/**
 * A section that folds: a row with a chevron, the title, a small count or meter, and actions
 * (clicks on actions don't toggle). Open or closed per `defaultOpen`, or controlled by `open`.
 */
export function Disclosure({
  title,
  meta,
  actions,
  children,
  defaultOpen = true,
  open,
  onOpenChange,
  className,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  return (
    <Collapsible.Root
      defaultOpen={defaultOpen}
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange ? { onOpenChange } : {})}
      className={cn("group/disc grid min-w-0 grid-cols-[minmax(0,1fr)]", className)}
    >
      <div className="flex min-h-7 items-center gap-1">
        <Collapsible.Trigger className="-ml-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius-control)] px-1 py-1 text-left hover:bg-surface-2">
          <ChevronRight className="size-3.5 shrink-0 text-faint transition-transform duration-[var(--dur-fast)] group-data-[state=open]/disc:rotate-90" />
          <span className="min-w-0 truncate text-sm font-medium text-fg">{title}</span>
          {meta ? (
            <span className="ml-1 flex min-w-0 items-center gap-2 text-xs text-faint">{meta}</span>
          ) : null}
        </Collapsible.Trigger>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      <Collapsible.Content className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 pt-1 pb-1 pl-5">
        {children}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

/** Drag props a card or row passes on (`dragRef` makes one draggable into Ask Mosim). */
type Draggable = { draggable?: boolean; onDragStart?: (e: DragEvent) => void };

/** A raised surface. */
export function Card({
  children,
  className,
  interactive,
  selected,
  onClick,
  draggable,
  onDragStart,
}: {
  children: ReactNode;
  className?: string;
  interactive?: boolean;
  selected?: boolean;
  onClick?: () => void;
} & Draggable) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      draggable={draggable}
      onDragStart={onDragStart}
      className={cn(
        "rounded-[var(--radius-card)] border border-line bg-surface text-left shadow-raised",
        (interactive || onClick) &&
          "transition-[border-color,background-color] duration-[var(--dur-fast)] hover:border-line-2 hover:bg-surface-2",
        selected &&
          "border-[color-mix(in_srgb,var(--accent)_45%,var(--line-2))] bg-selected hover:bg-selected-2",
        className,
      )}
    >
      {children}
    </Comp>
  );
}

/** A selectable row in a list: a very light accent tint over the whole row when selected. */
export function Row({
  selected,
  onClick,
  children,
  className,
  title,
  draggable,
  onDragStart,
}: {
  selected?: boolean;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  className?: string;
  title?: string;
} & Draggable) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      draggable={draggable}
      onDragStart={onDragStart}
      aria-current={selected || undefined}
      className={cn(
        "relative flex h-[var(--row-h)] w-full items-center gap-2 rounded-[var(--radius-control)] px-2 text-left text-base text-muted transition-colors duration-[var(--dur-fast)] hover:bg-surface-2 hover:text-fg",
        selected && "bg-selected text-fg hover:bg-selected-2",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Resizable horizontal panes (no docking: simple splits, doc 01). */
export function Split({
  children,
  className,
  orientation = "horizontal",
}: {
  children: ReactNode;
  className?: string;
  orientation?: "horizontal" | "vertical";
}) {
  return (
    <Group orientation={orientation} className={cn("min-h-0 min-w-0 flex-1", className)}>
      {children}
    </Group>
  );
}

export function Pane({
  children,
  className,
  defaultSize,
  minSize,
  maxSize,
  id,
}: {
  children: ReactNode;
  className?: string;
  defaultSize?: number | string;
  minSize?: number | string;
  maxSize?: number | string;
  id?: string;
}) {
  return (
    <Panel
      id={id}
      {...(defaultSize !== undefined ? { defaultSize } : {})}
      {...(minSize !== undefined ? { minSize } : {})}
      {...(maxSize !== undefined ? { maxSize } : {})}
      // Side panes (they have a default size) keep their width when the space around them
      // changes, e.g. the agent dock opening or closing; the main pane takes the difference.
      groupResizeBehavior={
        defaultSize !== undefined ? "preserve-pixel-size" : "preserve-relative-size"
      }
      className={cn("flex min-h-0 min-w-0 flex-col", className)}
    >
      {children}
    </Panel>
  );
}

export function Handle() {
  return (
    <Separator className="relative w-px shrink-0 bg-line outline-none transition-colors duration-[var(--dur-fast)] after:absolute after:inset-y-0 after:-left-1 after:w-2 hover:bg-accent data-[separator-state=drag]:bg-accent aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-auto aria-[orientation=horizontal]:after:inset-x-0 aria-[orientation=horizontal]:after:inset-y-auto aria-[orientation=horizontal]:after:-top-1 aria-[orientation=horizontal]:after:h-2 aria-[orientation=horizontal]:after:w-auto" />
  );
}

/** A labelled value in a definition grid. */
export function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-sm text-faint">{label}</dt>
      <dd className="min-w-0 truncate text-sm text-fg">{children}</dd>
    </>
  );
}
