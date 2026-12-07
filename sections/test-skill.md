---
name: mosim-test
description: Load to play the running game (real input, pictures, its state) or to write Scenarios.
---

# Test

Ways to see the running game: real input, pictures, its state, and Scenarios that jump straight to a situation.

## The running game

Mosim serves the game from its dev server: `.mosim/project.json` `run.client` has the command and port (or
`url`).

- Real input: keys, clicks, taps, drags, on the project's `devices` sizes, with whatever browser tool your CLI
  has (a short Playwright script in `$MOSIM_SCRATCH` works anywhere). Pictures go in `$MOSIM_SCRATCH` too.
- `globalThis.__mosimState`, when the game sets it (an object, or a function returning one), is its state. The
  game can expose any value you want to read.
- `globalThis.__mosimIssues()` lists problems the runtime noticed; read the console too.
- `?mosim=game&scenario=<id>` starts at a Scenario, so a deep state is reached fast and the same way each time.
  Mosim's link (and with it Scenarios) is in the game when Mosim started its dev server.
- `mosim show <what>` is the easy way to look at anything, so try it first: `ui:<screen> --state <state>`,
  `scenario:<id> --at 2.4` (the game 2.4 s into a Scenario), `moment:<id>` (a strip of frames across a moment,
  shot at exact times on the game's held clock; `--from/--to/--frames` zoom in), `device:<id>` (a real phone),
  `--device <id>` for a size. It prints the picture, then numbers read from the game (what played when, how far
  the camera moved, any freeze); what it couldn't measure it says. When it can't show what you need, look your
  own way. `mosim device list` shows phones, emulators and browsers; `mosim device log <device>` a device's log.

## Scenarios

A Scenario is a test-only shortcut into one situation ("level 2, 0 coins", "boss fight, full health"): a file in
Mosim's folder, `.mosim/scenarios/<group>/<id>.scenario.ts`, never in the game's code. The top folder says where
the user finds it: `screens/` (a screen or popup: Screens), `feel/` (where an effect plays: Feel), `gameplay/`
(anything else happening in play: Gameplay). Below that, group freely (`gameplay/fights/`); the id is the file
name, so it must be unique. The game never imports them, so builds
never contain them; Mosim's link loads them. Several Scenarios starting a level the same way share one helper you
write once in `.mosim/scenarios/shared/`; it imports the game's code by relative path.

**A Scenario is the game, started at that moment.** When `run` ends, the player has the controls and the game
plays on exactly as if they had played there themselves: input works, enemies move, timers tick, winning or
losing leads where it normally does.

- Get there through the game's own code: its level start, its save/load, its real state (health, coins, wave).
  Never draw a look-alike, pause, or stub out systems to fake the picture.
- If the game can't start at that moment yet, give it a way to (a "start here with this state" function). A
  game that can start anywhere is better built anyway, and every Scenario after reuses it.
- Mosim keeps no progress for you: the game's own state is the progress.

```ts
// .mosim/scenarios/gameplay/fights/boss.scenario.ts
import type Phaser from "phaser";
import type { ScenarioKit } from "@mosim/runtime/scenario"; // when the game has @mosim/runtime
import { startLevel } from "../../shared/start";

export const name = "Boss fight, full health";
export async function run(game: Phaser.Game, mosim: ScenarioKit) {
  await startLevel(game, "Boss", { hp: 100 });
  await mosim.settled(); // resolve once the situation is on screen and has finished coming in
}
```

`run`'s second argument is Mosim's toolkit for waiting on the game itself rather than on a fixed time. A wait
that never ends fails with what it waited for.

- `mosim.until(() => value, "what")`: checks every frame, gives back the first truthy value.
- `mosim.settled()`: nothing with an end is moving (tweens, camera fades); idle loops don't count. Mosim
  can't see a Three.js game animate, so there it waits a few frames: wait on the game's state instead.
- `mosim.happened("scene:Battle")`: a sound, scene or effect, by the names a take records.
- `mosim.tap(x, y)` (canvas pixels) or `mosim.tap(object)`, and `mosim.press("Space")`: input as a player's.
- `mosim.frames(n)`: a few frames, when that's all a step needs.
- `mosim.step("start", "label")`: names the situation it sets up ("Level 1 · Meadow"); Play shows it under
  the Scenario's name. Short plain words a player would use.

While a Scenario runs (until a little after `run` settles), the game notes on its own which moments it plays,
so Play shows its effects. Configs name the Scenario they show in themselves (`"see": "<id>"` in their tuning
file, the `mosim-config` skill), so a Scenario that really plays the thing (jumps, gets hit, buys) inside `run`
is the one to name; one that only teleports into the end state shows nothing changing.

### Start with and Events: what the user changes

Play shows a picked Scenario's controls on the right, so the user can try things without asking you:

- **Start with**: `export const inputs`, the values it starts from ("Health", "Wave", "Hard mode"). `run` gets
  them as its third argument, each the user's value or its `default`; a change plays it again with them.
- **Events**: `export const events`, buttons the user fires while it runs ("Drop a loot box", "Spawn 3
  enemies"). Each `run(game, inputs, mosim)` makes it happen through the game's own code and may return a short
  line to show. You fire one with `mosim action run <scenario>:<event>`.

Both use the same input types as Actions (below). Add the few that matter to this situation; write them as
plain values in the file so Mosim lists them before the game runs.

```ts
export const inputs = { hp: { type: "number", label: "Health", default: 100 } };
export async function run(game: Phaser.Game, mosim: ScenarioKit, { hp }: { hp: number }) {
  await startLevel(game, "Boss", { hp });
  await mosim.settled();
}
export const events = {
  "loot-drop": {
    name: "Drop a loot box",
    inputs: { rarity: { type: "choice", options: ["common", "rare"] } },
    run: (game: Phaser.Game, { rarity }: { rarity: string }) => dropLoot(game, rarity),
  },
};
```

### Chapters: one jump point per moment

Mosim can't fast-forward a game, so a long Scenario (a whole fight) only shows its last moment after playing all
the ones before. Give a Scenario chapters, like the cases of a test file: each sets up right before one moment the
player feels and plays it, sharing the file's setup code. Each chapter is a Scenario of its own,
`<id>.<chapter>`: in its Scenario's Jump to list, jumped to at once, and named by the knobs its moment shows (`"see": "<id>.<chapter>"`),
so changing a knob replays old and new side by side from that moment.

```ts
export const name = "The Last Night";
export async function run(game: Phaser.Game, mosim: ScenarioKit) { /* the whole fight */ }
export const chapters = {
  "final-slam": {
    name: "The Tyrant's final slam",
    run: async (game: Phaser.Game, mosim: ScenarioKit) => {
      const fight = await stageFight(game, { round: 9 }); // shared setup, right before it
      await fight.finalSlam();                             // the moment itself, awaited
    },
  },
};
```

The game's code needs those beats as pieces that can start on their own (set the stage, then play one beat),
which is good structure anyway. Add a chapter for each moment its knobs shape. Write each chapter's `name` as
plain text in the file (not built by a helper), so Mosim can list it before the game runs.

Scene view runs one Scenario right after another in the same open game, so a Scenario that sets its situation
up from scratch (positions, health, timers, score) works the same every time. Mosim seeds `Math.random` and Phaser's random for each run and uses a fresh browser profile (a new player).

- `mosim scenario list`: every Scenario, ok or broken by reading the code (a missing `run`, a scene, sound or
  image key no code has any more, code that doesn't parse), with `file:line`.
- `mosim scenario check [id…]`: plays them in the real game, headless: works, broken (an error, or something its
  take had didn't happen), or looks different (measured % of pixels against the approved look). To just look at
  one, `mosim show scenario:<id>`.
- `mosim scenario approve <id>`: makes its last play check's shot the approved look.

## Actions

An Action is a button the user clicks in Play › Actions while the game runs, to change it on the spot: give
coins, clear the save, unlock every level, skip to the next wave, spawn a boss. Make the ones that help with this
game as it grows, and when the user asks for one. Each is a file in `.mosim/actions/<group>/<id>.action.ts`
(never in the game's code; builds never contain them). The folder is the group the user sees (`player/`,
`save/`, `levels/`); the id is the file name, so it must be unique.

```ts
// .mosim/actions/player/give-coins.action.ts
import type Phaser from "phaser";

export const name = "Give coins";
export const description = "Adds coins to the wallet.";
export const inputs = {
  amount: { type: "number", default: 1000 },
  currency: { type: "choice", options: ["coins", "gems"] },
};
export function run(game: Phaser.Game, { amount, currency }: { amount: number; currency: string }) {
  game.registry.inc(currency, amount);
  return `${currency}: ${game.registry.get(currency)}`; // shown to the user under the button
}
```

- `inputs` are what the user fills in first: `number`, `text`, `toggle` or `choice` (with `options`), each with
  an optional `label` and `default`.
- Write `name`, `description`, `needsGame` and `inputs` as plain values in the file (not built by a helper):
  Mosim reads them from the file, so the button shows even when the game isn't running.
- By default an action needs the running game: `run(game, inputs, mosim)` gets the game as a Scenario's `run`
  does, and the same toolkit, and the button can't be clicked until the game runs. Decide per action: one
  that doesn't need the game (edit a save file on disk, reset `.mosim/content` data, write a test file) says
  `export const needsGame = false;` and its `run(inputs, { root })` runs in Node in the game's folder, any time.
- What `run` returns (or a promise of it) shows under the button; an error it throws shows as why it failed.
- Give each action a picture: `<id>.svg` beside its file (`.mosim/actions/player/give-coins.svg`), a small
  square drawing of what it does (a coin stack, a trash can, an unlocked padlock) that reads at 40 px on a dark
  card. It shows on the action's button.
- `mosim action list` shows them as the user sees them; `mosim action run <id> --input amount=500` presses
  one (in the game Play shows, unless it doesn't need it) and prints what it said back or why it failed, so you
  see what the user will.
- Shared helpers go in `.mosim/actions/shared/` and import the game's code by relative path.
