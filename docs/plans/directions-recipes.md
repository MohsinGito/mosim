# Directions: recipes the user shapes and every agent follows

Status: built (steps 1 to 7, 2026-12-07). Step 8 dropped: the user reviews each moment themselves. Step 3 tried on Claw x Crown (all 7 directions rebuilt as 71 recipes; `fight.hit` rebuilt from `feel/hit`, before/after strips taken); found: `mosim show moment:` can't show a game that plays its moments with its own code; a scenario strip works. Built differently from the text: `direction.state` and `blueprint.state` are live topic parts (`direction`, `blueprint`) rather than one-shot RPCs, so the screens follow agents' writes; a recipe page opens with `recipe.open` (puts its cards on its board), and `recipe.effort` / `recipe.build` back the effort and the one button; a doc, a recipe and the game board open as tabs beside Directions and Blueprint (like Animation), a doc as its words on the left and its board as the canvas (the old reader, side preview, outline, decisions view and the decided-doc gate are gone) · design final · mock: `.mockups/design-tab/` · decisions: `docs/reports/directions-recipes-renderer-decisions.md` · goes with `docs/plans/show-renderer.md` and `docs/plans/board-cards.md`

## Why

In Claw x Crown the feel guide is long and good: an 8-step recipe for a hit, measured from the reference game.
The agent that built Fights never opened it, and the hit it made is thin. Three things in Mosim caused that:

