import { useState } from "react";
import { useDock } from "@/dock/store";
import { Resizable, Tooltip } from "@/kit";
import { ChevronDown, ChevronRight, type IconType } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useNewAreas } from "@/news";
import { type AreaId, useApp } from "@/stores/app";
import { type AreaDef, preloadArea, SHOWN_AREAS } from "./areas";
import { useGameTabs } from "./gameTabs";

/** Mosim's fixed sections of the rail. `top` has no label. The game's own tabs follow them. */
const GROUPS: { id: AreaDef["group"]; label?: string }[] = [
  { id: "top" },
  { id: "plan", label: "Plan" },
  { id: "make", label: "Make" },
];

const COLLAPSED_KEY = "mosim.rail.collapsed";

/** Which rail sections the user folded, kept across launches. */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const toggle = (group: string) =>
    setCollapsed((c) => {
      const next = { ...c, [group]: !c[group] };
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable: the choice lasts for this visit
      }
      return next;
    });
  return { collapsed, toggle };
}

/** One rail entry: icon and label, a light accent tint when it's the current place. */
function RailItem({
  icon: Icon,
  label,
  active,
  count = 0,
  dot = false,
  shortcut,
  iconOnly = false,
  onClick,
  onPreload,
}: {
  icon: IconType;
  label: string;
  active: boolean;
  count?: number;
  /** A small warn dot on the icon: something here wants a look (something new, a tool update). */
  dot?: boolean;
  shortcut?: string | undefined;
  /** The rail is folded to icons: no label or count (the tooltip names it). */
  iconOnly?: boolean;
  onClick: () => void;
  onPreload: () => void;
}) {
  return (
    <Tooltip content={label} shortcut={shortcut} side="right">
      <button
        type="button"
        aria-label={label}
        aria-current={active ? "page" : undefined}
        onClick={onClick}
        onMouseEnter={onPreload}
        onFocus={onPreload}
        className={cn(
          "group/item flex h-8 w-full shrink-0 items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-base font-medium text-muted transition-colors duration-[var(--dur-fast)] hover:bg-surface-2 hover:text-fg",
          iconOnly && "justify-center px-0",
          active && "bg-selected font-semibold text-fg hover:bg-selected-2",
        )}
      >
        <span className="relative shrink-0">
          <Icon
            className={cn("size-4", active ? "text-accent" : "text-faint group-hover/item:text-fg")}
            strokeWidth={active ? 2.2 : 1.9}
            aria-hidden
          />
          {dot || (iconOnly && count > 0) ? (
            <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-warn ring-2 ring-chrome" />
          ) : null}
        </span>
        {iconOnly ? null : (
          <>
            <span className="min-w-0 flex-1 truncate text-left">{label}</span>
            {count > 0 ? (
              <span className="grid h-4 min-w-4 place-items-center rounded-full bg-surface-3 px-1 text-[10px] font-bold text-fg tabular-nums">
                {count > 99 ? "99+" : count}
              </span>
            ) : null}
          </>
        )}
      </button>
    </Tooltip>
  );
}

/** A rail section's header: click to fold it. A folded section still shows the current place. */
function GroupHeader({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="group/head flex h-6 w-full items-center gap-1 rounded-[var(--radius-control)] px-2.5 text-left text-2xs font-semibold tracking-[0.08em] text-faint uppercase hover:text-muted"
    >
      <span className="flex-1 truncate">{label}</span>
      <Chevron className="size-3 shrink-0 opacity-0 transition-opacity group-hover/head:opacity-100 group-focus-visible/head:opacity-100" />
    </button>
  );
}

/**
 * The labelled rail on the left: Mosim's fixed tools (Play, Code, Build, then Plan and Make), then
 * the game's own tabs under the headings its `.mosim/tabs.json` gives them (one "Grow" heading
 * until it says otherwise). Agents and Settings (`system`) live in the header's right end. Sections fold.
 */
