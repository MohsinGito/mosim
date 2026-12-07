---
name: mosim-retention
description: Load when marking a new player's steps or levels in game code, adding a level or a new kind of challenge (and its bot driver), adding player types, writing the adapter that reads real players' events, or fixing a retention leak Mosim measured.
---

# Retention

Mosim measures where players are lost and which kind of player. You mark the game; `mosim sim` runs the
simulation for 0 tokens and `mosim leaks` lists the leaks.

Marks need `@mosim/runtime`; a game without it can't be marked yet.

## Marks

```ts
const retention = this.mosim.retention;     // Three: game.retention. Keep the name: Mosim reads `retention.*('id')`
retention.step("first-kill");                // once per player; later calls are ignored
retention.level("forest-1").start();         // .fail() when the attempt is lost, .done() when passed
retention.driver("forest-1", {               // dev and bot runs only; stripped from production builds
  actions: () => [{ id: "left" }, { id: "right" }, { id: "jump", best: nearPit() }],
  act: (id) => input.press(id),
  state: () => ({ done: won, failed: dead, x: hero.x }), // extra fields: bots spot dead ends
});
retention.hold(true);                        // an ad or a loading screen: not play time; hold(false) after
```

- **Steps** are the moments a new player passes through, in player words (moves, first win, first shop visit,
  starts level 2).
- `level(id).start()` runs on every attempt, and exactly one of `.fail()` / `.done()` when it ends.
- A **driver** says what a bot can do in a level or kind of challenge and when it's over. `best` is an optional
  hint (number or boolean) the bot follows when not erring. Fields that change as the player gets somewhere
  (`x`, `score`) next to `done`/`failed` matter: when nothing changes for 15 s, bots record a dead end.
- Add a **Scenario with the level's id** (`.mosim/scenarios/gameplay/levels/forest-1.scenario.ts`, the `mosim-test` skill) so bots can start each
  level directly; without one they only reach levels the game's own flow takes them to.
- Sessions, pure play time, runtime errors and quit strips (the last 30 s of a session that ended
  without moving on) are recorded without any call.

## Real players

A web build target with `"playtest": true` in its settings records real players. With `collect`
set, the runtime posts `{ player, events }` and `{ player, strip }` there; otherwise subscribe with
`retention.onEvents((player, events) => …)` and `retention.onStrip(…)` and send them to the game's
own backend. Mosim reads them back through `.mosim/adapters/retention.ts`:

```ts
export async function events({ since }: { since: unknown }) {
  // From the game's backend: every event after `since`, each with its `player`.
  return { events: [{ player: "a1b2", t: 1730000000000, type: "step", id: "move", session: "s1", playMs: 4200 }], next: cursor };
}
```

Mosim hosts nothing. Split tests (`.mosim/content/ops/split-tests.json`) are started and applied
by the user only.

## Pages

Retention's own pages cover most needs. When the user asks for a page of their own (cohorts, a level map),
write `.mosim/sections/retention/views/<id>.html`; it shows in Retention's More menu. It works like a Live ops page (the `mosim-liveops` skill, Pages);
its `mosim.call` runs `.mosim/adapters/retention.ts`.

## Files (`.mosim/content/retention/`)

- `steps.json`: `{ "steps": [{ id, says, level? }] }` in order. `level` places the step in the
  simulation (the level it happens in).
- `levels.json`: `{ "levels": [{ id, name, difficulty?, minutes? }] }` in play order. `difficulty`
  (0–1) and `minutes` are guesses until plays measure them.
- `players/<id>.json`: `{ name, says, skill, learns, patience, sessionMinutes, boredom, returnDrive,
  mistakes, reactionMs }`, every number optional (schema defaults).
- `sets.json`: `{ "sets": [{ id, mix: { <type>: share } }] }`; shares add up to 1; the first set is
  the default.

Every id you mark in code must be listed (an unknown one is a check error).

## Measured leaks

Mosim shows where players are lost and who, not whether that's "bad": files hold measurements, not thresholds.
`mosim leaks` lists the measured leaks one line each (where, players lost, types); `mosim sim` prints the top
leak and what changed since the last run. Mosim compares before and after a fix and the user keeps or undoes it.

## Jobs

- **Fix this leak:** the brief names one leak with its evidence. Mosim compares before and after.
- **Real players:** `.mosim/adapters/retention.ts` (`events({ since })`) reads wherever the game sends playtest
  events; set the playtest target's `collect` if the game has a collector.
- **Player types:** 2–4 `players/<id>.json` files and a set mixing them. They are numbers, never personas or prompts.