- **The guide never reached the agent.** A brief lists only the cards of the tab the job started from
  (`prompts/brief.rs`, `job.direction` or the section's `direction`). A release build gets Done, Code and
  Pitch. A task with `[feel]` lines still gets no Feel card. A card's own `applies` field is read by nothing.
- **A direction is one long page.** "How a hit plays" sits in the middle of 25,000 characters about buttons,
  rewards and popups. Nothing ties one moment in the game to the part of the page that describes it.
- **Nothing knows what was made from what.** When the user changes their mind, no one can say which moments
  were built on the old decision.

And the user has no good place to shape any of this. Directions today is a look sheet and a list of short
texts. There is nowhere to drop a clip and say "like this". Design's other half, the docs, is a side list of
folders that grew piece by piece, and finds the tasks built from a doc partly by matching its title in their
text.

This plan gives each direction **recipes**: one per kind of moment or thing, built by Mosim from what the user
brings, handed to the agent that builds that thing, and kept up to date in one place. And it makes each
direction **a skill**: one per direction, there in every session, so any agent working on that part of the game
can load it, whether it is building a release task or was just asked something in chat.

The Design tab is rewritten, not patched: the old screens, the look sheet and the code only they used are
deleted, and both halves read from one place in the engine (see "The rewrite").

Rules it follows: the user brings and decides, the agent does the work. Tools and information, never checks or
gates on the agent's work. Each fact in one place. Nothing shown as a fact when it's a guess. Minimal UI.
Everything stays in `.mosim/`.

## What the user sees

The mock in `.mockups/design-tab/` is the target. In short:

**Design has two tabs: Directions and Blueprint.** Directions opens first. Both are laid out like Animation
and Study: a top row (the two tabs, then any open ones, and the main button **Bring anything**), a bar of
tabs with counts, then a grid of picture tiles. No side list.

**Directions** (`directions.html`)

- The bar: search, then the directions as tabs with their counts: All, Look, UI, Feel, VFX, Animation, then
  any the game added. A yellow dot on a tab means a question is waiting there. A **+** after them adds Sound,
  Writing or a new name.
- **Bring anything** (top right, the same in both tabs) opens one box: drop a video, a screenshot or a game,
  paste a link, or type a thought. Mosim sorts it into the right direction, or into Blueprint, and works it
  into recipes.
- On a direction: its few-line summary (today's card) with **Edit**, then one slim row, "2 questions for you",
  that opens to the questions with their buttons: a new step found in a clip (Keep / Skip), a note that goes
  against an older decision (which one stays?), a picture it can't place (which direction?).
- **Recipes** as tiles: a small picture of the moment above its steps as thin bars, the name, and the effort.
  A yellow note says what needs doing ("2 to refresh", "3 steps not built"). **All** shows every direction in
  rows of a few tiles each. There is no look sheet: the look lives in Look's few lines and its recipes.

**A recipe** (`recipe.html`): a board, the same board Mosim uses everywhere else. The board's own changes
(cards, clips, the + and the field) are in `docs/plans/board-cards.md`.

- Three cards Mosim keeps up to date from the recipe:
  - **Show**: the clip the user brought beside their own game, with one play button.
  - **Steps**: every step in order, a thin bar for how long each part lasts, yellow for a step that is not in
    the game yet, and "a guess" on a step Mosim guessed.
  - **How it's made**: the pattern, the art it uses (marked when still to be made) and how the code plays it.
- What the user brought for this recipe sits on the board as their own things: clips, pictures, sticky notes,
  each with a line from Mosim on what it did with it.
- Mosim's questions are on the board with answers to tap: three looks for the burst as small pictures, or
  whether to keep a guess.
- One bar at the bottom: **+** to add anything, and one field, "Tell anything, or drop a file here".
- Top right: **Effort** (Light, Solid, Showpiece) and one button, which reads **Build the N missing steps** or
  **Refresh N moments** depending on the state.

**Blueprint** (`blueprint.html`, today's Docs) is everything the game is: the big picture, features,
mechanics, story, content. It reads the game's `docs/` as they are; nothing moves on disk.

- The bar: search, then **Overview**, one tab per docs folder with its count (Features, World and story,
  Content… whatever folders the game has, in today's order), and **Rules**.
- **Overview**: the game in one card (the brief's opening and a few key facts), **The game board** (the design
  board, where the game was drawn and "This is my game" is said), the latest decisions and the open questions.
- **A folder**: its docs as tiles, grouped by the release whose tasks build them (all of them). A tile shows the first picture on the doc's board, its name, and its state from those tasks
  (Not started, Building, Waiting for your review, Built). Docs no task names sit under **Not planned yet**.
- (Built differently: clicking a tile opens the doc in its own tab.) Clicking a tile opens it on the side: the doc's opening lines as written, the screens on its board, and the
  recipes it names ("How it looks and feels"). **Open the full doc** opens the doc page: today's reader and
  editor, with its own board, as now.
- **Rules**: Pitch, Code, Responsive and Done, the short cards every agent reads, each with **Edit**.
- Numbers stay in the Economy and Progression tabs; an economy doc links there.
- Empty game: one line and two buttons, **Bring anything** and **Interview me**.

## Which directions

| | Directions |
|---|---|
| **Every game has** | Look, UI, Feel, VFX, Animation |
| **Add when the game needs it** | Sound, Writing |
| **Or make a new one** | any name: Levels, Story, Camera… |

- The user adds one from **+ Add direction**. An agent can add one too, by writing its card
  (`.mosim/direction/<id>.md`), the way custom cards already work. Nothing asks first.
- VFX and Animation become built-in cards. Sound keeps the card id `audio`. A game that already wrote Sound or
  Writing shows them as directions, as today.
- Pitch, Code, Responsive and Done are not directions: they say how the game is made, not how it looks or
  feels. They stay short cards that briefs read, get no skill, and show in Blueprint under **Rules**. Which
  built-in card is a rule is a list in the engine; every card a game or agent adds is a direction.

## A direction is a skill

Each direction becomes one skill, `direction-<id>` (`direction-feel`, `direction-vfx`). It sits with Mosim's
other skills in `.mosim/local/agents/skills/`, so every session has it: a release task, a chat, a fix. The
agent loads it by its description, the same way it loads `mosim-feel` today.

A skill is short and has three parts, each from one place:

1. **Its description**, the line that makes an agent load it. The direction's agent writes it into the card's
   frontmatter (`skill:`), naming the real things this game has: "Claw x Crown's feel: hits, crits, skill
   casts, the chest opening, the level-up. Load before making or changing any of them." Until one is written,
   the line is "<Title> direction for this game. Load before making or changing its <title>."
2. **The direction in a few lines**: the card's body, as today.
3. **Its recipes, one line each**: name, effort, what it is in a sentence, `recipe:<card>/<id>`. Then the same
   short part in every direction skill: `mosim recipe show` for the full recipe, its board as the place to
   start, `mosim show … --beside` to see the reference beside the game, and `full/<card>.md` for the long
   background.

Mosim puts the three together when it writes the skills at the start of each session (`install.rs`, which
already does this for the others), so the list of recipes is never older than the files. The skill points and
never pastes a recipe: a page that keeps growing is the long guide no one read.

A Feel recipe like "Run attack" names the VFX, Animation and Sound recipes it uses, so whichever skill an agent
opens first leads it to the rest.

When the user asks for the game's own agent files, the direction skills go to `.claude/skills/` and
`.agents/skills/` with the others.

## A recipe

One file per recipe. The step fields `t`, `duration`, `target` and `label` are the same ones a feel layer
uses, so a recipe and a built moment line up on the same timeline.

```json
{
  "id": "run-attack",
  "direction": "feel",
  "name": "Run attack",
  "words": "The hero dashes in and hits, and the enemy feels it. No shake, a quick camera punch instead.",
  "effort": "showpiece",
  "steps": [
    { "id": "cast-ring", "t": 0, "duration": 150, "target": "hero", "label": "Cast ring",
      "what": "a gold ring under the hero's feet", "source": "reference" },
    { "id": "punch", "t": 470, "duration": 90, "target": "camera", "label": "Punch",
      "what": "12 px toward the hit, back in 2 frames", "source": "user",
      "sizes": { "elite": "15 px", "boss": "18 px, and the screen darkens a little" } }
  ],
  "lines": ["Never shake in a fight."],
  "uses": ["vfx/burst", "animation/hero-dash", "audio/hit"],
  "made": {
    "pattern": "A hit in five beats. Many small effects stack on one moment, each starting at its own time.",
    "art": [{ "name": "Slash arc" }, { "name": "Burst", "src": "assets/vfx/burst.png" }],
    "code": "One feel file plays every step at its time. The camera punch and the white flash are done in code."
  },
  "examples": [{ "ref": "brought:run-attack-clip", "mark": "this" }],
  "from": ["brought:run-attack-clip", "brought:no-shake", "reference/sword-x-staff/anim/README.md"],
  "log": [{ "at": "2026-12-06", "by": "user", "text": "Camera punch on the hit, no shake." }]
}
```

- `source` is `reference` (measured, with where), `user` (their pick) or `guess` (Mosim's). The page shows it
  on every step.
- A Look, UI or Writing recipe ("Monsters", "Buttons") has no steps. It is `words`, `lines` and `examples`
  (pictures marked "this is it" or "not like this").
- `uses` names the recipes in other directions this one is made of. Optional.
- `made` is how it gets built, in plain words: the pattern, the art and the code. The agent that builds or
  refreshes the moment keeps it current, and the How it's made card shows it. An art entry with no `src` is
  still to be made.
- Every text field is free. Mosim draws what is there and judges none of it.
- A recipe's **version** is a short hash of its words, effort, steps, lines and examples, made the way a board
  item's is (`board::item_hash`). `made` is not in it: it records how the decision was built, not the decision.

## Files

```
.mosim/direction/<card>.md                    the direction in a few lines; frontmatter gains `skill:`
.mosim/direction/full/<card>.md               unchanged: the long background, for agents
.mosim/direction/recipes/<card>/<id>.recipe.json   one recipe
.mosim/direction/recipes/<card>/<id>/         the frames a recipe was measured from (small pictures)
.mosim/direction/recipes/<card>/<id>/board/   the recipe's board (board key `recipe:<card>/<id>`)
.mosim/direction/brought/                     what the user brought: clips, pictures, notes (<id>.md)
.mosim/direction/brought.json                 the list: id, kind, title, direction, when
.mosim/direction/proposals.json               unchanged file; an entry can now name a recipe and carry answers
.mosim/direction/made.json                    built thing → the recipe and version it was made from
.mosim/local/agents/skills/direction-<card>/SKILL.md   written by Mosim each session, never edited
```

A studied game is not copied. It stays in Study, where it already lives (`.mosim/reference/<id>/`).

## How an agent gets a direction

This is the heart of the plan. Two ways in, and neither is a rule the agent must follow:

- **The skills, always.** Any session can load `direction-feel` when it works on a hit, from a release task or
  from a chat. This is what keeps work done outside a plan in line with the game.
- **The task, when there is one.** The planner names the skills and recipes for each task, so a build agent is
  pointed straight at them.

Then four small links, each one a fact someone wrote down, never a guess from names.

1. **A task names its directions and recipes.** Task frontmatter gains `directions: [feel, vfx, animation]`
   (the skills to use, for reference) and `recipes: [feel/run-attack, feel/crit]` (the exact moments, when a
   recipe exists). The planner puts them there; it sees what exists with `mosim recipe list`. `mosim task show`
   prints them.
2. **The brief points at them.** In `prompts/brief.rs`:
   - The cards in a brief become the job's own plus the task's `directions`, and the brief names their skills.
     The dead `applies` field is removed.
   - Next to each target with a recipe, one line: the recipe's name, its effort, how many steps, its file, and
     `mosim show … --beside` to see the reference next to the game. Today a moment gets no such line; screens
     and configs already do.
   - The same line names the recipe's board, `mosim board status recipe:feel/run-attack`, as the place to
     start. That one command shows the cards, everything the user brought and said, and what changed since
     this agent last looked.
   - The brief points; it never pastes the recipe.
3. **A built thing names its recipe.** A feel, actor or screen file says `"recipe": "feel/run-attack"`, the way
   it already says `"see": "<scenario>"`. A layer made for a step says `"step": "cast-ring"`. Steps done in
   plain code are listed in the file's `"steps"`. The index reads these as it reads `"see"`
   (`crates/index/src/content.rs`).
4. **Mosim notes the version.** When an agent's session ends having changed a file that names a recipe, Mosim
   writes that recipe's current version into `made.json` (where a session's touched files are already
   gathered, `daemon/sessions.rs`). A hand edit by the user doesn't change it.

From links 3 and 4 Mosim can say, without judging anything:

- which moments use a recipe ("Used in your game"),
- which were made from an older version (the yellow dot, "Refresh N moments"),
- which steps no moment names yet ("not built yet").

**Skills.** Agents already load skills on their own: the Fights agent opened `mosim-feel` 13 times. What it
lacked was the game's own feel. The direction skills carry that. The tab skills (`mosim-feel` and the rest)
keep teaching the tools, and each gains one line: this game's direction is in `direction-<id>`.
`sections/game/recipes.md` (a guide beside the game skill) says how to write a recipe and a skill description.

**Commands.**

```
mosim recipe list [<direction>]      each recipe: effort, steps, where it's used, what is older or not built
mosim recipe show feel/run-attack    the recipe in words, step by step, its file and its board
```

Agents write recipe files directly. To ask the user something, an agent puts a `question` on the recipe's
board, as on any board; the tapped answer goes back to the session. Open questions also show on their direction's
page. `mosim direction learn` stays for one-line taste.

## How recipes get made

No new kinds of job. Two jobs the Game tab already has change what they produce:

- **`game.direction`** ("Write Direction") becomes the sorter. Given what the user brought, it looks at each
  thing (`mosim show clip:…`), decides which direction it belongs to, adds or updates recipes, and asks when
  it can't tell or when the new thing goes against an earlier decision. It also turns an existing
  `full/<card>.md` into recipes, which is how a game that already has directions gets its first ones. Each time
  it changes a direction, it keeps the card's `skill:` line true to what the direction now covers. When
  something fits no direction, it may add a new one.
- **`game.explore`** ("Explore options") becomes the recipe board's conversation. What the user types in the
  board's field goes to it. Its options come back as questions on the board, one to three pictures to tap,
  and each pick is written into the recipe.

The design board's docs job (`sections/design/docs.md`) writes recipes as well as cards when the user says
"This is my game".

**Bring anything.** A drop, a paste or typed words are saved into `.mosim/direction/brought/` and added to
`brought.json`. Big files stream in the way Study's drops do (`PUT /upload/<project>` in `core/server.rs`,
which today always makes a Study source; it gains a "for Directions" target). Then a fresh `game.direction`
session starts with those items as its targets, and puts each one on the board of the recipe it belongs to.
A thing dropped straight onto a recipe's board is already in the right place: it stays there as a board item.

## Effort

Effort is the user's answer to "how much should this moment get". It guides planning; it blocks nothing.

**How the planner plans a release with it** (`sections/release/plan.md`). For each task it writes which
directions the work touches (`directions:`), so the build agent knows which skills to load. Where the game
has a recipe for a moment in the task, it names it (`recipes:`) and lets the recipe make the task precise: its
steps become the checklist lines, and its effort decides where the work goes. Where there is no recipe yet, the
direction skill is the reference, as today's cards are.

| Effort | What the planner does with it (`sections/release/plan.md`) |
|---|---|
| **Light** | Rides along in the task that builds the mechanic. |
| **Solid** | Its own checklist lines in that task, naming the recipe. |
| **Showpiece** | Its own task after the mechanic works, in a fresh session whose only job is that moment, built next to the reference with `mosim show --beside`. |

This replaces splitting a task among helper agents. One agent writes; a fresh session per job, as everywhere
in Mosim.

The planner's example line "done when: `moment:x` has feel and sound" goes. A feel line is ticked with the
strip from `mosim show`, put on the task's corner of the board, so the user reviews a picture and not a claim.

## The rewrite

Design is rebuilt from the mock, not patched. Old screens are deleted, not hidden or redirected.

**One place for each half, in the engine.** The UI only draws; the CLI and the skills read the same thing.

- `direction::state` → every direction (its card, recipes with their state, open questions), the rules
  cards, and what the user brought. One RPC, `direction.state`. The direction skills and `mosim recipe list`
  are made from the same function.
- `blueprint::state` → the overview (brief, key facts, decisions, open questions, the game board), each docs
  folder with its docs, and for each doc its first board picture, the recipes it names and its state from the
  tasks that name it. One RPC, `blueprint.state`.
- A doc's tasks are only those whose `touches` say `doc:<id>`. Today's extra matching on a doc's title and
  decision ids in a task's text (`linkedTasks` in `Docs.tsx`) goes.
- **Bring anything** is one RPC, `design.bring`, for both tabs: it saves what came in to `brought/` and starts
  the sorter session. Uploads go through the same `PUT /upload` as Study's.

**Routes** (area id `design`): `#/design` (Directions, All), `#/design/<direction>`,
`#/design/<direction>/<recipe>` (the recipe board), `#/design/blueprint`,
`#/design/blueprint/<folder>`, `#/design/blueprint/rules`, `#/design/doc/<doc id>`, `#/design/board`.

**Goes**

- The look sheet, everywhere: the Look view (`DirectionsArea.tsx`), the "look sheet" part of the design job
  (`sections/design/docs.md`, `section.json`, the prompts in `crates/engine/src/design/mod.rs`) and the kit
  part of `sections/mockup-skill.md`. Mockups start from the Look and UI direction skills instead. Games keep
  their old `mockup-kit.html` on disk; nothing reads it. (The Animation tab's look sheets for character parts
  are a different thing and stay.)
- The old Design screens: `DocsArea.tsx`, `DesignHome.tsx`, `DirectionsArea.tsx` and its Rules view,
  `DesignPart.tsx` (its doc page is rebuilt), `NavGroups.tsx`, `docGroups.ts`, and whatever only they used.
- The hidden `game` area and its redirects (`GameArea.tsx`, its line in `app/areas.ts`).
- The card's `applies` field, and `linkedTasks`' name matching.

**Stays and moves in**: the doc reader and editor, decisions and search (`Docs.tsx`), the design board
(`DesignBoard.tsx`), each doc's board (`PartBoard.tsx`), and the board itself (`releases/board/`, including
`mockupKit.ts`, which is how any mockup on a board talks back, not the look sheet).

## What must keep working

- **Games with no recipes** behave as today, plus a skill per direction made from the cards they have.
- **Briefs** still read cards and goldens; they gain cards and lines, and lose nothing.
- **`mosim direction learn`** and Keep / Skip: unchanged. They show with the questions on their direction.
- **Goldens:** shown as "this is it" examples on their direction's page.
- **Reskin, the roadmap, intake's question bank and the index** read cards by id (`direction:<id>`); card files
  don't move.
- **Links:** `direction:<id>` opens that direction, `doc:<id>` that doc. `recipe:<card>/<id>` is new.
- **Every Design ability**: the design board and "This is my game", each doc's board, the doc reader and
  editor, decisions, search, Interview me. They move into the new screens; none is dropped.

## What this plan does not add

- No check that a moment matches its recipe. "Older" and "not built yet" are labels the user sees.
- No matching by names or wording. Every link above is something an agent or the user wrote on purpose.
- No rule that an agent must load or follow anything. The skill and the recipe are there and easy to see.

## Steps

Each step leaves Mosim working. Steps 1 to 3 need no new screens.

1. **Recipes and direction skills exist.** VFX and Animation as built-in cards, the card's `skill:` line, the
   recipe file format, reading them into the Direction state (`direction.rs`, a `recipes.rs` beside it, types
   exported for the UI), the version hash, `recipe:` as a thing Mosim can link to, `mosim recipe list` /
   `show`, and `install.rs` writing one `direction-<id>` skill per direction.
2. **Agents get them.** The brief changes, `directions:` and `recipes:` on tasks, `"recipe"` / `"step"` in
   content files and the index, `made.json`, and the guides (`sections/feel`, `game`, `release/plan.md` and
   `build.md`, `mosim-skill.md`). Done when a test with a fake agent shows a release build task with
   `directions: [feel]` getting a brief that names `direction-feel` and its recipe, and a plain chat session
   having `direction-feel` in its skills.
3. **The first real proof.** On Claw x Crown: `game.direction` turns `full/feel.md` into recipes, then
   `fight.hit` is rebuilt from its recipe with `mosim show` (needs steps 1 to 4 of the renderer plan). The
   before and after strips go to the user. This is where we learn if the idea works, before any screen is
   built.
4. **The Design rewrite.** `direction::state`, `blueprint::state` and their RPCs; the new Design area with
   Directions and Blueprint as in the mock, and the doc page; everything under "Goes" deleted in the same
   change, with `sections/mosim-skill.md`, the design and mockup guides updated. Done when every Design
   ability in "What must keep working" works from the new screens and `npm run lint && npm run typecheck &&
   npm test` and clippy pass.
5. **Bring anything and the questions.** The brought folder and list, the box, the sorter session, and the
   open questions from recipe boards listed with their buttons.
6. **The recipe board.** The board key `recipe:<card>/<id>` (one arm in `dir_of`), a recipe as something the
   Steps card can show, the `made` part and the How it's made card, the Show card with the clip beside the
   game, and the board's field going to the recipe's session. Needs steps 1 to 5 of the board plan.
7. **Planning by effort, and the one button.** The planner guide, and "Build the N missing steps" /
   "Refresh N moments", each starting a fresh feel session with the recipe and the moments as targets.
8. **Dropped: a second agent that plays and reports.** The user decided (2026-12-07) to be the reviewer: they
   look at the strip beside the reference on the task's corner of the board, which is more accurate than a
   second agent's read. No extra session per Showpiece task.

`sections/mosim-skill.md` is updated in every step that adds, moves or renames something the user sees.

## Order with the renderer and the board

1. Renderer steps 1 to 4 (one helper, `mosim show`, exact time).
2. Recipes steps 1 to 3 (agents get recipes; the proof on Claw x Crown).
3. Board steps 1 to 4 (the field, the +, clips, cards). They wait on nothing and can run earlier.
4. Renderer steps 5 to 8 (moves, clips, numbers, in the app).
5. Board step 5 (the Show card).
6. Recipes steps 4 to 8 (the screens).

The first two blocks already change what agents make. The screens come after the idea is proven.

## Open questions

- **Clips and git.** Videos are big. My pick: the video stays on the user's machine (as Study's inputs do), and
  the recipe keeps the few frames it was measured from, so the reference side still shows for anyone.
- **The second agent (step 8).** Settled: no. The user reviews.
- **Names.** "Recipe", Light / Solid / Showpiece, and `direction-<id>` for the skills.
- **Old docs that repeat each other** (how a hit feels written in five docs): the sorter can move such text
  into recipes when the user asks. Not done on its own.
