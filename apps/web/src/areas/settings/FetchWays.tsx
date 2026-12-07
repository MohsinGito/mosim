import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useRpc } from "@/data/queries";
import type { WayInfo } from "@/generated/WayInfo";
import { Badge, Button, Card, Skeleton } from "@/kit";
import { ShieldCheck } from "@/kit/icons";
import { Group } from "./common";

/** `5 min ago`, `3 h ago`, `2 days ago`. */
function ago(ms: number): string {
  const mins = Math.max(0, (Date.now() - ms) / 60_000);
  if (mins < 90) return `${Math.round(mins)} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} days ago`;
}

/** What the way's last run here says, and how it looks. */
function health(w: WayInfo): { text: string; tone: "ok" | "bad" | "warn" | "neutral" } {
  const h = w.health;
  if (h.error && h.failed !== undefined) {
    const broken = h.error.kind === "broken";
    const why =
      "why" in h.error ? h.error.why : h.error.kind === "toolMissing" ? h.error.tool : h.error.kind;
    return { text: `${ago(h.failed)}: ${why}`, tone: broken ? "bad" : "warn" };
  }
  if (h.ok !== undefined) return { text: `worked ${ago(h.ok)}`, tone: "ok" };
  return { text: "not run yet", tone: "neutral" };
}

/**
 * The ways Fetch gets a game's app (doc 21), in the order it tries them: each one's tool, what it
 * needs from the user and how it did lately. Check runs a cheap probe of each (no download).
 */
export function FetchWays() {
  const ways = useRpc("fetch.ways", {});
  const [checked, setChecked] = useState<WayInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const list = checked ?? ways.data;
  const check = async () => {
    setBusy(true);
    try {
      setChecked(await rpc("fetch.check", {}));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group
      title="Getting an app"
      description="The ways Mosim gets a game's app from a link, in the order it tries them. A way that broke is skipped for an hour."
      actions={
        <Button size="sm" icon={ShieldCheck} loading={busy} onClick={() => void check()}>
          Check
        </Button>
      }
    >
      {list ? (
        <Card className="overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-bg-2 text-left text-xs text-faint">
              <tr>
                <th className="px-3 py-2 font-medium">Way</th>
                <th className="px-3 py-2 font-medium">Tool</th>
                <th className="px-3 py-2 font-medium">Needs</th>
                <th className="px-3 py-2 font-medium">Lately</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.map((w) => {
                const h = health(w);
                return (
                  <tr key={w.id}>
                    <td className="px-3 py-2 align-top">
                      <span className="block text-fg">{w.label}</span>
                      <span className="font-mono text-2xs text-faint">
                        {w.id} · {w.platform ?? "any"}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top">
                      {w.tools.length === 0 ? (
                        <span className="text-faint">none</span>
                      ) : (
                        w.tools.map((t) => (
                          <Badge key={t.id} tone={t.installed ? "ok" : "warn"}>
                            {t.id}
                            {t.installed ? "" : " missing"}
                          </Badge>
                        ))
                      )}
                    </td>
                    <td className="px-3 py-2 align-top text-muted">
                      {w.ask ?? <span className="text-ok">{w.need} ✓</span>}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <Badge tone={h.tone}>{h.text}</Badge>
                      {w.checked ? (
                        <span className="mt-1 block text-xs text-faint">check: {w.checked}</span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ) : (
        <Skeleton lines={4} />
      )}
    </Group>
  );
}
