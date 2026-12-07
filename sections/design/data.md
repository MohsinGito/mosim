# Design: data, feel and animation from a reference

For the docs job, when the board copies or twists a reference game.

## Data

- The docs hold the plan's numbers (`docs/economy/`, `curves/*.csv`), each with its `**Ref:**`.
- What the built game reads is its own economy data (`.mosim/content/economy/` in a game on
  `@mosim/runtime`, which the Economy and Progression tabs show as what's in the game so far). So the docs job doesn't fill it: each build task adds the currencies, rows and
  curves of the feature it builds (the economy skill says how).
- **Copy** (the board's References say so): the docs name the reference table each number comes from, so the
  build task can map it (below). **Twist** is the same with transforms.
- **Ours**: the numbers are written in the docs and stay `status: draft` until players tune them (Retention).

### Data mapping

The build task that adds a feature's data writes its outputs into `.mosim/reference/<source>/mapping.json`
and runs `mosim ref data`: Mosim generates the files from the reference's real tables and checks them cell for
cell, so the numbers stay true to the source. One entry per area:

```json
[ { "area": "economy", "outputs": [
    { "file": "economy/currencies.json", "sql": "select id, name_en as name, max_stack as cap from TbItem where type = 1" },
    { "file": "economy/skus.csv", "sql": "select id, price, gems from TbShop", "transforms": [ { "op": "mul", "field": "price", "value": 0.5 } ] } ] },
  { "area": "progression", "outputs": [
    { "file": "economy/curves/player-level.csv", "sql": "select level, exp from TbPlayerLevel order by level" } ] } ]
```

- Files: `economy/<name>.json` (rows under a key named like the file), `economy/<name>.csv`,
  `economy/curves/<id>.csv`.
- Transforms, for changes the board names: `mul`, `add`, `round`, `set`, `drop`, `map`, each
  with an optional `"where": { "field": value }`.

### Feel reference

For Feel copied from a reference, write `.mosim/reference/<source>/feel-map.json`:
`{ "moments": [ { "ref": "UIDialog_Show", "id": "popup.open", "ours": "popup.open", "notes": "…" } ], "bar": { "vfx_density": "…" } }`.
`ref` is a clip name from the source's feel digest or `video:<start s>` from `media/feel.csv`. Run
`mosim ref feel`: it writes `feel/reference.json` and the feel files with the measured timings.

### Animation profile

When a reference game's animation is decoded (`.mosim/reference/<source>/anim/`), write the game's genre
profile to `.mosim/characters/profile.json` (doc 20): the closest built-in is listed by
`mosim anim profile --list`; its action set and timing targets come from the measured numbers
(`mosim anim measure … --vs ref:…`). Only structure and numbers are taken from a reference, never its art or
the names of its files or keys.
