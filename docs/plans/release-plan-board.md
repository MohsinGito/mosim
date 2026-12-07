# Release plan board: plan above, tasks below

Status: built (first version) · 2026-11-22 · mockup: `.mockups/release-plan-stack.html`

## Why

Agents can build almost anything, but people struggle to say what's in their head. A release today starts
with a goal line and a planner chat. This plan gives each release a **free board** where the user and the
agent think together: notes, storyboard frames, mockups, drawings, game grabs, pictures and voice. The
planner then makes the tasks **from that board**, and can update them later when the board changes.

## What the user sees

One canvas per release in the Releases area, with **no Board view** (Flow is the only view):

- **Top: the plan board.** It's a free whiteboard with no sections or lanes, and nothing on it is tied to a task.
  It grows **upward**: new space opens above, so the newest thinking stays next to the tasks.
- **Middle: one bridge bar.**
  - With no tasks yet, it shows **Make tasks** (today's Plan).
  - After the board changes since the last plan, it shows **Plan changed · N new things** and **Update tasks**.
  - When the board is empty and the release already has a goal, features or docs, it also shows **Lay out
    what's planned**. That button is optional: the agent fills the board from what's already written, then the
    user edits it. The user can always skip it and draw, or press Make tasks straight away.
- **Bottom: today's task flow**, unchanged: release, features, tasks on their spine, then Ship. It sits in the
  same pan/zoom world as the board.

User tools on the board are Move, Note, Text, Draw (freehand), Arrow, From game (a grab of the running game),
Picture (drop or paste) and Talk (voice note). Anything placed can be moved, resized, recoloured or deleted.
Every edit is saved to the release's files straight away.

Agent questions sit on the board next to the item they're about, with tap answers. An answer is written back
to the file and sent to the open session.

## Files: one place, both write it

Everything lives in the release's folder (it stays inside `.mosim/`):

```
.mosim/releases/<id>/plan/
  items/<item>.json        one file per item (note, text, mockup, image, sketch, voice, question, arrow)
  mockups/<item>.html|svg  a mockup's source (see "Mockup standard")
  media/<item>.png|webm    grabs, pictures, voice recordings (+ <item>.txt transcript)
  sketches/<item>.svg      a freehand drawing (the user's strokes, saved as SVG paths)
  positions.json           where each item sits (written by the UI only, like design)
  planned.json             item id → hash at the last Make/Update tasks (written by Mosim)
```

**Why one file per item:** the agent and the user edit at the same time. With per-item files, the agent never
overwrites a user's edit on another item, and a watcher reload is exact. Positions stay UI-only, so the agent
never fights the user's layout. Items without a position are placed by Mosim at the top edge, so the board
grows upward.

**Item format.** The format extends the design board item (`runtime/schemas/design-board.schema.json`) and
is not a new one. Fields are `id`, `type`, `title`, `text`, `src`, `by` (`user`/`agent`), `about` (for
questions: the item it's about), `answers` and `answer`, `color`, and `size`. Types are:

| Type | Who makes it | What it is |
|---|---|---|
| `note` / `text` | both | a sticky, or loose handwriting-style text |
| `mockup` | agent | a screen or moment as HTML/SVG/Canvas, made to the mockup standard |
| `image` | both | a picture, a reference, or a game grab (`src` under `plan/media/`) |
| `sketch` | user | a freehand drawing (`plan/sketches/<id>.svg`) |
| `voice` | user | a recording, plus its transcript when one was made |
| `question` | agent | a question with tap answers, pinned `about` an item |
| `arrow` | both | `from` → `to`, optional label |

As built: the format is the `Item` type in `crates/engine/src/board/` (exported to the UI as `BoardItem`).
Storyboard frames are mockups (the shared guide's table picks HTML, Canvas or SVG), not design wireframes.
Its JSON schema is `schemas/plan-board.schema.json` (one item file; `$defs` for `positions.json`,
`planned.json`). Each item file is checked against it on load, and a slip goes back to
the agent through the free check.

## One system, taught once

The goal is to avoid teaching agents differently in each place.

1. **One board module** in the engine (`crates/engine/src/board/`) holds item loading, per-item files, positions,
   snapshots/diffs ("what changed since"), the free check, and sending user edits to an open session. The Release
   plan board uses it first. The Design board moves onto it after this ships, as a follow-up that keeps
   `.mosim/design/` files readable.
2. **One mockup standard**: the `mosim-mockups` skill (`sections/mockup-skill.md`), installed for every
   agent next to `mosim-content` and `mosim-test`. It covers:
   - picking the format:

     | Game or mockup | Best starting point |
     |---|---|
     | Game menus, inventory, shop screens | HTML + CSS |
     | Cards, chess, quizzes, simple puzzles | HTML + CSS + JavaScript; optional SVG artwork |
     | A flat illustration of a game screen | SVG |
     | Moving characters, platformers, arcade games | HTML Canvas + JavaScript |

   - each mockup is **one self-contained file** at the game's design size, in the game's Look (palette and
     fonts from Direction when there is one), and loads nothing from outside;
   - a storyboard is mockups/frames in order, joined by arrows, and each one shows one moment the player
     lives through.

   It follows "loose agent instructions": it says what a mockup is for, which tool fits, and how Mosim shows
   it, with no style rulebook.
3. **One skill entry**: `sections/release/skill.md` gets a short "Plan board" part that points to the guide and
   the `mosim board` commands. It doesn't repeat them.
4. **One CLI**: `mosim board status|check|shot <release> [item]` (as built). It lists the items, what changed since the
   last plan, and open questions, and draws a mockup or the whole board to PNG so the agent can see its work
   (reusing the headless runner and `design shot`).

## How mockups are shown safely

- HTML and Canvas mockups render in a **sandboxed iframe** (`sandbox="allow-scripts"`, no same-origin), from a
  `srcdoc` with a CSP that blocks all network. Electron security stays as it is.
- SVG mockups and sketches render as `<img>` (like `kit/Sketch.tsx`), so they never run.
- The free check rejects outside URLs, `fetch`/`XMLHttpRequest`/`WebSocket`, and files over a size cap. A
  mockup that fails the check shows its error and doesn't run.
- `mosim board shot` makes a PNG thumbnail of each mockup. The zoomed-out board uses the PNGs, and live
  iframes only run for the mockup in focus, so a big board stays fast.

## Agent jobs (section `release`)

All three are major edit jobs (Opus, high), and their briefs point to the board instead of pasting it.

| Job | Starts from | Does |
|---|---|---|
| `board` (new) | "Lay out what's planned" | Reads `release.md`, its `docs:` and the game, then draws the board: frames/mockups for the key moments, notes for rules, questions for gaps. It makes no tasks. |
| `plan` (changed) | "Make tasks" | Today's plan, plus: read the whole board first (`mosim board status`), and give each task a `from:` line naming the items it came from. The links are for reference only; the UI doesn't draw them. |
| `plan` in update mode | "Update tasks" | Gets "what changed since the last plan" (from `planned.json`). Edits the tasks directly (add, change, drop); a task being built gets a comment instead. |

Rules for update mode, in the skill:
- **Done tasks** are never changed. A change to done work becomes a new task.
- A **building task** gets the change sent to its live session (with the new sketch/mockup) instead of being
  rewritten underneath the agent working on it.
- Board items that read like later ideas stay on the board with no task, and the change list says so.

While a planner session is open, user edits on the board go to it in one batch when the user presses Send (the
same pattern as design comments, `design::send`).

## Build agents see the board too

A task's brief gets a pointer to the items in its `from:` list. Mockups go in as their PNG shot plus the source
path. That's how the agent building the boss sees the user's "BOSS HERE, huge" scribble.

## Work, in order

1. **Format + engine**: `plan-board.schema.json` with shared `$defs`, the `board` module (load, per-item
   write, positions, snapshot/diff, check), `ReleasePlan` types with `#[ts(export)]`, and `npm run gen:types`.
2. **RPC** (one line each in `rpc.rs` plus handlers): `release.board` (read), `release.boardWrite` (create or
   update an item), `release.boardDelete`, `release.boardMove`, `release.boardMedia` (upload a grab, picture,
   voice or sketch), `release.boardSend`, and `release.boardLayout` (starts the `board` job).
3. **CLI**: `mosim board status|check|shot`.
4. **Guide + skill**: `sections/mockup-guide.md`, the "Plan board" part in `sections/release/skill.md`, and
   the `board` job in `sections/release/section.json`. Add the guide to the Design, Pre-production and UI
   briefs.
5. **Planner changes**: `release_plan_message` points to the board; `planned.json` is written after the plan;
   update mode; the `from:` field on tasks; the task brief includes `from:` items.
6. **UI**:
   - Remove `BoardTab` and the view switch. Flow grows a plan region above the release node in the same
     pan/zoom.
   - Add the bridge bar and its pop-over, the item renderers (sticky, text, frame, sandboxed mockup, image,
     sketch, voice, question, arrow), and the tool bar.
   - Drawing saves strokes as SVG; Talk records with `MediaRecorder`; From game grabs from the running game.
   - Use `@/kit` and tokens only. Sticky colours become tokens.
7. **Free check at turn end** for `release` sessions that touched `plan/` (like design's). Errors go back to
   the agent, and warnings only to the user.
8. **Tests**: engine tests for per-item writes, diffs and the check; a UI test for the board with a fake agent
   CLI (`settings.harnessPaths`), never a real one; then `npm run lint && npm run typecheck && npm test`.
9. **Follow-up**: move the Design board onto the shared `board` module.

## Open questions

- **Voice transcripts.** Turning speech into text needs a provider, which would be a plugin (paid providers
  are plugins). Without one, voice notes are kept, but the agent only gets "voice note, not transcribed".
  Which provider should we use, if any?
- **Board size.** Do we cap items per release, or rely on PNG thumbnails and only running the focused mockup?

## As built (first version)

- Engine `board` module (items, positions, planned snapshot, check, Chrome shots and game
  grabs), `Release.plan`, `Task.from`; RPCs `board.get|write|delete|move|media|grab|send` (any board: a release id or a session id) and `release.board.layout|update|apply`.
- The plan board is drawn inside Flow above the release; the Board view is gone.
- Voice notes are saved without a transcript (no provider yet).
- `schemas/plan-board.schema.json`, checked on every item load.
- The RPCs are tested end to end (`crates/core/tests/release_board.rs`). A board for a release that
  doesn't exist is refused, so a write can't leave a stray release folder.
- `mosim board status|check|add|place` are tested end to end (`crates/cli/tests/board.rs`); `shot` and
  `grab` need Chrome and a running game, so they're checked by hand.
- The guide shipped as the `mosim-mockups` skill (`sections/mockup-skill.md`). The UI skill and Pre-production
  point to plan-board mockups. The Design brief doesn't yet: the Design board can't show mockups until it moves
  onto the shared module.
- A task's brief lists its `from:` items, and for each mockup the `mosim board shot` command to see it as a PNG
  (the agent takes the shot; Mosim does no step before it). `from:`, `after:` and `touches:` read as a YAML list
  or a line of words. Before, `from: a, b` made the whole task unreadable.
- The bridge bar (`Bridge.tsx`) sits between the board and the release. It shows Make tasks (with Lay out what's
  planned on an empty board of a written release), Plan changed · Update tasks and "Mosim is working on the plan".
- Not done yet: moving the Design board onto the shared module.
