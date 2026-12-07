import { Command, defaultFilter } from "cmdk";
import { useDeferredValue, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { kindLabel } from "@/data/mentions";
import { useProjectId, useSections } from "@/data/project";
import { useRpc } from "@/data/queries";
import { useDock } from "@/dock/store";
import { Chip, Kbd } from "@/kit";
import {
  Code2,
  FileText,
  FolderOpen,
  Hammer,
  type IconType,
  Layers,
  LayoutDashboard,
  LogOut,
  Moon,
  PanelRight,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { usePreferences } from "@/stores/preferences";
import { AREAS, areaDef, dockHere } from "./areas";
import { routeForRef } from "./navigation";
import { openNewWindow } from "./projectActions";
import { sectionIcon } from "./sectionIcon";

interface Cmd {
  id: string;
  label: string;
  icon: IconType;
  shortcut?: string;
  run: () => void | Promise<void>;
  needsProject?: boolean;
}

/** ⌘K: every area, every command, and every indexed item by name. */
export function CommandPalette() {
  const open = useApp((s) => s.paletteOpen);
  const close = useApp((s) => s.closePalette);
  const navigate = useApp((s) => s.navigate);
  const sections = useSections();
  const toggleDock = useApp((s) => s.toggleDock);
  const setOpenDialog = useApp((s) => s.setOpenProjectDialog);
  const setProject = useApp((s) => s.setProject);
  const projectId = useProjectId();
  const theme = usePreferences((s) => s.theme);
  const setPrefs = usePreferences((s) => s.set);
  const route = useApp((s) => s.route);
  const setDraft = useDock((s) => s.setDraft);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const deferred = useDeferredValue(query.startsWith(">") ? "" : query.trim());
  const found = useRpc(
    "index.where",
    projectId && deferred.length >= 2 ? { project: projectId, query: deferred, limit: 8 } : null,
  );

  if (!open) return null;

  const withToast = (label: string, fn: () => Promise<unknown>) => async () => {
    const id = toast.loading(label);
    try {
      await fn();
      toast.success(`${label.replace(/…$/, "")} done`, { id });
    } catch (e) {
      toast.error((e as Error).message, { id });
    }
  };

  const commands: Cmd[] = [
    {
      id: "open",
      label: "Open a game folder…",
      icon: FolderOpen,
      shortcut: "Mod+O",
      run: () => setOpenDialog(true),
    },
    {
      id: "new-window",
      label: window.mosim ? "New window" : "New tab",
      icon: Layers,
      ...(window.mosim ? { shortcut: "Mod+Shift+N" } : {}),
      run: openNewWindow,
    },
    {
      id: "dock",
      label: "Toggle the Make dock",
      icon: PanelRight,
      shortcut: "Mod+J",
      run: () => toggleDock(),
    },
    {
      id: "section-new",
      label: "New game section… (Seasons, Guilds admin)",
      icon: LayoutDashboard,
      needsProject: true,
      run: () => navigate("section", []),
    },
    {
      id: "checks",
      label: "Run free checks (schema, refs, lint)",
      icon: ShieldCheck,
      needsProject: true,
      run: withToast("Running checks…", () =>
        rpc("checks.run", { project: projectId ?? "", kinds: [] }),
      ),
    },
    {
      id: "gate",
      label: "Run the gate (typecheck, tests, build)",
      icon: Hammer,
      needsProject: true,
      run: withToast("Running the gate…", () =>
        rpc("checks.run", { project: projectId ?? "", kinds: ["gate"] }),
      ),
    },
    {
      id: "index",
      label: "Rebuild the index",
      icon: RefreshCw,
      needsProject: true,
      run: withToast("Rebuilding the index…", () =>
        rpc("index.rebuild", { project: projectId ?? "" }),
      ),
    },
    {
      id: "install",
      label: "Refresh agent skills",
      icon: Wand2,
      needsProject: true,
      run: withToast("Refreshing agent skills…", () =>
        rpc("project.install", { project: projectId ?? "", gameFiles: false }),
      ),
    },
    {
      id: "theme",
      label: theme === "light" ? "Switch to dark theme" : "Switch to light theme",
      icon: Moon,
      run: () => setPrefs({ theme: theme === "light" ? "dark" : "light" }),
    },
    {
      id: "close",
      label: "Close project",
      icon: LogOut,
      needsProject: true,
      run: async () => {
        if (projectId) await rpc("project.close", { project: projectId });
        setProject(null);
      },
    },
  ];

  const run = (fn: () => void | Promise<void>) => {
    close();
    setQuery("");
    setScope("all");
    void fn();
  };

  const results = found.data;
  const commandsOnly = query.startsWith(">");
  const shown = (s: Scope) => (commandsOnly ? s === "commands" : scope === "all" || scope === s);
  const text = (commandsOnly ? query.slice(1) : query).trim();
  const canAsk = Boolean(projectId) && dockHere(route) && text.length > 0;
  const ask = () =>
    run(() => {
      setDraft(text);
      toggleDock(true);
    });
  const codeUsages = (results?.usages ?? []).filter((u) => u.source === "code").slice(0, 6);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop closes; Esc does too
    <div
      className="fixed inset-0 z-50 grid animate-fade-in place-items-start justify-center bg-scrim pt-[92px] backdrop-blur-[2px]"
      role="presentation"
      onMouseDown={close}
    >
      <Command
        label="Command palette"
        loop
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canAsk) {
            e.preventDefault();
            ask();
          }
        }}
        filter={(value, search, keywords) =>
          value === ASK_VALUE ? 1 : defaultFilter(value, search.replace(/^>\s*/, ""), keywords)
        }
        className="w-[min(640px,92vw)] animate-rise overflow-hidden rounded-[var(--radius-sheet)] border border-line-2 bg-surface shadow-float"
      >
        <div className="flex h-[52px] items-center gap-2.5 border-b border-line px-4">
          <Search className="size-4.5 shrink-0 text-faint" aria-hidden />
          <Command.Input
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="Search screens, moments, sounds, code… or type > for commands"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-fg placeholder:text-faint focus:outline-none"
          />
          <Kbd>esc</Kbd>
        </div>
        <div className="flex gap-1 border-b border-line px-3 py-2">
          {SCOPES.filter((s) => projectId || s.project === false).map((s) => (
            <Chip
              key={s.value}
              on={commandsOnly ? s.value === "commands" : scope === s.value}
              onClick={() => {
                setScope(s.value);
                if (commandsOnly) setQuery(query.slice(1).trimStart());
              }}
            >
              {s.label}
            </Chip>
          ))}
        </div>
        <Command.List className="max-h-[min(520px,56vh)] overflow-auto p-1.5 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-faint [&_[cmdk-group-heading]]:uppercase">
          <Command.Empty className="p-6 text-center text-sm text-faint">
            {found.isFetching ? "Searching the index…" : "Nothing matches."}
          </Command.Empty>

          {shown("content") && results && results.items.length > 0 ? (
            <Command.Group heading="In this game">
              {results.items.map((item) => {
                const route = routeForRef(item.ref);
                const area = route ? areaDef(route.area) : undefined;
                return (
                  <PaletteItem
                    key={item.ref}
                    value={`${item.ref} ${item.title ?? ""} ${deferred}`}
                    icon={area?.icon ?? FileText}
                    onSelect={() =>
                      run(() => {
                        if (route) navigate(route.area, route.path, route.params);
                      })
                    }
                  >
                    <span className="truncate font-medium text-fg">
                      <Highlight text={item.title?.trim() || item.id} query={text} />
                    </span>
                    <span className="shrink-0 truncate text-xs">
                      {kindLabel(item.kind)}
                      {area ? ` · ${area.label}` : ""}
                    </span>
                    <Meta mono>{item.path}</Meta>
                  </PaletteItem>
                );
              })}
            </Command.Group>
          ) : null}

          {shown("code") && codeUsages.length > 0 ? (
            <Command.Group heading="Used in code">
              {codeUsages.map((u) => (
                <PaletteItem
                  key={`${u.path}:${u.line}:${u.toRef}`}
                  value={`${u.path} ${u.toRef} ${u.snippet ?? ""} ${deferred}`}
                  icon={Code2}
                  onSelect={() =>
                    run(async () => {
                      await navigator.clipboard?.writeText(`${u.path}:${u.line ?? 1}`);
                      toast.success("Copied file:line");
                    })
                  }
                >
                  <span className="truncate font-mono text-xs font-medium text-fg">
                    <Highlight text={u.snippet?.trim() || u.toRef} query={text} />
                  </span>
                  <Meta mono>
                    {u.path}:{u.line}
                  </Meta>
                </PaletteItem>
              ))}
            </Command.Group>
          ) : null}

          {shown("places") ? (
            <Command.Group heading="Go to">
              {AREAS.filter((a) => !("hidden" in a && a.hidden)).map((a, i) => (
                <PaletteItem
                  key={a.id}
                  value={`go ${a.label} ${a.hint}`}
                  icon={a.icon}
                  onSelect={() => run(() => navigate(a.id))}
                >
                  <span className="shrink-0 font-medium text-fg">{a.label}</span>
                  <span className="truncate text-xs">{a.hint}</span>
                  {i < 9 ? (
                    <Meta>
                      <Kbd>{`Mod+${i + 1}`}</Kbd>
                    </Meta>
                  ) : null}
                </PaletteItem>
              ))}
              {(sections ?? [])
                .filter((g) => !g.builtin)
                .map((g) => (
                  <PaletteItem
                    key={`section-${g.id}`}
                    value={`go ${g.name} ${g.description}`}
                    icon={sectionIcon(g.icon)}
                    onSelect={() => run(() => navigate("section", [g.id]))}
                  >
                    <span className="shrink-0 font-medium text-fg">{g.name}</span>
                    <span className="truncate text-xs">{g.description}</span>
                  </PaletteItem>
                ))}
            </Command.Group>
          ) : null}

          {shown("commands") ? (
            <Command.Group heading="Commands">
              {commands
                .filter((c) => !c.needsProject || projectId)
                .map((c) => (
                  <PaletteItem key={c.id} value={c.label} icon={c.icon} onSelect={() => run(c.run)}>
                    <span className="truncate font-medium text-fg">{c.label}</span>
                    {c.shortcut ? (
                      <Meta>
                        <Kbd>{c.shortcut}</Kbd>
                      </Meta>
                    ) : null}
                  </PaletteItem>
                ))}
            </Command.Group>
          ) : null}

          {canAsk ? (
            <Command.Group heading="Ask Agent" forceMount>
              <PaletteItem value={ASK_VALUE} icon={Sparkles} ai forceMount onSelect={ask}>
                <span className="truncate font-medium text-fg">“{text}”</span>
                <span className="shrink-0 text-xs">opens the dock with it</span>
                <Meta>
                  <Kbd>Mod+Enter</Kbd>
                </Meta>
              </PaletteItem>
            </Command.Group>
          ) : null}
        </Command.List>
        <div className="flex h-[34px] items-center gap-3.5 border-t border-line bg-bg px-3.5 text-2xs text-faint">
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> move
          </span>
          <span className="flex items-center gap-1">
            <Kbd>↵</Kbd> open
          </span>
          {canAsk ? (
            <span className="flex items-center gap-1">
              <Kbd>Mod+Enter</Kbd> ask the agent
            </span>
          ) : null}
          <span className="ml-auto flex items-center gap-1">
            Type <Kbd>&gt;</Kbd> for commands only
          </span>
        </div>
      </Command>
    </div>
  );
}

