import { useState } from "react";
import { toast } from "sonner";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { Badge, Button, Dialog, Skeleton } from "@/kit";
import { AlertTriangle, Trash2 } from "@/kit/icons";

/**
 * Confirms deleting a character, or one of its moves when `move` is set. When the game is wired
 * to it (registered, or an actor/scene uses it or plays the move) it warns and lists the places
 * that break before letting the delete go ahead.
 */
export function DeleteDialog({
  id,
  move,
  open,
  onClose,
  onDelete,
}: {
  id: string;
  move?: string;
  open: boolean;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const project = useProjectId();
  const usage = useRpc(
    "character.usage",
    open && project ? { project, id, ...(move ? { move } : {}) } : null,
    { staleTime: 0 },
  );
  const [busy, setBusy] = useState(false);
  const what = move ? `move ${move}` : id;
  const usages = usage.data?.usages ?? [];
  // A registered character's moves are in the game's copy, so code may play any of them.
  const wired = Boolean(usage.data?.registered) || usages.length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
      title={`Delete ${what}?`}
      description={
        move
          ? "Removes the move file. This can't be undone."
          : "Removes its body, moves and part images. This can't be undone."
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="danger"
            icon={Trash2}
            disabled={busy || usage.isLoading}
            onClick={async () => {
              setBusy(true);
              try {
                await onDelete();
                toast.success(`Deleted ${what}`);
                onClose();
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {wired ? "Delete anyway" : "Delete"}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 px-4 py-3">
        {usage.isLoading ? (
          <Skeleton lines={2} className="p-0" />
        ) : wired ? (
          <>
            <div className="flex items-start gap-2 text-sm text-warn">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                {id} is wired into the game.
                {usage.data?.registered
                  ? move
                    ? " The game loads its moves, so code that plays this move breaks."
                    : " Deleting it takes it out of the game too."
                  : ""}
                {usages.length > 0
                  ? ` ${usages.length === 1 ? "This place" : "These places"} ${move ? "play" : "use"} it and will show a missing ref:`
                  : ""}
              </span>
            </div>
            {usages.length > 0 ? (
              <ul className="grid gap-1">
                {usages.map((u, i) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: one file may use it twice
                    key={`${u.path}:${u.line}:${i}`}
                    className="flex items-center gap-2 rounded-[var(--radius-control)] px-1.5 py-1 hover:bg-surface-2"
                  >
                    <Badge tone={u.source === "code" ? "info" : "neutral"}>{u.source}</Badge>
                    <span className="truncate font-mono text-xs text-fg" title={u.path}>
                      {u.path}
                      {u.line ? `:${u.line}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-xs text-muted">
              To keep the game working, edit those places first, or delete now and fix the missing
              refs after.
            </p>
          </>
        ) : (
          <p className="text-sm text-muted">Nothing in the game uses it, so nothing breaks.</p>
        )}
      </div>
    </Dialog>
  );
}
