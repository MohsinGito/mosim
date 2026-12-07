import { useEffect } from "react";
import { useComments } from "./store";

/**
 * While comment mode is on: a line at the top of the window says what to do, and Esc ends it
 * (not while typing a comment).
 */
export function CommentMode() {
  const on = useComments((s) => s.on);
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable=true]")) return;
      useComments.getState().setOn(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [on]);
  if (!on) return null;
  return (
    <div className="pointer-events-none fixed top-14 left-1/2 z-50 -translate-x-1/2 rounded-full border border-line-2 bg-surface px-3 py-1 text-xs text-muted shadow-float">
      Draw a box on what should change. It goes to the agent on the right. Esc to stop.
    </div>
  );
}
