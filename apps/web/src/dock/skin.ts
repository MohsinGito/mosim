import { cardOf, openSteps, STEP_INFO, type StepId } from "@/areas/reskin/model";
import type { Skin } from "@/generated/Skin";
import type { GameAsk } from "./game";

/**
 * The dock on a skin's page (doc 28): it works on that skin, in one chat per skin, so any agent
 * picks up where the last one left (the skin's doc, `skin.md`, has every decision). The agent is
 * told where the skin is, which step the user is on and which are still open; the game skill's
 * Reskin part has the rest.
 */
export function skinAsk(skin: Skin, step?: string): GameAsk {
  const on = skin.target === "copy" ? "a copy of the game" : "this game";
  const title = (id: StepId) => cardOf(skin, id)?.title ?? id;
  const open = openSteps(skin).map(title);
  const at = step && step in STEP_INFO ? (step as StepId) : undefined;
  return {
    item: `skin:${skin.id}`,
    where: at ? `${skin.title} › ${title(at)}` : skin.title,
    section: "game",
    job: "skin",
    targets: [],
    attachments: [skin.path],
    note: [
      `Where: Reskin › ${skin.title}, a new skin for ${on} (\`.mosim/skins/${skin.id}/\`, status ${skin.status}).`,
      at
        ? `The user is on the step ${title(at)}: ${STEP_INFO[at].question} (${STEP_INFO[at].ask}).`
        : "",
      skin.status === "draft"
        ? "The user decides it here, one step at a time, and picks each thing; nothing in the game changes until its release. `skin.md` is the skin's doc. The `mosim-game` skill, Reskin, has the folder and how options are made."
        : "It is decided; changes now go to its release.",
      open.length > 0 && skin.status === "draft" ? `Steps still open: ${open.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" "),
    card: "look",
  };
}
