import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { type BuildDevice, useDevices } from "@/data/project";
import type { DeviceAction } from "@/generated/DeviceAction";
import type { Pairing } from "@/generated/Pairing";
import type { PlatformId } from "@/generated/PlatformId";
import type { Profile } from "@/generated/Profile";
import {
  Button,
  Card,
  Dialog,
  Dot,
  Field,
  Input,
  Menu,
  type MenuItem,
  Row,
  Spinner,
  Tooltip,
} from "@/kit";
import { ChevronDown, Play, Plus } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useBuildPrefs } from "@/stores/build";
import {
  deviceTone,
  deviceWord,
  PLATFORM_LABEL,
  pickRunDevice,
  runGroups,
  sortDevices,
  usable,
} from "./model";

/** Runs one Device page button and toasts what happened. Resolves the result, or `null`. */
export async function deviceAction(
  device: string,
  action: DeviceAction,
  scope?: { project: string; target: string; build?: string },
) {
  try {
    const r = await rpc("device.action", { device, action, ...scope });
    if (r.file) toast.success(r.message, { description: r.file });
    else toast.success(r.message);
    return r;
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}

/** The left pane's Devices: the target's platform first, the others dimmed. */
export function DeviceList({
  platform,
  selected,
  onSelect,
}: {
  platform: PlatformId | undefined;
  selected: string | undefined;
  onSelect: (id: string) => void;
}) {
  const state = useDevices();
  const [pairing, setPairing] = useState(false);
  const list = sortDevices(state?.devices ?? [], platform);
  const phones = list.filter((d) => d.device.kind !== "browser");
  return (
    <>
      <div className="flex items-center px-2 pt-4 pb-1.5 text-2xs font-medium tracking-wide text-faint uppercase">
        Devices
        {state && !state.ready ? <Spinner className="ml-auto" /> : null}
      </div>
      {list.map(({ device: d, fits }) => (
        <Tooltip key={d.id} content={d.hint ?? `${d.name} · ${deviceWord(d)}`} side="right">
          <span className="block">
            <Row
              selected={d.id === selected}
              onClick={() => onSelect(d.id)}
              className={cn("h-auto py-1", !fits && "opacity-50")}
            >
              <Dot tone={deviceTone(d)} live={d.state === "booting"} className="shrink-0" />
              <span className="grid min-w-0 flex-1">
                <span className="truncate text-fg">{d.name}</span>
                <span className={cn("truncate text-xs", d.hint ? "text-warn" : "text-faint")}>
                  {d.os ? `${d.os} · ` : ""}
                  {deviceWord(d)}
                </span>
              </span>
            </Row>
          </span>
        </Tooltip>
      ))}
      {state?.ready && phones.length === 0 ? (
        <p className="px-2 py-1 text-xs text-faint">
          No phone yet. Plug one in with USB debugging on, pair one over Wi-Fi, or install the
          emulator in Setup.
        </p>
      ) : null}
      <Row onClick={() => setPairing(true)} className="text-xs">
        <Plus className="size-3.5" />
        Pair / add
      </Row>
      <PairDialog open={pairing} onClose={() => setPairing(false)} />
    </>
  );
}

/** Wi-Fi pairing: a QR code to scan, a pairing code, or an address of a phone already paired. */
function PairDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const live = useDevices()?.pairing;
  const [qr, setQr] = useState<Pairing | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [host, setHost] = useState("");
  const [code, setCode] = useState("");
  const [connect, setConnect] = useState("");
  const [addr, setAddr] = useState("");
  const [busy, setBusy] = useState<"pair" | "connect" | null>(null);

  useEffect(() => {
    if (!open) return;
    setQr(null);
    setQrError(null);
    rpc("device.pair.qr", {})
      .then(setQr)
      .catch((e: Error) => setQrError(e.message));
  }, [open]);

  const close = () => {
    void rpc("device.pair.close", {}).catch(() => undefined);
    onClose();
  };
  const pairing = live ?? qr;
  useEffect(() => {
    if (open && live?.status === "paired") toast.success(live.message || "Paired");
  }, [open, live?.status, live?.message]);

  const pair = async () => {
    setBusy("pair");
    try {
      await rpc("device.pair", {
        host: host.trim(),
        code: code.trim(),
        ...(connect.trim() ? { connect: connect.trim() } : {}),
      });
      toast.success("Paired");
      close();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const connectTo = async () => {
    setBusy("connect");
    try {
      await rpc("device.connect", { addr: addr.trim() });
      toast.success(`Connected to ${addr.trim()}`);
      close();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title="Pair a phone over Wi-Fi"
      description="On the phone: Settings › Developer options › Wireless debugging. The phone and this computer must be on the same network."
      className="w-[min(640px,92vw)]"
    >
      <div className="grid gap-4 p-4">
        <Card className="flex items-center gap-4 p-3">
          <div className="grid size-40 shrink-0 place-items-center rounded-[var(--radius-small)] bg-white p-2">
            {pairing?.svg ? (
              <img
                alt="Pairing QR code"
                className="size-full"
                src={`data:image/svg+xml;utf8,${encodeURIComponent(pairing.svg)}`}
              />
            ) : qrError ? null : (
              <Spinner />
            )}
          </div>
          <div className="grid gap-1 text-sm">
            <span className="font-medium">Pair device with QR code</span>
            <span className="text-muted">Scan this from Wireless debugging on the phone.</span>
            {qrError ? <span className="text-bad">{qrError}</span> : null}
            {pairing ? (
              <span
                className={cn(
                  "flex items-center gap-1.5",
                  pairing.status === "paired"
                    ? "text-ok"
                    : pairing.status === "failed"
                      ? "text-bad"
                      : "text-faint",
                )}
              >
                {pairing.status === "waiting" ? <Spinner /> : null}
                {pairing.message || pairing.status}
              </span>
            ) : null}
          </div>
        </Card>
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void pair();
          }}
        >
          <span className="text-sm font-medium">Pair with code</span>
          <div className="grid grid-cols-[1fr_120px] gap-2">
            <Field label="IP address and port">
              <Input
                mono
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="192.168.1.20:37099"
              />
            </Field>
            <Field label="Pairing code">
              <Input
                mono
                value={code}
                inputMode="numeric"
                maxLength={6}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                placeholder="123456"
              />
            </Field>
          </div>
          <Field
            label="Connect address (optional)"
            hint="The address under Wireless debugging, for phones that don't connect by themselves."
          >
            <Input
              mono
              value={connect}
              onChange={(e) => setConnect(e.target.value)}
              placeholder="192.168.1.20:41235"
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            className="justify-self-end"
            loading={busy === "pair"}
            disabled={!host.trim() || code.length !== 6 || busy !== null}
          >
            Pair
          </Button>
        </form>
        <form
          className="grid gap-2 border-t border-line pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            void connectTo();
          }}
        >
          <span className="text-sm font-medium">Already paired: connect by address</span>
          <div className="flex gap-2">
            <Input
              mono
              value={addr}
              onChange={(e) => setAddr(e.target.value)}
              placeholder="192.168.1.20:41235"
            />
            <Button
              type="submit"
              loading={busy === "connect"}
              disabled={!addr.trim() || busy !== null}
            >
              Connect
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}

