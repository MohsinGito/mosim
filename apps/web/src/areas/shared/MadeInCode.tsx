import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useChecks } from "@/data/project";
import { useDock } from "@/dock/store";
import { Badge, Button } from "@/kit";
import { ChevronDown, ChevronRight, Code2 } from "@/kit/icons";
import { plural } from "@/lib/utils";
import { useApp } from "@/stores/app";

/**
 * What the game's code makes straight through the engine (particles, sounds, sprite clips) that
 * this area should own: the Refs check's `outside.<section>` findings. Nothing when there are none.
 * "Move into Mosim" puts the ask in the dock.
 */
export function MadeInCode({
  code,
  noun,
  ask,
}: {
  /** The check code (`outside.feel`). */
  code: string;
  /** What this area calls them ("moments"). */
  noun: string;
  /** The dock ask, given the `path:line` list. */
  ask: (places: string) => string;
}) {
  const checks = useChecks();
  const [open, setOpen] = useState(false);
  const toggleDock = useApp((s) => s.toggleDock);
  const setDraft = useDock((s) => s.setDraft);
  const found = useMemo(
    () => (checks?.reports ?? []).flatMap((r) => r.issues).filter((i) => i.code === code),
    [checks?.reports, code],
  );
  if (found.length === 0) return null;
  const place = (i: (typeof found)[number]) => `${i.path ?? "?"}${i.line ? `:${i.line}` : ""}`;
  return (
    <div className="border-b border-line bg-surface">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 items-center gap-2 text-left text-sm text-fg hover:text-accent-2"
        >
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          <Code2 className="size-3.5 text-faint" />
          <span className="truncate">
            {plural(found.length, "place")} in code make {noun} you can't see or tweak here
          </span>
          <Badge tone="warn">made in code</Badge>
        </button>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto text-iris-2"
          onClick={() => {
            setDraft(ask(found.map(place).join(", ")));
            toggleDock(true);
            requestAnimationFrame(() => document.getElementById("dock-input")?.focus());
            toast.message("The ask is in the dock", { description: "Check it and press Enter." });
          }}
        >
          Move into Mosim
        </Button>
      </div>
      {open ? (
        <ul className="grid max-h-48 gap-0.5 overflow-auto px-3 pb-2">
          {found.map((i) => (
            <li key={place(i)} className="grid gap-0.5 rounded-[var(--radius-control)] px-1.5 py-1">
              <span className="truncate font-mono text-xs text-fg" title={i.path ?? undefined}>
                {place(i)}
              </span>
              <span className="truncate text-2xs text-faint">{i.message}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
