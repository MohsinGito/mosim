/**
 * Geometry lint on a laid-out layout: what only the layout engine can see. Stacks whose items
 * don't fit. Runs wherever `computeLayout` runs (the game, the stage, Mosim's previews) so it
 * matches the player.
 */
import type { LaidNode } from "./layout";
import type { LintIssue } from "./link";

export function lintLayout(
  nodes: readonly LaidNode[],
  _screen: { w: number; h: number },
): LintIssue[] {
  const issues: LintIssue[] = [];
  for (const n of nodes) {
    if (!n.visible) continue;
    if (n.type === "stack" && n.overflow) {
      issues.push({
        code: "stack.overflow",
        node: n.trail,
        severity: "warning",
        message: `items run ${n.overflowBy ?? 0} px past the stack; make it scroll, fit fewer, or grow it`,
      });
    }
  }
  return issues;
}