/**
 * "▶ Run on <device> ▾": builds, installs and launches on a phone, an emulator or simulator (booting
 * one that is off) or this computer; web opens the game in a browser. Remembers the last device per
 * platform.
 */
export function RunButton({
  project,
  target,
  platform,
  profile,
  disabled,
  disabledWhy,
  onRan,
}: {
  project: string | null;
  target: string;
  platform: PlatformId;
  profile: Profile;
  /** Builds can't start (not ready, another build running); browsers don't build. */
  disabled: boolean;
  disabledWhy: string | undefined;
  onRan: (device: string, build?: string) => void;
}) {
  const devices = useDevices()?.devices ?? [];
  const last = useBuildPrefs((s) => s.lastDevice[platform]);
  const setLast = useBuildPrefs((s) => s.setLastDevice);
  const [busy, setBusy] = useState(false);
  const groups = runGroups(devices, platform);
  const chosen = pickRunDevice(groups, last);

  const run = async (d: BuildDevice) => {
    if (!project) return;
    setLast(platform, d.id);
    setBusy(true);
    try {
      if (d.kind === "browser") {
        const r = await deviceAction(d.id, "launch", { project, target });
        if (r) onRan(d.id);
      } else {
        const record = await rpc("build.run", { project, target, profile, device: d.id });
        onRan(d.id, record.id);
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const blocked = (d: BuildDevice) => d.kind !== "browser" && disabled;

  const items: (MenuItem | "separator")[] = groups.flatMap((g, i) => [
    ...(i > 0 ? ["separator" as const] : []),
    { id: `group:${g.label}`, label: g.label, disabled: true, onSelect: () => undefined },
    ...g.devices.map(
      (d): MenuItem => ({
        id: d.id,
        label: `${d.name} · ${deviceWord(d)}`,
        disabled: !usable(d) || blocked(d),
        onSelect: () => void run(d),
      }),
    ),
  ]);

  if (groups.length === 0) {
    return (
      <Button
        icon={Play}
        disabled
        title={
          platform === "web"
            ? "No browser found on this machine"
            : platform === "ios"
              ? "Plug in an iPhone (Developer Mode on), or install the iOS Simulator in Setup"
              : platform === "android"
                ? "Plug in a phone with USB debugging, pair one, or install the emulator in Setup"
                : `${PLATFORM_LABEL[platform]} apps run on a ${PLATFORM_LABEL[platform]} computer`
        }
      >
        Run
      </Button>
    );
  }
  return (
    <span className="inline-flex">
      <Button
        icon={Play}
        loading={busy}
        disabled={!chosen || blocked(chosen)}
        title={chosen && blocked(chosen) ? disabledWhy : chosen?.hint}
        className="rounded-r-none"
        onClick={() => chosen && void run(chosen)}
      >
        {chosen ? `Run on ${chosen.name}` : "Run"}
      </Button>
      <Menu
        align="start"
        items={items}
        trigger={
          <Button aria-label="Choose a device" className="-ml-px rounded-l-none px-1.5">
            <ChevronDown />
          </Button>
        }
      />
    </span>
  );
}
