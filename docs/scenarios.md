# Mosim scenarios: what happens when you click

For each tab: a real example of what you ask, what the helper (agent) gets, and what Mosim does behind the scenes.

> Some examples predate doc 29/30: `mosim where` and `mosim uses` are gone (the brief says where things live),
> screens are `<id>.screen.json` in the game (not `.layout.json`), and Scenarios are their own test files.

New to Mosim? Read [mosim-explained.md](mosim-explained.md) first.

---

## Before we start: the 3 things every helper always gets

Every helper gets a short **job note** (under 4,000 tokens) with:

1. **The house rules:** "Ask in 1–2 lines if you need the user. Say `STATUS: done` when finished. Never
   publish."
2. **The taste cards** that matter for this job (for example, UI work gets the UI, Look, Responsive and Writing
   cards).
3. **Your words, plus what you selected** (a screen and state, a node, a sound event), and anything you dragged in.

Everything else it **asks for** using Mosim's map: `mosim where shop`, `mosim uses moment:crit`.

### The loop behind every request

```mermaid
flowchart LR
  A[You ask] --> B[Mosim writes job note]
  B --> C[Helper works]
  C --> D{Free check passes?}
  D -- yes --> E[Done ✓]
  D -- no --> F[Mosim nudges helper]
  F --> C
```

A nudge is a short note like "text too small on iPhone SE". Mosim nudges up to 2 times. If it's still wrong,
it tries once with a stronger model, then asks you.

### Which brain does the work

| Kind of job | Model | Why |
|---|---|---|
| Plan, design, create something new | **Opus** (strongest) | Thinking pays here |
| Tweak something | **Sonnet** (middle) | Small focused edit |
| Simple data change | **Haiku** (cheapest) | Almost mechanical |
| Draw an image | **Codex** | It draws |

You can change any of these in Settings.

---

## ▶ Play

### Scenario: "Move the title down a bit"

You drag the title in **Scene view**.

```mermaid
flowchart LR
  A[You drag title] --> B[Mosim saves file after 150ms]
  B --> C[Game updates live]
```

- **Helper:** none. **Cost:** $0.
- **Behind the scenes:** the drag becomes a tiny change to `shop.layout.json`. Mosim sends it to the running
  game right away, and **Undo** works.

### Scenario: "The game crashed"

The Console shows a red error, and you click **Ask to fix**. Mosim puts "Fix this error from the game" plus
the error and its stack into the dock. You press send.

- **The helper gets:** the error, the stack (which names the file and line), and the Look, Code and Responsive
  cards. Job: play · tweak (Sonnet).
- **Mosim:** after the fix, runs the game's own checks (typecheck, tests, build). If they pass, it's done.

---

## ◎ Game › Start

### Scenario: "I want a cozy candle idle game, like this one" + a store link

```mermaid
flowchart LR
  A[Bring: idea + link] --> B[Study: learn that game]
  B --> C[Design: draw our game]
  C --> D[You approve board]
  D --> E[Docs written]
  E --> F[Direction cards]
```

| Step | Helper gets | Helper makes | Mosim does |
|---|---|---|---|
| **Bring** | – | – | Only writes down your words and the link. Does no work yet |
| **Study** (Opus) | Your words, where the link points, a checklist | Notes about *their* game in `.mosim/reference/` | Downloads the app with free tools, checks the tables it copied |
| **Design · board** (Opus) | Your words, the study notes | A storyboard: screens, flow, options | Draws it as a canvas. You pin comments and approve |
| **Design · docs** (Opus) | The **approved** board | Short docs, one page per system | Marks them *decided* |
| **Direction** (Opus) | The decided docs | Taste cards (Look, UI, Feel…) | Checks each card is short enough |

- **Behind the scenes:** you talk to each helper in its terminal. If it needs you, it asks and waits.
  **Rule:** numbers come from a real source, or they say "not measured".

---

## ◎ Game › Roadmap

### Scenario: you click "Plan the game"

```mermaid
flowchart LR
  A[Plan the game] --> B[Opus reads decided docs]
  B --> C[Writes roadmap.json]
  C --> D[You edit or Accept]
```

- **The helper gets:** the decided docs, decisions and Direction. Job: game · roadmap (Opus).
- **It makes:** phases (Prototype → MVP → …), releases (v0.1, v0.2…), and features for each release.
- **Mosim:** draws the roadmap. You can change it by chatting or editing inline. **Accept** ends the session.

---

## ◎ Game › Direction

### Scenario: you change "Body text 24 → 28"

- **Helper:** none. It's a kit token, so the change is live, 0 tokens.
- **Mosim:** lists every screen this changes, plus any that now fail the lint.

### Scenario: a helper learns something

A helper notices "reward icons look best at 96px or bigger" and runs
`mosim direction learn ui "Reward icons at least 96 px"`.

```mermaid
flowchart LR
  A[Helper proposes line] --> B[Waits in proposals]
  B --> C{You click ✓ or ✕}
  C -- ✓ --> D[Added to UI taste]
```

From then on, every UI helper gets that line.

---