export function ActivityBar({
  badges,
  dots = {},
}: {
  badges: Partial<Record<string, number>>;
  dots?: Partial<Record<string, boolean>>;
}) {
  const active = useApp((s) => s.route.area);
  const activeSection = useApp((s) => (s.route.area === "section" ? s.route.path[0] : undefined));
  const go = useApp((s) => s.navigate);
  // Any entry, the current one too, leaves a full-screen dock.
  const navigate: typeof go = (...args) => {
    useDock.getState().setFull(false);
    go(...args);
  };
  const { collapsed, toggle } = useCollapsed();
  const iconsOnly = useApp((s) => s.railCollapsed);
  const gameTabs = useGameTabs();
  const news = useNewAreas();
  const shown = SHOWN_AREAS;
  // ⌘1–9 follow the rail's order (`hotkeys.ts`).
  const shortcutOf = (id: AreaId) => {
    const i = shown.findIndex((a) => a.id === id);
    return i >= 0 && i < 9 ? `Mod+${i + 1}` : undefined;
  };
  const item = (a: AreaDef) => (
    <RailItem
      key={a.id}
      icon={a.icon}
      label={a.label}
      active={active === a.id}
      count={badges[a.id] ?? 0}
      dot={dots[a.id] || news[a.id] || false}
      shortcut={shortcutOf(a.id)}
      iconOnly={iconsOnly}
      onClick={() => navigate(a.id)}
      onPreload={() => preloadArea(a.id)}
    />
  );

  const groups = [
    ...GROUPS.map((g) => ({
      id: g.id as string,
      label: g.label,
      entries: shown.filter((a) => a.group === g.id).map(item),
    })),
    ...gameTabs.map((g) => ({
      id: `game:${g.name}`,
      label: g.name || undefined,
      entries: g.tabs.map((t) =>
        t.area ? (
          <RailItem
            key={t.id}
            icon={t.icon}
            label={t.label}
            active={active === t.area}
            count={badges[t.area] ?? 0}
            dot={dots[t.area] || news[t.area] || false}
            iconOnly={iconsOnly}
            onClick={() => navigate(t.area as AreaId)}
            onPreload={() => preloadArea(t.area as AreaId)}
          />
        ) : (
          <RailItem
            key={t.id}
            icon={t.icon}
            label={t.label}
            active={active === "section" && activeSection === t.id}
            iconOnly={iconsOnly}
            onClick={() => navigate("section", [t.id])}
            onPreload={() => preloadArea("section")}
          />
        ),
      ),
    })),
  ].filter((g) => g.entries.length > 0);

  // Folded to icons (the logo toggles it): every entry, a thin line between sections.
  if (iconsOnly) {
    return (
      <nav
        aria-label="Areas"
        className="scroll-thin flex w-12 shrink-0 flex-col overflow-y-auto px-1.5 py-1"
      >
        {groups.map((g, i) => (
          <section key={g.id} aria-label={g.label ?? "Play"} className="grid gap-0.5">
            {i > 0 ? <span className="mx-2 my-2 h-px bg-line" /> : null}
            {g.entries}
          </section>
        ))}
      </nav>
    );
  }

  return (
    <Resizable
      as="nav"
      id="shell.activity"
      edge="right"
      size={172}
      min={140}
      max={320}
      aria-label="Areas"
      className="scroll-thin flex flex-col overflow-y-auto py-1 pl-2"
    >
      {groups.map((g) => {
        if (!g.label) {
          return (
            <div key={g.id} className="grid gap-0.5">
              {g.entries}
            </div>
          );
        }
        const open = !collapsed[g.id];
        // Folded, the section still shows where the user is.
        const visible = open ? g.entries : g.entries.filter((e) => e.props.active);
        return (
          <section key={g.id} aria-label={g.label} className="mt-3 grid gap-0.5">
            <GroupHeader label={g.label} open={open} onToggle={() => toggle(g.id)} />
            {visible}
          </section>
        );
      })}
    </Resizable>
  );
}
