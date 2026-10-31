# A game's profile

Each game keeps its promo setup in its own folder, `games/<slug>/tools/promotions/`. Build it once, then reuse
and grow it every job. Never rebuild what is already there.

| Folder state | Do |
|---|---|
| No `tools/promotions/` | `python3 $S/core/game.py init`: makes `game.json` (port, font, logo, audio it finds), `notes.md`, `plans/`. Then fill the brand and art from the game, add shots |
| Profile exists | read `notes.md`, reuse its shots, plans, adapter, hooks and music; add only what this job needs |
| After every job | save back what will be reused: new shots, plans, presets, hooks that worked, music takes, gotchas |

Build in this order, only as far as the job needs: `game.json` shots with taps → `events` + an `adapter.mjs` when taps
can't reach the moment → a `catalog` and `prepare` step when the game has many levels, characters or saves.
Pirate's Path is the full example: `games/pirates-path/tools/promotions/`.

## game.json (all optional)

| Field | Meaning | Default |
|---|---|---|
| `name` | shown in AI prompts and the end card | folder name |
| `port` | dev server port | `--port` in `package.json` `dev`, else 5173 |
| `library` | clips, music, titles | `~/Movies/content-studio/<slug>` |
| `logo` | logo file in `tools/promotions/` | none: the end card shows `name` |
| `brand` | `font` (game-relative .woff2), `text`, `outline`, `accent`, `endBg`, `button` ([top, bottom, stroke]) | white on black, Arial Black |
| `endButton` | end card button | `PLAY FREE` |
| `art` | art style words for AI images | "the game's own art style" |
| `audio` | the game's sounds folder, for cue names | `public/assets/audio` |
| `music` | fallback music when no track is given | silence |
| `endSfx` | end card sound | `impact` |
| `events` | event → hook score, e.g. `{"died": 3, "levelUp": 2}` | none (motion only) |
| `shots` | `{id: {path, seconds, taps}}` for the default adapter | `home` only |
| `catalog`, `prepare` | shell steps for `game.py catalog` / `game.py prepare`, run from the game folder with `$CS_LIBRARY` set | none |

## Shots without code

```json
"shots": {
  "level-3": {"path": "/?level=3", "seconds": 12, "taps": [[0.5, 0.6, 800], [0.5, 0.8, 400]]}
}
```

`taps`: x, y as screen fractions, then wait ms.

## adapter.mjs (when taps aren't enough)

Export any of these; the rest fall back to `scripts/film/adapter.mjs`.

| Export | Does |
|---|---|
| `probe(args, {game, lib, openGame, tmp})` | what `node $S/film/probe.mjs <args>` runs, e.g. time a fight at a few levels |
| `load(id, {game, lib, out})` | returns `{shot, url, storage}`: `storage` is localStorage set before load (a save) |
| `ready(page, shot)` | waits until the game can play |
| `watch(page, shot)` | hooks game events; in the page call `window.promoEvent({e, detail})` |
| `start(page, shot)` | starts the action (debug hook, taps) |
| `done(events, shot)` | true ends the take early |
| `after(page, shot, msLeft)` | clears reward screens after `done` |

Set `shot.label` for `lib.py list` and `shot.seconds` for the take length. Example: `games/pirates-path/tools/promotions/adapter.mjs`.


## Files

| File | Holds |
|---|---|
| `game.json` | name, port, library, logo, brand, art style, sounds, event scores, simple shots |
| `adapter.mjs` | how to load, start and watch a shot; `probe` for `probe.mjs` (optional) |
| `notes.md` | genre and who it's for, distinctive assets, hooks, shot recipes, sounds, ad traps, gotchas: what the next job needs to know |
| `ads-log.md` | paid ad test sets, tags and results, newest first (`ua-testing.md`); made on the first paid ad job |
| `plans/` | every job's plan, reused as the start of the next |
| `ad-hooks.json` | static ad hook prompts (optional) |