## ◎ Game › Economy / Progression

### Scenario: "Level 5 upgrade is too expensive"

You change `340 → 250` in the grid.

- **Helper:** none. The game reads prices **by name**, so it updates live.
- **Mosim:** a free simulator plays a pretend player through their first days (30 by default, a setting) and
  shows before and after.
- **If a helper writes `gold += 50` in code:** the free check catches it, and Mosim nudges: "move it to the
  economy file".

---

## ◎ Game › Docs

### Scenario: you edit a *decided* doc

- The Save button reads **Save as decision…**. A decided doc only changes with a decision, so Mosim asks for
  one in a few words (the next id, like G14).
- **Behind the scenes:** the decision goes into `decisions.md`. The Roadmap then shows "Docs changed since the
  plan", with an **Update the plan** button.

---

## ▦ Releases

### Scenario 1: you click "Start v0.2" (planning)

```mermaid
flowchart LR
  A[Start v0.2] --> B[Opus plans]
  B --> C[Tasks with checklists]
  C --> D[You click Build]
```

- **The helper gets:** the release goal, its features, the docs those features name, the Done card, and the
  last release's diary (`log.md`). Job: release · plan (Opus).
- **It makes:** exit lines ("a new player reaches day 2"), and tasks with checklists and "done when" lines.

### Scenario 2: a task runs on the Board — "Daily calendar screen"

```mermaid
flowchart LR
  A[To do] --> B[Building]
  B --> C[Free checks]
  C --> D[Review]
  D -- Accept --> E[Done + log line]
  D -- Comment --> B
```

- **The helper gets:** the task's checklist, why the feature exists, the release goal, the last few log lines,
  and only the docs it needs. Job: release · build (Opus).
- **While it works:** it ticks checklist items, each with **evidence**.
- **Mosim:** runs the free checks, plays the game headless to take screenshots, then puts the task in **Review**.
- **You:** Accept (adds one line to `log.md`) or comment (the **same** helper continues).

### Scenario 3: the helper gets stuck — "Needs a store account"

The helper runs `mosim task block … --fix "add Play account"`, finishes everything else, and stops.

```mermaid
flowchart LR
  A[Helper blocks] --> B[Task shows Blocked]
  B --> C{You}
  C -- Fixed, continue --> D[Same helper goes on]
  C -- Approve anyway --> E[Done, noted in log]
```

### Scenario 4: Ship

- Mosim checks the exit lines it can measure, and you tick the rest.
- **Ship** opens Build with the version and "What's new" notes already filled in.

---

## 🎚 Configs

### Scenario: "Jump feels floaty"

You slide **Jump height** from 300 to 240.

```mermaid
flowchart LR
  A[You slide knob] --> B[config/player.json saved]
  B --> C[Game changes instantly]
```

- **Helper:** none. **Cost:** $0.
- **Scenarios:** **Show me** jumps the game straight to a situation (like "Boss fight") so you can test it.
- **Knob first:** if you type "jump feels floaty" in the dock and a knob matches, the dock points you to the
  knob instead of starting a helper.
- **If you ask a helper to tune it:** config · tune (Sonnet) changes **values only, never code**.
- **If there's no knob for it yet:** ask "add a knob for wall-jump". A helper (config · knob, Sonnet) adds the
  value with plain words and a scenario, and makes the code read it. A new slider appears.

---

## 🖼 Art

### Scenario: "Make this gem icon shinier"

You type the change in the image's viewer and press **Redraw**, or drag the image into the dock.

```mermaid
flowchart LR
  A[Your change] --> B[Sonnet writes v2 request]
  B --> C[Codex draws]
  C --> D[Sonnet looks, redraws if off]
  D --> E[Old and new side by side]
```

- **The helper gets:** the request, its references, the slot it fills (size, what it means), and the Look and
  UI cards. Job: art · redraw (Sonnet). It sends the request to **Codex** with `mosim art start`.
- **Mosim:** keeps the old version, so you can compare them side by side.

---

## ▢ UI

### Scenario: "Price text is cut off on small phones"

You're on `shop`, state `long`, device iPhone SE. The red lint mark says `text.overflow`.

```mermaid
flowchart LR
  A[Your words + screen chip] --> B[Sonnet tweaks layout]
  B --> C[Lint on every phone]
  C -- clean --> D[Done ✓]
  C -- fails --> B
```

- **The helper gets:** a target chip `ui:shop@long` (the screen and state you selected), the screen's current
  lint issues, 1–2 starred example screens, and the UI, Look, Responsive and Writing cards. Job: ui · tweak
  (Sonnet).
- **No helper at all for plain value changes:** "set title size to 48" is done by Mosim directly, for 0 tokens,
  with Undo.
- **Behind the scenes:** the lint runs the game's **own layout engine** for every screen × state × device,
  free. Mosim saves files before the edit, so **Undo** works.
- **If you said "*always* make buttons fit their text":** the dock offers to save that to Direction.

### Scenario: "Make a new settings popup" → ui · create (Opus)

The helper builds it from kit pieces, with `default` and `long` states, and wires it into the code.

