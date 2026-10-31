# Plan format

`check` enforces the parts marked (required).

## README.md

```markdown
# <Game> V<N> plan

**Goal:** <one player question, one line>. (required)

Same rules as V1: [../V1/README.md](../V1/README.md).

## Why V<N-1> isn't enough      (required: "## Why …")
- <measured gap, with the number and where it came from>

## Target                      (required)
- <checkable by the sim or real numbers>

## Scope                       (required)
**In V<N>**
1. <system, complete>

**Not in V<N>:** <list>.      (required)

## Phases                      (required: links every phase file)
| # | Phase | File |
|---|---|---|
| 0 | Ship V<N-1> and measure | [phase-0-ship-vN-1.md](phase-0-ship-vN-1.md) |
| … | … | … |
| <last> | Finish | [phase-<last>-finish.md](phase-<last>-finish.md) |

Decisions D<a>–D<b>: [decisions.md](decisions.md). "Weakest answers" lists which rest on a reading.

## Before V<N>
- <open items carried from earlier versions>
```

## phase-<n>-<name>.md

```markdown
# Phase <n> — <Name>

**Goal:** <what the player gets>. (required)

**Source:** <gdd/economy sections>; <tables>; code read: <modules>.

Decisions: D<x>, D<y>. New: D<z>.

## Ports        tables to port by script, and which rows
## Rules        exact rules with source numbers
## Player doc / Server / Client    fields, ops, routes, screens
## Edge cases
## Feedback     every player event → flash, body, tail, sound (feel.md)
## UI mockups   wireframe → mockup → final assets, per new screen (feel.md)
## Telemetry
## Content sim  what the bot learns, if the game has one
## Art          UI, icons, VFX sprites, characters with rig push (feel.md)
## Tests        money, items and determinism only
## Done when    (required: a checklist)
- [ ] <checkable>
- [ ] Every event in Feedback plays in the browser; every new panel opens as one piece.

## Progress     the builder writes here
```

Phase 0 ships and measures the last version. The last phase is Finish.

## phase-<last>-finish.md

The version is complete only when this passes. (required: these five sections)

```markdown
# Phase <last> — Finish

**Goal:** V<N> is complete: measured, sounding right, clean, ready for the user to release.

## Telemetry   every event and screen from this version tracked (game-analytics-playbook skill);
               fire each once locally and see it land
## Sound       list every new action, screen and feedback beat; each has a sound from the game's kit;
               missing ones are made with the audio-pro-max skill and picked by the user by ear
## Cleanup     dead code, unused assets, mocks and debug flags out; files kept small; docs say what's true now;
               no new behaviour here
## Check       typecheck, tests, build; play the version's flows on a phone-size browser;
               every phase's "Done when" ticked
## Release     the user's checklist, for Jest and the native app: store products, flags, deploy,
               verify-dev-release. Agents never run it; the version is complete without it
## Done when
- [ ] <each section above, checkable>
```

## decisions.md

```markdown
# V<N> decisions

Numbering continues from [../V<N-1>/decisions.md](../V<N-1>/decisions.md). A change needs the user's OK.

| # | Question | Answer | Why |
|---|---|---|---|
| D<a> | <question> | <answer, no "?" or TBD> | <table / column / code module> |

## Weakest answers
- D<x>: <the reading it rests on>

## New names
| Source | <Game> |
```
