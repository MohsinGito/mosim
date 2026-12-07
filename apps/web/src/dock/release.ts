import type { Selection } from "@/areas/releases/model";
import type { Release } from "@/generated/Release";
import type { GameAsk } from "./game";

/** The chat ref of a release: its plan session and every ask about it share one chat. */
export const releaseRef = (id: string) => `release:${id}`;

/**
 * The ask from Releases: about the release in view, run as its plan job. `open` (the node or task
 * open in it) adds one line so the agent starts from that card instead of looking for it.
 */
export function releaseAsk(release: Release, open?: Selection | null): GameAsk {
  const where = `v${release.version} "${release.name}"`;
  const card = openCard(release, open);
  return {
    item: releaseRef(release.id),
    where: `v${release.version} · ${release.name}${card ? ` › ${card.label}` : ""}`,
    section: "release",
    job: "plan",
    targets: [],
    attachments: card?.file ? [card.file] : [],
    note: `Where: Releases › ${where} (\`${release.path}\`, tasks in \`.mosim/releases/${release.id}/tasks/\`).${card ? ` Open: ${card.line}` : ""}`,
  };
}

function openCard(release: Release, open?: Selection | null) {
  if (open?.kind === "task") {
    const t = release.tasks.find((x) => x.id === open.id);
    if (!t) return undefined;
    const feature = release.features.find((f) => f.id === t.feature);
    const touches = t.touches.slice(0, 5).map((p) => `\`${p}\``);
    return {
      label: t.title,
      file: t.path,
      line: `task \`${t.id}\` "${t.title}" (${t.status}${feature ? `, feature "${feature.title}"` : ""}, \`${t.path}\`)${touches.length ? `; touches ${touches.join(", ")}` : ""}.`,
    };
  }
  if (open?.kind === "feature" && open.id) {
    const f = release.features.find((x) => x.id === open.id);
    if (!f) return undefined;
    return {
      label: f.title,
      line: `feature \`${f.id}\` "${f.title}" (${f.status}, ${f.done}/${f.tasks} tasks done${f.docs.length ? `; docs ${f.docs.map((d) => `\`${d}\``).join(", ")}` : ""}).`,
    };
  }
  if (open?.kind === "ship")
    return { label: "Ship", line: "the Ship card (exit lines and what's left to ship)." };
  return undefined;
}
