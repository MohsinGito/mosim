import { ContextMenu as C, Dialog as D, DropdownMenu as M, Popover as P } from "radix-ui";
import type { ReactNode } from "react";
import { Check, Copy, Trash2, X } from "@/kit/icons";
import { cn } from "@/lib/utils";

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 animate-fade-in bg-scrim" />
        <D.Content
          className={cn(
            "fixed top-[14vh] left-1/2 z-50 flex max-h-[76vh] w-[min(560px,92vw)] -translate-x-1/2 animate-rise flex-col overflow-hidden rounded-[var(--radius-sheet)] border border-line-2 bg-surface shadow-float focus:outline-none",
            className,
          )}
        >
          <div className="flex min-h-11 items-start gap-3 border-b border-line px-4 py-2.5">
            <div className="grid gap-0.5">
              <D.Title className="text-md font-semibold">{title}</D.Title>
              {description ? (
                <D.Description className="text-sm text-muted">{description}</D.Description>
              ) : null}
            </div>
            <D.Close
              aria-label="Close"
              className="-mr-1.5 ml-auto grid size-[var(--control-h)] shrink-0 place-items-center rounded-[var(--radius-control)] text-faint hover:bg-surface-3 hover:text-fg"
            >
              <X className="size-3.5" />
            </D.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">{children}</div>
          {footer ? (
            <div className="flex items-center justify-end gap-2 border-t border-line bg-bg-2/40 px-4 py-2.5">
              {footer}
            </div>
          ) : null}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

export interface MenuItem {
  /** A React key when labels can repeat (defaults to the label). */
  id?: string;
  label: string;
  onSelect: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  /** A switch row: shows a tick when on, and the menu stays open when it flips. */
  checked?: boolean;
  /** A small delete button at the row's end, shown on hover (`removeLabel` names it). */
  onRemove?: () => void;
  removeLabel?: string;
  /** A small copy button before the delete one, shown on hover (`copyLabel` names it). */
  onCopy?: () => void;
  copyLabel?: string;
}

/**
 * A dropdown menu. `list` goes under `items` in its own scrolling part, at most five rows tall
 * (a long list of sessions or files).
 */
export function Menu({
  trigger,
  items,
  list,
  align = "end",
}: {
  trigger: ReactNode;
  items: (MenuItem | "separator")[];
  list?: MenuItem[];
  align?: "start" | "end";
}) {
  return (
    <M.Root>
      <M.Trigger asChild>{trigger}</M.Trigger>
      <M.Portal>
        <M.Content align={align} sideOffset={4} className={MENU_CLASS}>
          {items.map((item, i) =>
            item === "separator" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity
              <M.Separator key={i} className="my-1 h-px bg-line" />
            ) : (
              <MenuRow key={item.id ?? item.label} item={item} />
            ),
          )}
          {list && list.length > 0 ? (
            <>
              {items.length > 0 ? <M.Separator className="my-1 h-px bg-line" /> : null}
              {/* Five `h-7` rows. */}
              <div className="max-h-35 overflow-y-auto">
                {list.map((item) => (
                  <MenuRow key={item.id ?? item.label} item={item} />
                ))}
              </div>
            </>
          ) : null}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}

/** Wraps a control inside a `Popover` so clicking it also closes the popover. */
export const PopoverClose = P.Close;

