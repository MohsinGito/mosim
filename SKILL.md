# Klin

Klin is an AI game engine: one editor app runs a game project end to end. Claude codes, Codex draws, Kineto animates,
ElevenLabs makes sound, Seedance films. It runs any game that has a `klin.json`.

**Every time Klin is asked for, start the app** from the game folder, then paste the URL:

```bash
<klin>/bin/klin            # starts it if needed and opens http://localhost:4800
<klin>/bin/klin serve      # same server in the foreground (PORT= to change)
```

**Projects** (like an editor's Open Recent): `klin` opens the current folder's project, else the most recent one, else a
welcome page. `klin <folder>` opens any folder (offers to set it up), `klin init [dir] [name]` sets one up.
In the app, ⌘O or the project name atop the Project panel switches project; switching restarts the server on that game.
Recent projects live in `~/.klin/projects.json` (`server/projects.ts`); `server/welcome.ts` serves the page with no project open.

## Layout

| Folder | Does |
|---|---|
| `server/` | Bun server. `project.ts` finds the game and resolves every path from its `klin.json`; `projects.ts` keeps recent projects. |
| `ui/` | The editor app (Vite + dockview): project tree, centre tabs, agent dock, agents console. Built to `ui/dist` on start. |
| `agents/` | `claude.ts` (every `claude -p`), `art.ts` (Codex start/wait/trim/pack), `guard.ts`, `transcripts.ts`. |
| `stages/` | Version runs: plan, build, QA, fix. `job.ts` runs one app job. |
| `modules/` | `kineto/` (bones, editor, runtime), `art/`, `audio/`, `studio/`, `liveops/`, `feel/` (VFX and feedback sequences: runtime, presets, guide), `klin_env.py` (keys for Python). |
| `prompts/` | `jobs/base.md` (shared toolkit) + one per job; `versions/` for stages. Prompts never name a game or path. |
| `skills/` | Stubs for a game's `.claude/skills`: `klin skills` installs them. |

## A game's klin.json

Lives at `<game>/.klin/klin.json` (or `<game>/klin.json`). `.klin/` has its own `.gitignore` (`*`), so it stays out of git. Keys, all optional except `name`:
`slug`, `data`, `plans`, `docs`, `gate` (commands), `dev.server|client` (`cmd`, `port`), `qa` (`adapter`, `designWidth`, `notes`),
`notes` (`plan`, `build`, `art`), `art` (`requests`, `png`, `sheets`), `audio.dir`, `characters` (`source`, `shipped`),
`studio` (`profile`, `library`), `feel.dir` (sequences, default `art-source/feel`), `liveops` (adapter path).

- Style guide: `.klin/style/style.json` + `refs/` (Style tab). Every job prompt gets it as `{{STYLE}}`.
- Live effect previews: the game's dev page loads `http://localhost:4800/klin-feel.js`; the Feel tab's "In game" plays through the Play tab.

- Game code Klin needs lives in the game: QA sign-in adapter (`setup({ context, page, player })`), live-ops adapter, notes.
- Example: Little Wick's `.klin/klin.json`, `.klin/adapters/`, `.klin/notes/`.

## CLI (from a game folder)

```bash
klin stage plan|build|qa|fix V4 [--all] [--phase N] [--commit] [--items 1,2] [--model id]
klin art start|wait <slug>...      # wait: exit 0 ok, 2 failed, 3 still running
klin kineto <cmd>                  # rig, motion, lint, render, ship…
klin ops <cmd>                     # live ops; writes are dry runs until --yes
klin skills                        # install skill stubs into .claude/skills
```

- Keys: one file, `<klin>/.env`. Set them in Setup. Every agent and script inherits them.
- Progress: `<data>/<V>/` per version, `<data>/jobs/<id>/job.json` per job (`step`: running, waiting, done, failed).
- A job that ends without `STATUS: done` waits; the user's reply resumes the same session.

**It never releases.** Agents can't push, PR, deploy, upload or submit (`agents/guard.ts`).

## Answer the user

- **"Where's it at?"**: `<data>/<V>/state.json`, `<data>/jobs/*/job.json`.
- **"What did it cost?"**: `bun <klin>/stages/cost.ts [V3]` (versions; jobs keep their own `cost`).
- **"Why did it stop?"**: the `note`, then the matching log. Plain words, suggest a fix.
- **Something missing?** Setup lists tools, installs them and saves keys.

## Gotchas

- UI changes: the server rebuilds `ui/dist` on start when sources are newer. `bun run dev` serves the UI on :4801 with hot reload.
- One Kineto editor per page: its shortcuts only act while the pointer or focus is in its panel.
- QA leaves the game's dev servers running.
