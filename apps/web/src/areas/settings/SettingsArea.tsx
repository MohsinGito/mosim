import { useEffect, useRef, useState } from "react";
import { useRpc, useToolUpdates } from "@/data/queries";
import { Badge, Kbd, Resizable, TreeRow } from "@/kit";
import {
  Camera,
  CircleCheck,
  Cpu,
  Crosshair,
  Folder,
  Gauge,
  Hammer,
  type IconType,
  Palette,
  Search,
  SquareTerminal,
  Users,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Accounts } from "./Accounts";
import { Agent } from "./Agent";
import { Budgets, Checks, DirectionSettings } from "./Engine";
import { Appearance, ProjectSettings } from "./Project";
import { Recording } from "./Recording";
import { Shortcuts } from "./Shortcuts";
import { CostView } from "./Spend";
import { Tools } from "./Tools";

interface Page {
  id: string;
  label: string;
  icon: IconType;
  /** What the page is for, under its title. */
  says: string;
  /** More words the search finds it by (the settings inside). */
  finds: string;
  Body: () => React.ReactNode;
  /** Tables and rows of controls get the room; forms read better narrow. */
  wide?: boolean;
}

/** The Settings pages of doc 10, grouped by who they're for (doc 28). */
const GROUPS: { label: string; pages: Page[] }[] = [
  {
    label: "You",
    pages: [
      {
        id: "accounts",
        label: "Store accounts",
        icon: Users,
        says: "What getting a game's app falls back to when the free ways can't.",
        finds: "google apple play store app fetch",
        Body: Accounts,
      },
      {
        id: "appearance",
        label: "Appearance",
        icon: Palette,
        says: "How Mosim looks on this computer.",
        finds: "theme dark light accent colour color font size density motion",
        Body: Appearance,
      },
      {
        id: "shortcuts",
        label: "Shortcuts",
        icon: SquareTerminal,
        says: "The keys that do things, and the ones you can change.",
        finds: "keyboard keys hotkeys keymap",
        Body: Shortcuts,
        wide: true,
      },
    ],
  },
  {
    label: "Agents",
    pages: [
      {
        id: "agent",
        label: "Agent",
        icon: Cpu,
        says: "Who makes each thing.",
        finds:
          "agents coding art image picture video sound music voice direct key api provider openai openrouter seedance elevenlabs keychain claude codex omp pi opencode path model auto-run parallel",
        Body: Agent,
        wide: true,
      },
      {
        id: "budgets",
        label: "Budgets",
        icon: Gauge,
        says: "How much agents may spend, per day and per task.",
        finds: "spend money limit cost daily credit rate",
        Body: Budgets,
      },
      {
        id: "spend",
        label: "Spend",
        icon: Gauge,
        says: "What agents have spent, by section, agent and job.",
        finds: "cost spend money sessions",
        Body: CostView,
        wide: true,
      },
      {
        id: "checks",
        label: "Checks",
        icon: CircleCheck,
        says: "The build after an agent finishes, handoffs and commits.",
        finds: "build gate handoff commit code",
        Body: Checks,
      },
      {
        id: "direction",
        label: "Direction",
        icon: Crosshair,
        says: "What agents learn from your choices.",
        finds: "learned lines auto-accept",
        Body: DirectionSettings,
      },
    ],
  },
  {
    label: "This game",
    pages: [
      {
        id: "project",
        label: "Project",
        icon: Folder,
        says: "This game's project file and the files agents read.",
        finds: "project.json agent files claude.md agents.md",
        Body: ProjectSettings,
      },
      {
        id: "recording",
        label: "Recording",
        icon: Camera,
        says: "How Play records videos and takes pictures of the game.",
        finds:
          "record video capture screenshot picture fps quality size shape countdown replay sound taps",
        Body: Recording,
      },
      {
        id: "tools",
        label: "Tools",
        icon: Hammer,
        says: "The programs Mosim uses, and their updates.",
        finds: "install update decoder builder",
        Body: Tools,
        wide: true,
      },
    ],
  },
];