const ASK_VALUE = "__ask_mosim__";

type Scope = "all" | "content" | "code" | "commands" | "places";

/** `project: false` = shown with no game open too. */
const SCOPES: { value: Scope; label: string; project?: false }[] = [
  { value: "all", label: "All", project: false },
  { value: "content", label: "Content" },
  { value: "code", label: "Code" },
  { value: "commands", label: "Commands", project: false },
  { value: "places", label: "Places", project: false },
];

/** The typed words in a result name, in the accent colour. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-semibold text-accent">
        {text.slice(at, at + q.length)}
      </mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** A result's right side: where it lives, a figure, or its shortcut. */
function Meta({ children, mono }: { children: React.ReactNode; mono?: boolean }) {
  return (
    <span
      className={cn(
        "ml-auto flex min-w-0 shrink-0 items-center gap-1.5 pl-2 text-2xs text-faint",
        mono && "max-w-[45%] truncate font-mono",
      )}
    >
      {children}
    </span>
  );
}

function PaletteItem({
  children,
  onSelect,
  value,
  icon: Icon,
  ai,
  forceMount,
}: {
  children: React.ReactNode;
  onSelect: () => void;
  value: string;
  icon: IconType;
  /** Asking the AI: the icon in iris. */
  ai?: boolean;
  forceMount?: boolean;
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      {...(forceMount ? { forceMount } : {})}
      className={cn(
        "group/res flex h-9 cursor-default items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-base text-muted",
        "data-[selected=true]:bg-selected data-[selected=true]:outline data-[selected=true]:-outline-offset-1 data-[selected=true]:outline-accent/20",
      )}
    >
      <span
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-[var(--radius-control)]",
          ai
            ? "bg-iris/15 text-iris"
            : "bg-surface-2 text-muted group-data-[selected=true]/res:text-accent",
        )}
      >
        <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
      </span>
      {children}
    </Command.Item>
  );
}
