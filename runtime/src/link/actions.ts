/**
 * Action files: `.mosim/actions/<group>/<id>.action.ts`, buttons the user clicks in Play › Actions
 * ("Give 1000 coins", "Clear save", "Unlock every level"). Agents write them for each game; like
 * Scenarios they sit in Mosim's folder and only the dev link loads them, so the game's builds never
 * contain them. Mosim lists them from the files; the ones that need the game (the default) run
 * here when the user clicks them.
 *
 * ```ts
 * // .mosim/actions/player/give-coins.action.ts
 * export const name = "Give coins";
 * export const inputs = { amount: { type: "number", default: 1000 } };
 * export function run(game: Phaser.Game, { amount }: { amount: number }) {
 *   game.registry.inc("coins", amount);
 *   return `Coins: ${game.registry.get("coins")}`; // shown to the user
 * }
 * ```
 *
 * `run` gets the game (as Scenarios do), what the user filled in, and the Scenario toolkit.
 */
import type { Probes } from "../core/config";
import type { ScenarioKit } from "./kit";

export interface ActionModule {
  run?: (game: never, inputs: never, mosim: ScenarioKit) => unknown;
}

export type ActionFiles = Record<string, () => Promise<ActionModule>>;

/** `give-coins` for `/.mosim/actions/player/give-coins.action.ts`. */
function actionId(path: string): string | undefined {
  return /\/([^/]+)\.action\.(?:ts|tsx|js|mjs)$/.exec(path)?.[1] || undefined;
}

/** Registers every action file with the game's probes; each loads its module when it runs. */
export function registerActions(
  probes: Probes,
  files: ActionFiles,
  game: unknown,
  kit: () => ScenarioKit,
): void {
  for (const [path, load] of Object.entries(files)) {
    const id = actionId(path);
    if (!id) continue;
    probes.action(id, async (inputs) => {
      const m = await load();
      if (typeof m.run !== "function") throw new Error(`${path} doesn't export run`);
      return m.run(game as never, inputs as never, kit());
    });
  }
}
