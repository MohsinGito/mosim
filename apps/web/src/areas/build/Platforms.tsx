import { useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { BuildState } from "@/generated/BuildState";
import type { PlatformId } from "@/generated/PlatformId";
import type { PlatformInfo } from "@/generated/PlatformInfo";
import { Badge, Button, Card, Dialog, Dot, IconButton, Menu, type MenuItem } from "@/kit";
import {
  GlobeIcon,
  type IconType,
  MonitorIcon,
  MoreHorizontal,
  Plus,
  Smartphone,
  Trash2,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { draftKey, useBuildPrefs } from "@/stores/build";
import { type PlatformTab, platformTabs, railStatus, targetLabel } from "./model";

export const PLATFORM_ICON: Record<PlatformId, IconType> = {
  web: GlobeIcon,
  android: Smartphone,
  ios: Smartphone,
  macos: MonitorIcon,
  windows: MonitorIcon,
  linux: MonitorIcon,
};

/**
 * Build's left rail (like Unity's Build Settings): every platform the game has, with what it needs
 * in plain words, its targets under it when it ships to more than one place, and the platforms
 * not added yet, one click away. Picking a platform switches to it.
 */
export function PlatformRail({
  state,
  platform,
  current,
  onPlatform,
  onTarget,
  onCreated,
}: {
  state: BuildState;
  platform: PlatformId | undefined;
  current: string | undefined;
  onPlatform: (p: PlatformId) => void;
  onTarget: (id: string) => void;
  onCreated: (id: string) => void;
}) {
  const tabs = platformTabs(state);
  const fresh = state.platforms.filter((p) => !tabs.some((t) => t.id === p.id));
  const { create, busy } = useCreateTarget(onCreated);
  const [removing, setRemoving] = useState<PlatformTab | null>(null);
  const running = state.running?.target;

  return (
    <div className="@container scroll-thin flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
      <RailHeading>Your platforms</RailHeading>
      {tabs.map((tab) => {
        const info = state.platforms.find((p) => p.id === tab.id);
        const selected = tab.id === platform;
        const status = railStatus(tab.targets, running);
        const many = tab.targets.length > 1;
        // Another target starts like the first; where it ships is one of its Options.
        const adds: MenuItem[] = info?.available
          ? [
              {
                label: `Add another ${tab.label} target`,
                icon: Plus,
                onSelect: () => void create(info, info.stores[0]?.id ?? ""),
              },
            ]
          : [];
        const items: (MenuItem | "separator")[] = [
          ...adds,
          ...(adds.length ? ["separator" as const] : []),
          {
            label: `Remove ${tab.label}`,
            icon: Trash2,
            danger: true,
            disabled: tab.targets.some((t) => t.target.id === running),
            onSelect: () => setRemoving(tab),
          },
        ];
        return (
          <div key={tab.id} className="grid gap-0.5">
            <RailRow
              icon={PLATFORM_ICON[tab.id]}
              label={tab.label}
              status={status}
              selected={selected && !many}
              active={selected}
              onClick={() => onPlatform(tab.id)}
              menu={
                <Menu
                  items={items}
                  trigger={
                    <IconButton icon={MoreHorizontal} label={`${tab.label} actions`} size="sm" />
                  }
                />
              }
            />
            {many
              ? tab.targets.map((t) => {
                  const label = targetLabel(t.target).replace(`${tab.label} · `, "");
                  // Two targets shipping to the same place are told apart by id.
                  const twin = tab.targets.some(
                    (o) => o !== t && targetLabel(o.target) === targetLabel(t.target),
                  );
                  const building = t.target.id === running;
                  const shown = twin ? `${label} · ${t.target.id}` : label;
                  return (
                    <button
                      key={t.target.id}
                      type="button"
                      onClick={() => onTarget(t.target.id)}
                      title={t.target.id}
                      {...dragRef(`file:.mosim/build/targets/${t.target.id}.target.json`, shown)}
                      className={cn(
                        "flex h-7 items-center gap-2 rounded-[var(--radius-control)] pr-2 pl-9 text-left text-sm text-muted hover:bg-surface-3 hover:text-fg @max-[150px]:pl-3",
                        t.target.id === current && "bg-selected hover:bg-selected-2 text-fg",
                      )}
                    >
                      <Dot tone={building ? "iris" : t.readyOk ? "ok" : "bad"} live={building} />
                      <span className="truncate @max-[150px]:hidden">{shown}</span>
                    </button>
                  );
                })
              : null}
          </div>
        );
      })}
      {fresh.length > 0 ? (
        <>
          <RailHeading className="mt-4 @max-[150px]:mx-2 @max-[150px]:mt-3 @max-[150px]:mb-2 @max-[150px]:block @max-[150px]:h-px @max-[150px]:overflow-hidden @max-[150px]:bg-line @max-[150px]:p-0 @max-[150px]:text-transparent">
            Add
          </RailHeading>
          {fresh.map((p) => (
            <AddRow key={p.id} info={p} busy={busy} onCreate={(s) => void create(p, s)} />
          ))}
        </>
      ) : null}
      <Broken state={state} />
      <RemovePlatform tab={removing} onClose={() => setRemoving(null)} />
    </div>
  );
}

function RailHeading({ children, className }: { children: string; className?: string }) {
  return (
    <div
      className={cn(
        "px-2 pt-1 pb-1.5 text-2xs font-medium tracking-wide text-faint uppercase @max-[150px]:hidden",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A platform: icon, name and status; narrow, only the icon with a status dot. */
function RailRow({
  icon: Icon,
  label,
  status,
  selected,
  active,
  onClick,
  menu,
}: {
  icon: IconType;
  label: string;
  status: ReturnType<typeof railStatus>;
  /** The row is the thing shown (a platform with one target). */
  selected: boolean;
  /** The platform switched to. */
  active: boolean;
  onClick: () => void;
  menu: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "group relative flex items-center rounded-[var(--radius-control)] hover:bg-surface-3",
        selected && "bg-selected hover:bg-selected-2",
      )}
    >
      <button
        type="button"
        onClick={onClick}
        title={`${label} · ${status.word}`}
        className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left"
      >
        <span
          className={cn(
            "relative grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)]",
            active
              ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-accent"
              : "bg-surface-2 text-muted",
          )}
        >
          <Icon className="size-4" />
          <Dot
            tone={status.tone}
            live={status.live ?? false}
            className="absolute -right-0.5 -bottom-0.5 ring-2 ring-surface"
          />
        </span>
        <span className="grid min-w-0 flex-1 @max-[150px]:hidden">
          <span className={cn("truncate text-sm", active ? "font-medium text-fg" : "text-muted")}>
            {label}
          </span>
          <span
            className={cn("truncate text-xs", status.tone === "bad" ? "text-bad" : "text-faint")}
          >
            {status.word}
          </span>
        </span>
      </button>
      <span className="pr-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100 @max-[150px]:hidden">
        {menu}
      </span>
    </div>
  );
}

/** A platform not added yet: one click adds it. Where it ships is one of its Options after. */
function AddRow({
  info,
  busy,
  onCreate,
}: {
  info: PlatformInfo;
  busy: string | null;
  onCreate: (store: string) => void;
}) {
  const Icon = PLATFORM_ICON[info.id];
  return (
    <button
      type="button"
      disabled={!info.available || busy !== null}
      title={info.needs}
      onClick={() => onCreate(info.stores[0]?.id ?? "")}
      className="flex w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-sm text-faint hover:bg-surface-3 hover:text-fg disabled:pointer-events-none disabled:opacity-50"
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)] border border-dashed border-line-2">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate @max-[150px]:hidden">{info.label}</span>
      {info.available ? (
        <Plus className="size-3.5 shrink-0 @max-[150px]:hidden" />
      ) : (
        <Badge>later</Badge>
      )}
    </button>
  );
}

/** Target files that don't parse: the schema check says why; the fix is the file. */
function Broken({ state }: { state: BuildState }) {
  if (state.broken.length === 0) return null;
  return (
    <div className="mt-3 grid gap-1 px-2 @max-[150px]:hidden">
      {state.broken.map((b) => (
        <div key={b.file} className="text-xs text-warn" title={b.error}>
          <span className="font-mono">{b.file}</span> can't be read: {b.error}
        </div>
      ))}
    </div>
  );
}

/** Removing a platform deletes its targets (asks first; past builds stay on disk). */
function RemovePlatform({ tab, onClose }: { tab: PlatformTab | null; onClose: () => void }) {
  const projectId = useProjectId();
  const keep = useBuildPrefs((s) => s.setDraft);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (!projectId || !tab) return;
    setBusy(true);
    try {
      for (const t of tab.targets) {
        await rpc("build.target.delete", { project: projectId, target: t.target.id });
        keep(draftKey(projectId, t.target.id), null);
      }
      toast.success(`Removed ${tab.label}`);
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const count = tab?.targets.length ?? 0;
  return (
    <Dialog
      open={tab !== null}
      onOpenChange={(o) => !o && onClose()}
      title={`Remove ${tab?.label ?? ""}?`}
      description={`Deletes ${count > 1 ? `all ${count} targets` : "the target"} and their settings. Past builds stay on disk.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="danger" icon={Trash2} loading={busy} onClick={() => void remove()}>
            Remove
          </Button>
        </>
      }
    >
      <span />
    </Dialog>
  );
}

/** Adds a target for a platform (and a store), then hands its id on. */
function useCreateTarget(onCreated: (id: string) => void) {
  const projectId = useProjectId();
  const [busy, setBusy] = useState<string | null>(null);
  const create = async (p: PlatformInfo, store: string) => {
    if (!projectId) return;
    setBusy(p.id);
    try {
      const target = await rpc("build.target.create", {
        project: projectId,
        platform: p.id,
        ...(store ? { store } : {}),
      });
      toast.success(`Added ${targetLabel(target)}`);
      onCreated(target.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return { create, busy };
}

/** One tile per platform, each saying what it needs before the user commits. */
export function PlatformTiles({
  platforms,
  onCreated,
}: {
  platforms: PlatformInfo[];
  onCreated: (id: string) => void;
}) {
  const { create, busy } = useCreateTarget(onCreated);
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
      {platforms.map((p) => {
        const Icon = PLATFORM_ICON[p.id];
        return (
          <Card key={p.id} className={cn("grid gap-2 p-3", !p.available && "opacity-60")}>
            <div className="flex items-center gap-2">
              <Icon className="size-4 text-muted" />
              <span className="font-semibold">{p.label}</span>
              {p.available ? null : <Badge>later</Badge>}
            </div>
            <p className="min-h-10 text-xs text-muted">{p.needs}</p>
            <Button
              size="sm"
              variant={p.available ? "primary" : "default"}
              disabled={!p.available || busy !== null}
              loading={busy === p.id}
              icon={Plus}
              onClick={() => void create(p, p.stores[0]?.id ?? "")}
            >
              {p.available ? `Add ${p.label}` : "Not yet"}
            </Button>
          </Card>
        );
      })}
    </div>
  );
}
