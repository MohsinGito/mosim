import { useEffect } from "react";
import { useComments } from "@/comments/store";
import { useApp } from "@/stores/app";
import { actionFor, comboOf } from "@/stores/keymap";
import { SHOWN_AREAS } from "./areas";
import { openNewWindow } from "./projectActions";

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** Desktop on Windows and Linux; browsers keep ⌘⇧N / Ctrl+Shift+N for a private window. */
const NEW_WINDOW_HERE = window.mosim !== undefined && window.mosim.platform !== "darwin";

/** App-wide shortcuts: the rebindable actions from the keymap, and ⌘1…9 areas (doc 12). */
export function useGlobalHotkeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const app = useApp.getState();
      const action = actionFor(e);
      if (action) {
        e.preventDefault();
        if (action === "palette") {
          if (app.paletteOpen) app.closePalette();
          else app.openPalette("all");
        } else if (action === "items") app.openPalette("items");
        else if (action === "dock") app.toggleDock();
        else if (action === "comment") {
          const comments = useComments.getState();
          comments.setOn(!comments.on);
        } else if (action === "open") app.setOpenProjectDialog(true);
        return;
      }
      // New Window. On macOS the application menu owns ⌘⇧N (it works with no window open too).
      if (NEW_WINDOW_HERE && comboOf(e) === "Mod+Shift+N") {
        e.preventDefault();
        openNewWindow();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      if (/^[1-9]$/.test(key) && !isTyping(e.target)) {
        const area = SHOWN_AREAS[Number(key) - 1];
        if (area) {
          e.preventDefault();
          app.navigate(area.id);
        }
      }
    };
    const onHash = () => useApp.getState().setRouteFromHash(window.location.hash);
    window.addEventListener("keydown", onKey);
    window.addEventListener("popstate", onHash);
    window.addEventListener("hashchange", onHash);
    // Application-menu items aimed at this window.
    const offCommand = window.mosim?.onCommand((command) => {
      if (command === "open-project") useApp.getState().setOpenProjectDialog(true);
    });
    return () => {
      offCommand?.();
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onHash);
      window.removeEventListener("hashchange", onHash);
    };
  }, []);
}
