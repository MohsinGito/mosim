# Study: take any game apart

Status: built (2026-11-25) · mockup: `.mockups/study.html`

## Why

The intake backend already gets a game, decodes it with free tools and runs a study agent over the results
(`crates/intake`). The front end doesn't show that work well. Study should feel like opening a game up: you
bring it with one prompt, the agent works on the side, and the game's page fills in as things arrive.

## What the user sees

- **Your games** (`#shelf`): one card per studied game, with nine dots for the nine areas (learned / reading
  now / not yet). One **Bring a game** button.
- **Bring a game** (`#bring`): one prompt. Paste a link, attach anything (app, folder, video, screenshots,
  docs) or just say what you want ("find the top 3 one-tap jumpers and study the best one"). **Start** opens
  the game page right away.
- **Game page** (`#live`, then the tabs): a one-row header (back, picture, name, tabs, **Bring to my game**).
  - **The study agent** talks in the usual dock on the right, like every other agent (no panel of its own).
  - **X-ray**: the game in the middle, the nine areas around it. Each area lights up when its data arrives.
    Clicking one shows what is known, each fact with its source tag.
  - **Screens**: trailer timeline (scene cuts, feel moments), store shots, palette, contact sheets.
  - **Characters**: every character pulled from picture sheets and skeletons, with timed moves, numbers,
    parts and where it appears. **Use as a guide** sends it to Animation.
  - **Systems**: tables grouped into systems, each with a short "how it works".
  - **Numbers**: the decoded tables, text search, curves.
  - **Feel**: measured moment timings and the quality bar.
  - **Bring to my game** (`#copy`): one row per part with **Skip / Idea / Copy**. Tweaks show under copied
    parts. A list on the side shows what will come in; **Bring them in** applies it.

Every fact shows where it came from (screen, video second, table, clip). Anything not found says
"not measured".

## How it works (regular flow, nothing new up front)

The prompt goes in as-is. Mosim does no extra steps before the agent: the agent uses the normal intake flow.

1. **Prompt → sources**: `intake.add` (`sources::split_input`: links, paths, the user's words). Uploads
   use the existing upload path.
2. **Study session**: `intake.study` starts the study agent. It fetches (`intake.fetch`, the fetch ways and
   their health), decodes (`mosim ref decode`, the decoder plugins), and reads digests, never raw files.
3. **Live updates**: the page listens to the `project/<id>/intake` topic (sources, steps, findings, digests,
   media) and re-renders each part as it changes. The study agent talks in the usual dock.
4. **Tools**: steps that need a missing tool raise `NeededTool`. The panel asks; `intake.install` only on
   **Install**.

### Where each page gets its data

| Page | Source |
|---|---|
| Shelf, X-ray | `IntakeState.sources`, per-source findings and digests (`Source::evidence(area)`) |
| Screens | `teardown::media_index` (sheets, shots, palette, transitions) |
| Systems | `systems::routes` (`routes.json`, the "how" text) |
| Numbers | `intake.table` / `tables.db` (`_tables`, `_text`, English twins) |
| Feel | `feelref` measurements (clips, `media/feel.csv`) |
| Bring to my game | `datalock` mappings + `verify`, `feelref::apply` |

## Gaps to fill in the backend

1. **X-ray per game.** `IntakeState.areas` is project-wide (our docs). The X-ray needs coverage *per source*:
   add a per-source area summary (status + 2–4 cited facts per area), written by the study and sent on the
   topic.
2. **Characters.** Decoders already unpack atlases and skeletons (`app/web.rs`, `unity.rs`). Add a
   characters index per source: name (from text tables), pictures, clips with durations, parts.
3. **Bring to my game choices.** Store Skip / Idea / Copy per area. **Bring them in** runs `datalock::apply`
   and `feelref::apply` for Copy areas and passes Idea areas to Design as references. Tweaks are `datalock`
   transforms.
4. ~~Agent panel feed~~: dropped; Study uses the usual dock.

## Phases

1. Prompt page + live game page + X-ray (needs gap 1).
2. Screens, Systems, Numbers, Feel tabs on existing data.
3. Characters (gap 2).
4. Bring to my game (gap 3).

## Rules

- Free tools first; the agent reads tidy results only.
- Every fact cited; unknowns say "not measured". No guessed numbers.
- Games we make stay web only; studying any engine is fine, we only read it.
- UI: `@/kit` only, minimal headers (one row), no side bars on selected items.
- Tests use a fake agent CLI (`settings.harnessPaths`), never a paid one.
