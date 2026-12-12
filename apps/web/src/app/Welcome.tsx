import { useState } from "react";
import { rpc, useSocketStatus } from "@/data/core";
import { useProjects } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { RecentProject } from "@/generated/RecentProject";
import { Button, confirmDelete, Dot, formatShortcut, SearchInput, Spinner } from "@/kit";
import { Folder, FolderOpen, Plus, X } from "@/kit/icons";
import { ago, cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useKeymap } from "@/stores/keymap";
import { useOpenProject } from "./projectActions";
import { Logo } from "./TitleBar";

/**
 * No project open (doc 28 · R4): one quiet centered column — the two ways in, a compact list of
 * recent games, and a single line saying which agent tools are ready.
 */
export function Welcome() {
  const projects = useProjects();
  const setOpenDialog = useApp((s) => s.setOpenProjectDialog);
  const openCombo = useKeymap((s) => s.bindings.open);
  const info = useRpc("app.info", {});
  const recent = projects?.recent ?? [];
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const shown = q
    ? recent.filter((r) => r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q))
    : recent;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="mx-auto grid w-full max-w-[640px] gap-8 px-8 pt-[12vh] pb-10">
        <div className="flex items-center gap-3">
          <Logo size={32} />
          <div className="grid">
            <span className="text-lg font-semibold text-fg">Mosim</span>
            {info.data ? (
              <span className="font-mono text-2xs text-faint">v{info.data.version}</span>
            ) : null}
          </div>
          <div className="ml-auto flex gap-2">
            <Button icon={Plus} onClick={() => setOpenDialog(true)}>
              New game
            </Button>
            <Button
              variant="primary"
              icon={FolderOpen}
              kbd={formatShortcut(openCombo)}
              onClick={() => setOpenDialog(true)}
            >
              Open game
            </Button>
          </div>
        </div>

        <section className="grid gap-2">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-muted">Recent</span>
            {recent.length > 6 ? (
              <SearchInput
                value={filter}
                onChange={setFilter}
                placeholder="Find a game"
                className="ml-auto w-52"
              />
            ) : null}
          </div>
          {recent.length === 0 ? (
            <p className="rounded-[var(--radius-card)] border border-line px-4 py-8 text-center text-sm text-faint">
              Games you open show up here.
            </p>
          ) : (
            <div className="grid overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface">
              {shown.map((r) => (
                <RecentRow key={r.path} project={r} />
              ))}
              {shown.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-faint">No games match.</p>
              ) : null}
            </div>
          )}
        </section>

        <AgentsLine />
      </div>
    </div>
  );
}

function RecentRow({ project: r }: { project: RecentProject }) {
  const openProject = useOpenProject();
  const opening = useApp((s) => s.opening);
  return (
    <div
      className={cn(
        "group relative border-b border-line last:border-b-0",
        !r.exists && "opacity-55",
      )}
    >
      <button
        type="button"
        disabled={!r.exists || opening !== null}
        aria-busy={opening === r.path}
        onClick={() => void openProject(r.path)}
        className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2 disabled:hover:bg-transparent"
      >
        <Folder className="size-4 shrink-0 text-faint" aria-hidden />
        <div className="grid min-w-0 flex-1">
          <span className="truncate text-base font-medium text-fg">{r.name}</span>
          <span className="truncate text-xs text-faint" title={r.path}>
            {shortPath(r.path)}
          </span>
        </div>
        <span className="shrink-0 text-xs text-faint group-hover:invisible">
          {opening === r.path ? (
            <span className="inline-flex items-center gap-1.5 text-accent">
              <Spinner /> Opening…
            </span>
          ) : r.exists ? (
            `${engineLabel(r.engine)} · ${ago(r.openedAt)}`
          ) : (
            <span className="text-bad">Folder missing</span>
          )}
        </span>
      </button>
      <button
        type="button"
        aria-label={`Remove ${r.name} from recent`}
        onClick={async () => {
          const yes = await confirmDelete({
            title: `Remove ${r.name} from recent?`,
            description: "The game's folder stays on your computer.",
            action: "Remove",
          });
          if (yes) void rpc("projects.forget", { path: r.path });
        }}
        className="absolute top-1/2 right-3 grid size-6 -translate-y-1/2 place-items-center rounded-[var(--radius-control)] text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:bg-surface-3 hover:text-fg focus-visible:opacity-100"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** One quiet line: Mosim core and the two agents picked in Settings (coding, art). */
function AgentsLine() {
  const status = useSocketStatus();
  const harnesses = useRpc("harness.list", {}).data ?? [];
  const settings = useRpc("settings.get", {}).data;
  const chosen = { coding: settings?.agents.coding, art: settings?.media.image.agent };
  const picked = (["coding", "art"] as const).flatMap((role) => {
    const h =
      harnesses.find((x) => x.id === chosen[role] && x.roles.includes(role)) ??
      harnesses.find((x) => x.roles.includes(role));
    return h ? [{ role, h }] : [];
  });
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-faint">
      <span className="inline-flex items-center gap-1.5">
        <Dot tone={status === "open" ? "ok" : "warn"} />
        {status === "open" ? "Mosim core" : "Mosim core connecting…"}
      </span>
      {picked.map(({ role, h }) => (
        <span
          key={role}
          className="inline-flex items-center gap-1.5"
          title={h.available ? (h.login ? `Signed in · ${h.login}` : "Found") : "Not found"}
        >
          <Dot tone={h.available ? "ok" : "neutral"} />
          {role === "coding" ? "Coding" : "Art"}: {h.label}
        </span>
      ))}
    </div>
  );
}

/** `/Users/name/…` → `~/…`, so the list shows the part that matters. */
function shortPath(path: string): string {
  return path.replace(/^\/(Users|home)\/[^/]+/, "~");
}

function engineLabel(engine: string): string {
  return engine === "phaser" ? "Phaser" : engine === "three" ? "Three.js" : "Other engine";
}
