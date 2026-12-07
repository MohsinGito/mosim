import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Card, Kbd } from "@/kit";
import { RotateCcw } from "@/kit/icons";
import { ACTIONS, type ActionId, comboOf, reserved, useKeymap } from "@/stores/keymap";
import { Group, SettingRow } from "./common";

/** Fixed shortcuts: they follow the activity bar, the canvas, or text editing. */
const FIXED: [string, string, string][] = [
  ["Go to area 1–9", "Mod+1", "In activity bar order"],
  ["Send in a reply box", "Mod+Enter", "Dock, sessions, dialogs"],
  ["Play · tools", "Q W E R T", "Hand, move, rotate, scale, rect"],
  ["Play · local / world axes (3D)", "X", ""],
  ["Play · frame selection", "F", ""],
  ["Play · nudge", "Arrows", "Shift for 10 px"],
  ["Undo / redo an edit", "Mod+Z", "Mod+Shift+Z or Mod+Y to redo"],
];

function Recorder({ id, onDone }: { id: ActionId; onDone: () => void }) {
  const bind = useKeymap((s) => s.bind);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return onDone();
      const combo = comboOf(e);
      if (!combo) return;
      if (!combo.startsWith("Mod+") && !combo.startsWith("Alt+")) {
        toast.error("Use ⌘/Ctrl or Alt with a key, so typing never triggers it");
        return;
      }
      if (reserved(combo)) {
        toast.error(`${combo} is reserved`);
        return;
      }
      bind(id, combo);
      onDone();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [id, bind, onDone]);
  return <span className="animate-breathe text-xs text-accent">Press keys… (Esc cancels)</span>;
}

/** Shortcuts (doc 10): rebind the app-wide actions; the rest are listed. */
export function Shortcuts() {
  const { bindings, reset } = useKeymap();
  const [recording, setRecording] = useState<ActionId | null>(null);
  return (
    <>
      <Group
        title="Yours to change"
        description="Mod is ⌘ on macOS and Ctrl elsewhere. Click Change and press the new keys; a key taken from another action leaves that one unbound."
        actions={
          <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => reset()}>
            Reset all
          </Button>
        }
      >
        <Card className="grid divide-y divide-line">
          {ACTIONS.map((a) => (
            <SettingRow key={a.id} title={a.title} hint={a.hint || undefined}>
              {recording === a.id ? (
                <Recorder id={a.id} onDone={() => setRecording(null)} />
              ) : bindings[a.id] ? (
                <Kbd>{bindings[a.id]}</Kbd>
              ) : (
                <span className="text-xs text-faint">Unbound</span>
              )}
              <Button size="sm" variant="outline" onClick={() => setRecording(a.id)}>
                Change
              </Button>
              {bindings[a.id] !== a.combo ? (
                <Button size="sm" variant="ghost" onClick={() => reset(a.id)}>
                  Reset
                </Button>
              ) : null}
            </SettingRow>
          ))}
        </Card>
      </Group>
      <Group
        title="Fixed"
        description="These follow the activity bar, the canvas and text editing."
      >
        <Card className="grid divide-y divide-line">
          {FIXED.map(([title, keys, hint]) => (
            <SettingRow key={title} title={title} hint={hint || undefined}>
              <Kbd>{keys}</Kbd>
            </SettingRow>
          ))}
        </Card>
      </Group>
    </>
  );
}
