import { create } from "zustand";
import { Trash2 } from "@/kit/icons";
import { Button } from "./Button";
import { Dialog } from "./Overlay";

export interface ConfirmAsk {
  /** The question: `Delete hero.png?`. */
  title: string;
  /** What goes away, in a sentence. */
  description?: string;
  /** The button that goes ahead (defaults to "Delete"). */
  action?: string;
}

interface Pending extends ConfirmAsk {
  resolve: (yes: boolean) => void;
}

const useConfirm = create<{ pending: Pending | null }>(() => ({ pending: null }));

/**
 * Asks before something is deleted or removed; resolves `true` when the user goes ahead. One
 * question at a time: a new one answers an open one with "no". Needs `<ConfirmHost />` mounted.
 */
export function confirmDelete(ask: ConfirmAsk): Promise<boolean> {
  useConfirm.getState().pending?.resolve(false);
  return new Promise((resolve) => useConfirm.setState({ pending: { ...ask, resolve } }));
}

function answer(yes: boolean) {
  const pending = useConfirm.getState().pending;
  useConfirm.setState({ pending: null });
  pending?.resolve(yes);
}

/** Shows the question `confirmDelete` asks. Mounted once in the shell. */
export function ConfirmHost() {
  const pending = useConfirm((s) => s.pending);
  return (
    <Dialog
      open={Boolean(pending)}
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
      title={pending?.title ?? ""}
      description={pending?.description ?? "This can't be undone."}
      className="w-[min(420px,92vw)]"
      footer={
        <>
          <Button variant="ghost" onClick={() => answer(false)}>
            Cancel
          </Button>
          <Button variant="danger" icon={Trash2} autoFocus onClick={() => answer(true)}>
            {pending?.action ?? "Delete"}
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