/** A small floating panel anchored to `trigger`, opened by a click (details, not choices). */
export function Popover({
  trigger,
  children,
  align = "start",
  side = "bottom",
  className,
  open,
  onOpenChange,
}: {
  trigger: ReactNode;
  children: ReactNode;
  /** Controlled open state, for content that closes it itself. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
}) {
  return (
    <P.Root {...(open === undefined ? {} : { open })} {...(onOpenChange ? { onOpenChange } : {})}>
      <P.Trigger asChild>{trigger}</P.Trigger>
      <P.Portal>
        <P.Content
          align={align}
          side={side}
          sideOffset={6}
          collisionPadding={12}
          className={cn(
            "z-50 max-h-[min(420px,var(--radix-popover-content-available-height))] w-72 animate-fade-in overflow-y-auto rounded-[var(--radius-card)] border border-line-2 bg-surface-2 p-3 shadow-float",
            className,
          )}
        >
          {children}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

const MENU_CLASS =
  "z-50 min-w-44 animate-fade-in rounded-[var(--radius-card)] border border-line-2 bg-surface-2 p-1 shadow-float [&_[role=separator]]:-mx-1";

/**
 * A right-click menu on `children` (an asset tile or row).
 */
export function ContextMenu({
  children,
  items,
}: {
  children: ReactNode;
  items: (MenuItem | "separator")[];
}) {
  return (
    <C.Root>
      <C.Trigger asChild>{children}</C.Trigger>
      <C.Portal>
        <C.Content className={MENU_CLASS}>
          {items.map((item, i) =>
            item === "separator" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity
              <C.Separator key={i} className="my-1 h-px bg-line" />
            ) : (
              <MenuRow key={item.id ?? item.label} item={item} as={C.Item} />
            ),
          )}
        </C.Content>
      </C.Portal>
    </C.Root>
  );
}

function MenuRow({ item, as: Item = M.Item }: { item: MenuItem; as?: typeof M.Item }) {
  if (item.checked !== undefined)
    return (
      <M.CheckboxItem
        checked={item.checked}
        disabled={item.disabled}
        onSelect={(e) => {
          e.preventDefault();
          item.onSelect();
        }}
        className="relative flex h-[calc(var(--row-h)+2px)] cursor-default items-center gap-2 rounded-[var(--radius-small)] pr-2 pl-7 text-sm text-fg outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-surface-3"
      >
        <M.ItemIndicator className="absolute left-2">
          <Check className="size-3.5 text-accent" />
        </M.ItemIndicator>
        <span className="truncate">{item.label}</span>
        {item.shortcut ? (
          <span className="ml-auto pl-4 font-mono text-2xs text-faint">{item.shortcut}</span>
        ) : null}
      </M.CheckboxItem>
    );
  return (
    <Item
      disabled={item.disabled}
      onSelect={item.onSelect}
      className={cn(
        "group/row flex h-[calc(var(--row-h)+2px)] cursor-default items-center gap-2 rounded-[var(--radius-small)] px-2 text-sm outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-surface-3",
        item.danger ? "text-bad" : "text-fg",
      )}
    >
      {item.icon ? (
        <item.icon className={cn("size-3.5 shrink-0", item.danger ? "text-bad" : "text-muted")} />
      ) : null}
      <span className="truncate">{item.label}</span>
      {item.shortcut ? (
        <span className="ml-auto pl-4 font-mono text-2xs text-faint">{item.shortcut}</span>
      ) : null}
      {item.onCopy ? (
        <button
          type="button"
          aria-label={item.copyLabel ?? "Copy"}
          title={item.copyLabel ?? "Copy"}
          className="ml-auto grid size-5 shrink-0 place-items-center rounded-[var(--radius-small)] text-faint opacity-0 group-hover/row:opacity-100 group-data-[highlighted]/row:opacity-100 hover:bg-line-2 hover:text-fg"
          // The row selects on pointer and click; the button only copies.
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            item.onCopy?.();
          }}
        >
          <Copy className="size-3.5" />
        </button>
      ) : null}
      {item.onRemove ? (
        <button
          type="button"
          aria-label={item.removeLabel ?? "Delete"}
          title={item.removeLabel ?? "Delete"}
          className={cn(
            "grid size-5 shrink-0 place-items-center rounded-[var(--radius-small)] text-faint opacity-0 group-hover/row:opacity-100 group-data-[highlighted]/row:opacity-100 hover:bg-line-2 hover:text-bad",
            !item.onCopy && "ml-auto",
          )}
          // The row selects on pointer and click; the button only deletes.
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            item.onRemove?.();
          }}
        >
          <Trash2 className="size-3.5" />
        </button>
      ) : null}
    </Item>
  );
}