const PAGES = GROUPS.flatMap((g) => g.pages.map((p) => ({ ...p, group: g.label })));

/** The search box: `/` jumps to it, Escape clears it. */
function NavSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || t?.closest("input, textarea, [contenteditable=true]")) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className="flex h-[var(--control-h)] items-center gap-2 rounded-[var(--radius-control)] border border-line-2 bg-bg-2 px-2.5 focus-within:border-accent">
      <Search aria-hidden className="size-3.5 shrink-0 text-faint" />
      <input
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onChange("");
        }}
        placeholder="Search settings"
        aria-label="Search settings"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-faint focus:outline-none"
      />
      {value ? null : <Kbd>/</Kbd>}
    </label>
  );
}

export default function SettingsArea() {
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const [query, setQuery] = useState("");
  const current = PAGES.find((p) => p.id === path[0]) ?? PAGES.find((p) => p.id === "accounts");
  const updates = useToolUpdates().data?.length ?? 0;
  const accounts = useRpc("accounts.state", {}).data;
  const info = useRpc("app.info", {}).data;
  const q = query.trim().toLowerCase();
  const matches = (p: Page) => !q || `${p.label} ${p.says} ${p.finds}`.toLowerCase().includes(q);
  const badge = (id: string) => {
    if (id === "tools" && updates > 0)
      return (
        <Badge tone="warn" className="ml-auto">
          {updates} update{updates === 1 ? "" : "s"}
        </Badge>
      );
    if (id === "accounts" && accounts) {
      const n = [accounts.google, accounts.apple].filter(Boolean).length;
      return n > 0 ? <Badge className="ml-auto">{n}</Badge> : null;
    }
    return null;
  };
  const shown = GROUPS.map((g) => ({ ...g, pages: g.pages.filter(matches) })).filter(
    (g) => g.pages.length > 0,
  );
  if (!current) return null;
  const { Body } = current;
  return (
    <div className="flex min-h-0 flex-1">
      <Resizable
        as="nav"
        id="settings.nav"
        edge="right"
        size={240}
        min={180}
        max={400}
        className="flex flex-col border-r border-line bg-bg"
      >
        <div className="px-3 pt-3 pb-1">
          <NavSearch value={query} onChange={setQuery} />
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-2 pt-1 pb-3">
          {shown.map((g) => (
            <div key={g.label} role="tree" aria-label={g.label}>
              <div className="px-2.5 pt-3.5 pb-1.5 text-2xs font-semibold tracking-wide text-faint uppercase">
                {g.label}
              </div>
              {g.pages.map((p) => (
                <TreeRow
                  key={p.id}
                  icon={p.icon}
                  name={p.label}
                  selected={p.id === current.id}
                  onClick={() => navigate("settings", [p.id])}
                  badge={badge(p.id)}
                  className="h-[30px]"
                />
              ))}
            </div>
          ))}
          {shown.length === 0 ? (
            <p className="px-2.5 pt-3 text-sm text-faint">No setting matches “{query}”.</p>
          ) : null}
        </div>
        <div className="border-t border-line px-3 py-2.5 text-xs text-faint tabular-nums">
          {info ? `Mosim ${info.version}` : "Mosim"}
        </div>
      </Resizable>
      <section className="min-h-0 flex-1 overflow-auto">
        <div
          className={cn(
            "mx-auto grid gap-7 px-8 pt-7 pb-16",
            current.wide ? "max-w-[1180px]" : "max-w-[820px]",
          )}
        >
          <header className="grid gap-1">
            <span className="text-xs text-faint">{current.group}</span>
            <h1 className="text-lg font-semibold tracking-[-0.01em] text-fg">{current.label}</h1>
            <p className="text-sm text-muted">{current.says}</p>
          </header>
          <Body />
        </div>
      </section>
    </div>
  );
}
