import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { useRpc } from "@/data/queries";
import type { Device } from "@/generated/Device";
import {
  Button,
  EmptyState,
  IconButton,
  Input,
  Menu,
  PanelHead,
  Popover,
  SearchInput,
  Spinner,
} from "@/kit";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Eye,
  EyeOff,
  MonitorIcon as Monitor,
  MoreHorizontal,
  Plus,
  Smartphone,
  Trash2,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { MAX_SHOWN, useDeviceList, useDevicesView } from "./store";

const KINDS: { kind: Device["kind"]; label: string }[] = [
  { kind: "phone", label: "Phones" },
  { kind: "tablet", label: "Tablets" },
  { kind: "desktop", label: "Desktop" },
];

/**
 * Play › Devices (left side): Add device on top (presets or a custom size), then a card per
 * device the game is checked on (show, hide, order, remove).
 */
export function DevicesPanel({ tabs }: { tabs: ReactNode }) {
  const { devices, ids, save } = useDeviceList();
  const v = useDevicesView();
  const shownCount = devices.filter((d) => !v.hidden.includes(d.id)).length;

  const add = (id: string, name: string) => {
    if (ids.includes(id)) return;
    if (shownCount >= MAX_SHOWN) {
      v.set({ hidden: [...v.hidden, id] });
      toast.info(`${name} added. Up to ${MAX_SHOWN} play at once, so it's hidden for now.`);
    }
    void save([...ids, id]);
  };
  const show = (id: string) => {
    if (v.hidden.includes(id) && shownCount >= MAX_SHOWN) {
      toast.info(`Up to ${MAX_SHOWN} devices play at once. Hide one first.`);
      return;
    }
    v.toggle("hidden", id);
  };
  const move = (i: number, by: number) => {
    const next = [...ids];
    const [d] = next.splice(i, 1);
    if (d === undefined) return;
    next.splice(Math.max(0, Math.min(next.length, i + by)), 0, d);
    void save(next);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHead className="pl-1.5">{tabs}</PanelHead>
      <div className="p-2">
        <AddDevice ids={ids} onAdd={add} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {devices.length === 0 ? (
          <EmptyState compact title="No devices yet">
            Add a phone, tablet or your own size to see the game on it.
          </EmptyState>
        ) : (
          <div className="grid gap-1.5 px-2 pb-2">
            {devices.map((d, i) => (
              <DeviceCard
                key={d.id}
                device={d}
                on={!v.hidden.includes(d.id)}
                onShow={() => show(d.id)}
                menu={[
                  {
                    label: "Move up",
                    icon: ArrowUp,
                    disabled: i === 0,
                    onSelect: () => move(i, -1),
                  },
                  {
                    label: "Move down",
                    icon: ArrowDown,
                    disabled: i === devices.length - 1,
                    onSelect: () => move(i, 1),
                  },
                  "separator",
                  {
                    label: "Remove from game",
                    icon: Trash2,
                    danger: true,
                    onSelect: () => void save(ids.filter((x) => x !== d.id)),
                  },
                ]}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** One device the game is checked on: its shape, name, size; click to show or hide it. */
function DeviceCard({
  device,
  on,
  onShow,
  menu,
}: {
  device: Device;
  on: boolean;
  onShow: () => void;
  menu: Parameters<typeof Menu>[0]["items"];
}) {
  const Icon = device.kind === "desktop" ? Monitor : Smartphone;
  // The screen's shape, fitted in the tile.
  const k = 36 / Math.max(device.width, device.height);
  return (
    <div
      className={cn(
        "group flex items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-2 transition-colors duration-[var(--dur-fast)] hover:border-line-2 hover:bg-surface-2",
        !on && "opacity-60",
      )}
    >
      <button
        type="button"
        onClick={onShow}
        title={on ? "Hide from the stage" : "Show on the stage"}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span className="dot-grid grid size-14 shrink-0 place-items-center rounded-[var(--radius-control)] border border-line bg-bg">
          <span
            className={cn(
              "rounded-[3px] border-2",
              on ? "border-accent bg-accent/15" : "border-line-2",
            )}
            style={{ width: device.width * k, height: device.height * k }}
          />
        </span>
        <span className="grid min-w-0 gap-0.5">
          <span className="flex items-center gap-1.5 truncate text-sm font-medium text-fg">
            <Icon aria-hidden className="size-3.5 shrink-0 text-faint" />
            {device.name}
          </span>
          <span className="font-mono text-xs text-faint">
            {device.width}×{device.height} @{device.dpr}x
          </span>
        </span>
      </button>
      <IconButton
        size="sm"
        icon={on ? Eye : EyeOff}
        label={on ? "Hide" : "Show"}
        onClick={onShow}
      />
      <Menu
        trigger={<IconButton size="sm" icon={MoreHorizontal} label={`${device.name} options`} />}
        items={menu}
      />
    </div>
  );
}

/** The Add device dropdown: every preset not in yet, by kind, then a custom size. */
function AddDevice({ ids, onAdd }: { ids: string[]; onAdd: (id: string, name: string) => void }) {
  const presets = useRpc("devices.presets", {});
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [w, setW] = useState("390");
  const [h, setH] = useState("844");
  const [dpr, setDpr] = useState("3");
  const q = query.trim().toLowerCase();
  const available = (presets.data ?? []).filter(
    (d) =>
      !ids.includes(d.id) && (!q || `${d.name} ${d.width}x${d.height}`.toLowerCase().includes(q)),
  );
  const W = Number(w);
  const H = Number(h);
  const R = Number(dpr);
  const customId = `custom-${W}x${H}@${R}`;
  const customOk =
    W >= 100 && H >= 100 && W <= 4000 && H <= 4000 && R >= 0.5 && R <= 5 && !ids.includes(customId);
  const add = (id: string, name: string) => {
    onAdd(id, name);
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      className="w-80 p-1.5"
      trigger={
        <Button variant="outline" icon={Plus} className="w-full justify-center">
          Add device
          <ChevronDown aria-hidden className="size-3 text-faint" />
        </Button>
      }
    >
      <div className="p-1 pb-1.5">
        <SearchInput value={query} onChange={setQuery} placeholder="Find a phone or tablet" />
      </div>
      <div className="max-h-80 overflow-auto">
        {presets.isLoading ? (
          <div className="flex justify-center p-3">
            <Spinner className="text-accent" />
          </div>
        ) : available.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-faint">
            {q ? "Nothing matches. Add your own size below." : "Every preset is in."}
          </p>
        ) : (
          KINDS.map(({ kind, label }) => {
            const list = available.filter((d) => d.kind === kind);
            if (list.length === 0) return null;
            const Icon = kind === "desktop" ? Monitor : Smartphone;
            return (
              <section key={kind} className="grid pb-1">
                <h4 className="px-2 pt-1.5 pb-0.5 text-2xs text-faint">{label}</h4>
                {list.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => add(d.id, d.name)}
                    className="flex h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2 text-left text-sm hover:bg-surface-3"
                  >
                    <Icon aria-hidden className="size-3.5 shrink-0 text-faint" />
                    <span className="flex-1 truncate text-fg">{d.name}</span>
                    <span className="font-mono text-2xs text-faint">
                      {d.width}×{d.height}
                    </span>
                  </button>
                ))}
              </section>
            );
          })
        )}
      </div>
      <div className="mt-1 grid gap-1.5 border-t border-line px-1 pt-2 pb-1">
        <span className="px-1 text-2xs text-faint">Your own size</span>
        <div className="flex items-center gap-1 text-xs text-faint">
          <Input
            mono
            className="w-16"
            value={w}
            onChange={(e) => setW(e.target.value)}
            aria-label="Width"
          />
          ×
          <Input
            mono
            className="w-16"
            value={h}
            onChange={(e) => setH(e.target.value)}
            aria-label="Height"
          />
          @
          <Input
            mono
            className="w-11"
            value={dpr}
            onChange={(e) => setDpr(e.target.value)}
            aria-label="Pixel ratio"
          />
          <Button
            size="sm"
            variant="outline"
            icon={Plus}
            className="ml-auto"
            disabled={!customOk}
            onClick={() => add(customId, `${W}×${H}`)}
          >
            Add
          </Button>
        </div>
      </div>
    </Popover>
  );
}
