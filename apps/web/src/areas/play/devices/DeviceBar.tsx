import type { Device } from "@/generated/Device";
import { IconButton, Segmented } from "@/kit";
import { RefreshCw, RotateCw, ScanLine, ShieldCheck, Smartphone } from "@/kit/icons";
import type { Zoom } from "../GameFrame";
import { useDevicesView } from "./store";

/** Over the Devices stage: turn all, frames, safe area, problems, zoom and reload. */
export function DeviceBar({ shown }: { shown: Device[] }) {
  const v = useDevicesView();
  const allTurned = shown.length > 0 && shown.every((d) => v.turned.includes(d.id));
  return (
    <div className="flex h-11 shrink-0 items-center justify-end gap-1.5 border-b border-line bg-bg px-3">
      <IconButton
        icon={RotateCw}
        label={allTurned ? "All portrait" : "All landscape"}
        active={allTurned}
        disabled={shown.length === 0}
        onClick={() => v.set({ turned: allTurned ? [] : shown.map((d) => d.id) })}
      />
      <IconButton
        icon={Smartphone}
        label="Device frames"
        active={v.frame}
        onClick={() => v.set({ frame: !v.frame })}
      />
      <IconButton
        icon={ShieldCheck}
        label="Safe area"
        active={v.safe}
        onClick={() => v.set({ safe: !v.safe })}
      />
      <IconButton
        icon={ScanLine}
        label="Show problems"
        active={v.lint}
        onClick={() => v.set({ lint: !v.lint })}
      />
      <Segmented<Zoom>
        size="sm"
        label="Zoom"
        value={v.zoom}
        onChange={(zoom) => v.set({ zoom })}
        options={[
          { value: "fit", label: "Fit" },
          { value: "50", label: "50%" },
          { value: "100", label: "100%" },
        ]}
      />
      <IconButton
        icon={RefreshCw}
        label="Reload every device"
        disabled={shown.length === 0}
        onClick={() => v.reload(shown.map((d) => d.id))}
      />
    </div>
  );
}