---

## ✦ Feel

### Scenario: "Crits should feel punchier"

- **The helper gets:** the `crit` moment's feel file, where the game plays it, and the Feel and Look cards.
  Job: feel · tweak (Sonnet).
- **It changes:** shake, flash and hit-stop numbers on the timeline.
- **For "less shake everywhere":** it suggests the **global shake knob** instead of editing 40 files.
- **Free check:** if a helper makes particles directly in code, Mosim nudges: "move it into a feel file so it
  shows in Play's Scenarios".

---

## ☺ Animation

### Scenario: "Make the knight's attack snappier"

```mermaid
flowchart LR
  A[Your ask] --> B[Opus edits move]
  B --> C[Mosim draws contact sheet]
  C --> D[Helper looks + fixes]
  D --> E[Move checks: foot slide, loop, pop]
```

- **The helper gets:** the character's body and moves as short text, and the Look and Feel cards. Job:
  animation · move (Opus), or polish (Sonnet).
- **Mosim:** draws the poses as pictures so the helper can **see** them, and runs free move checks. These are
  only warnings; they never block.

---

## ♪ Audio

### Scenario: "A soft wooden tap for buttons, 3 versions"

- **The helper gets:** the `ui.tap` event and the Audio and Feel cards. Job: audio · create.
- **It runs** `mosim gen …`. **Mosim** makes the paid ElevenLabs call with **your key**; the helper never sees
  the key.
- **Behind the scenes:** the cost goes onto the session's bill, and the files land on the sound event.
- **Free check:** loudness across events, sounds never played, files missing.

---

## ◐ Studio

### Scenario: "Make 5 store screenshots for iPhone"

- **The helper gets:** the pitch and the Look and Writing cards. Job: studio · create (Opus).
- **Mosim:** captures from the real game on the chosen device.

---

## ⚑ Live ops / $ Monetization

### Scenario: "Give 100 gems to player X"

You click an action on the panel. The actions are whatever your game defines; "Grant gems" is just an example.

```mermaid
flowchart LR
  A[Click action] --> B[Preview: what will change]
  B --> C{Confirm?}
  C -- yes --> D[Game's code runs it]
```

- **Behind the scenes:** the action runs twice. First as a dry run that only shows what would change, then for
  real when you confirm. Every confirmed action is logged.

- **Helper:** none. The panels are the game's own, described in JSON, and Mosim draws them.
- **To add a panel:** ask "add a panel for today's purchases" → liveops · view (Sonnet). It writes the panel
  JSON, and Mosim draws it.

---

## 👥 Retention

### Scenario: "Where are players quitting?"

```mermaid
flowchart LR
  A[Bots + fake players play] --> B[Funnel: biggest drop]
  B --> C[Leak: level 3, Impatient players]
  C --> D[Fix: knob or helper]
  D --> E[Split test A vs B]
```

- **Free:** fake players (just numbers: skill, patience…) and bots play the game headless, with no AI.
- **It finds:** "Impatient players leave at level 3."
- **The fix:** you pick the leak. retention · fix (Opus) fixes **values first, code only if no knob can**. The
  helper never runs the simulations itself; Mosim runs them and adds the result to its note.
- **The rule:** it shows only measured numbers with their source, and "not measured" otherwise.

---

## ⬢ Build

### Scenario: "Build for Android" fails

```mermaid
flowchart LR
  A[Build] --> B{Works?}
  B -- no --> C[Sonnet fixes with the log]
  C --> A
  B -- yes --> D[Size report + run on phone]
```

- **The helper gets:** the target, the failed build log, and the platform's rules. Job: build · fix (Sonnet).
- **Mosim:** the real check is rebuilding.

### Scenario: Publish to Google Play

- A helper (build · pipeline, Opus) **writes** the publish steps.
- **Mosim:** dry-runs every step and shows you a preview.
- **Only you** press **Apply**. Helpers are blocked from publishing, three times over: the rules, the
  permission settings, and a command guard.

---

## ⌘ Agents

### Scenario: "Why did that cost $3?"

- Open the session to see every message, tool call and file changed, plus the **job note** it was given.
- **Cost** is broken down by day, model and job, and counted live as tokens and paid calls happen.
- **Behind the scenes:** each session is a folder in `.mosim/local/sessions/<id>/` with its record, events
  and before-files for undo.

---

## ⚙ Settings

### Scenario: "Use Sonnet for release builds to save money"

- Change release · build to Sonnet. Every future job of that kind uses it.
- **Keys:** they live in your computer's keychain and are never given to helpers.

---

## Cheat sheet

| You do | Helper? | Cost |
|---|---|---|
| Drag, slide, edit a number or token, or a plain value ask in the dock | No | $0 |
| Click a live-ops action | No | $0 |
| Retention sims and bots | No | $0 |
| Free checks and lint | No | $0 |
| Tweak by chatting | Sonnet | Low |
| Create something new | Opus | Medium |
| Plan the game or a release | Opus | Medium |
| Draw, generate sound or video | Codex / paid service | Per item |
