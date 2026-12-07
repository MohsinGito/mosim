import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProject } from "@/data/project";
import type { Usage } from "@/generated/Usage";
import { Badge, Button, confirmDelete, Dialog, type MenuItem } from "@/kit";
import { AlertTriangle, Copy, FolderOpen, Trash2 } from "@/kit/icons";

const REVEAL = navigator.userAgent.includes("Mac") ? "Reveal in Finder" : "Show in Explorer";

/** Reveal (desktop app only) and copy-path items for a project-relative file. */
export function fileItems(root: string | undefined, path: string): MenuItem[] {
  const out: MenuItem[] = [];
  if (root && window.mosim) {
    const full = `${root}/${path}`;
    out.push({ label: REVEAL, icon: FolderOpen, onSelect: () => void window.mosim?.reveal(full) });
  }
  out.push({
    label: "Copy path",
    icon: Copy,
    onSelect: () =>
      void navigator.clipboard.writeText(path).then(() => toast.success("Path copied")),
  });
  return out;
}

/**
 * The right-click actions every generated asset shares: reveal its file (desktop app only), copy
 * its path, and delete it. Delete checks the index first: nothing uses it, it asks plainly;
 * something does, a dialog lists those places before it goes. Render `dialog` once.
 */
export function useAssetMenu() {
  const project = useProject();
  const [ask, setAsk] = useState<{ name: string; uses: Usage[]; run: () => Promise<unknown> }>();
  const [busy, setBusy] = useState(false);

  const remove = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run();
      toast.success(`Deleted ${name}`);
    } catch (e) {
      toast.error(`Couldn't delete ${name}`, { description: (e as Error).message });
    }
  };

  const items = ({
    name,
    path,
    refs,
    onDelete,
  }: {
    name: string;
    /** Project-relative file to reveal and copy. */
    path?: string;
    /** Refs whose uses mean deleting breaks something (`art:gem`, `asset:ui/gem.png`). */
    refs: string[];
    onDelete: () => Promise<unknown>;
  }): (MenuItem | "separator")[] => {
    const out: (MenuItem | "separator")[] = path ? fileItems(project?.root, path) : [];
    if (out.length > 0) out.push("separator");
    out.push({
      label: "Delete",
      icon: Trash2,
      danger: true,
      onSelect: async () => {
        if (!project) return;
        const found = await Promise.all(
          refs.map((ref) => rpc("index.uses", { project: project.id, ref }).catch(() => [])),
        );
        const uses = found.flat();
        if (uses.length === 0) {
          if (await confirmDelete({ title: `Delete ${name}?` })) await remove(name, onDelete);
        } else setAsk({ name, uses, run: onDelete });
      },
    });
    return out;
  };

  const close = () => !busy && setAsk(undefined);
  const dialog = (
    <Dialog
      open={ask !== undefined}
      onOpenChange={(o) => !o && close()}
      title={`Delete ${ask?.name ?? ""}?`}
      description="It's in use. This can't be undone."
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="danger"
            icon={Trash2}
            disabled={busy}
            onClick={async () => {
              if (!ask) return;
              setBusy(true);
              await remove(ask.name, ask.run);
              setBusy(false);
              setAsk(undefined);
            }}
          >
            Delete anyway
          </Button>
        </>
      }
    >
      <div className="grid gap-3 px-4 py-3">
        <div className="flex items-start gap-2 text-sm text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>
            {ask?.uses.length === 1 ? "This place uses" : "These places use"} it and will show a
            missing file:
          </span>
        </div>
        <ul className="grid gap-1">
          {ask?.uses.map((u, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: one file may use it twice
              key={`${u.path}:${u.line}:${i}`}
              className="flex items-center gap-2 rounded-[var(--radius-control)] px-1.5 py-1 hover:bg-surface-2"
            >
              <Badge tone={u.source === "code" ? "info" : "neutral"}>{u.source}</Badge>
              <span className="truncate font-mono text-xs text-fg" title={u.path}>
                {u.fromRef ?? u.path}
                {u.line && !u.fromRef ? `:${u.line}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );

  return { items, dialog };
}
