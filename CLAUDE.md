# CLAUDE.md

Mosim is an AI game engine editor. Rust (Cargo) + TypeScript (npm) monorepo.

## How to talk to the user (always)

- The user is **not technical**. Talk like you would to a friend who doesn't code.
- Use **very few lines**: 1–3 short sentences is the normal reply.
- Use **easy everyday words**. No jargon, no file paths, no code, no error dumps unless asked.
- Say what you did and what it means for them. Skip how it works inside.
- If you need a choice from them, ask one simple question.

## Where things are

- `crates/` — Rust: `core` (the background app/daemon), `cli` (`mosim` command), `engine`, `project`,
  `index`, `intake`, `build`.
- `apps/web` — the editor UI (React). `apps/desktop` — the Electron app.
- `runtime/` — game runtime, including the 2D rig.

## Commands

```sh
npm run dev          # run the desktop app
npm run dev:web      # run in the browser
npm run gen:types    # regenerate UI types from Rust
```

Before calling a change done: `npm run lint && npm run typecheck && npm test`.

## Keep Mosim simple (read before adding anything)

Mosim runs agents through harnesses (Claude Code, Codex…), not raw model APIs. They are smart, they can see
their mistakes and fix them. Mosim's job is to hand them the right **tools and information**, then get out of
the way. We keep falling into the trap of adding checks; don't.

- **No new checks, gates, validators, nudges or "rejects"** on agent work. Before writing one, ask: does
  something actually break without it (the game won't build or run, a file can't be read, a screen can't
  draw)? If not, leave it out. "The agent might do it wrong" is not a reason; it can fix it later.
- **Never match on names or wording** to decide if work is done (exact ids, keywords in a task line, file
  naming). Names vary; guessing from them blocks good work.
- **Style and taste are not errors.** Font sizes, button sizes, where numbers live, missing descriptions:
  at most a note the user can see, never something that blocks or nags the agent.
- **Missing something? Add a tool or info, not a rule.** A command that shows the state (shot, status, list,
  board) beats a check that judges it.
- **Smallest change that works.** No extra layers, options, fallbacks or "just in case" code. Delete before
  you add. If a fix needs a new system, ask first.
- **Fix the real cause once**, in the place it lives. No patches on top of patches.

## Core rules

- Make agents more capable, never more boxed in: give them tools that help them see and show their work
  (shots, status, boards), not guardrails, gates or extra checks on their work. A rule or check that makes the
  agent follow steps instead of thinking makes it dumber; leave it out.
- Games are web only (Phaser, Three.js). Never build with Unity, Godot or Cocos.
- `sections/mosim-skill.md` is the guide every agent in a game reads: what Mosim is, where each thing is in
  the app, and how the parts connect. When you add, rename, move or remove a tab, panel or concept, update it
  in the same change, so agents can guide users with what Mosim is today. Keep it short.
- Agent CLIs, decoders, builders, platforms, publish steps and paid providers are plugins: one file plus
  one line in its `all()` list.
- Types the UI sees derive `TS` with `#[ts(export)]`; run `npm run gen:types` and commit the output.
- New RPC method = one line in `crates/core/src/rpc.rs` + a handler in `daemon/handlers.rs`.
- Rust: no `unsafe`, `tracing` for logs (no `println!` except CLI output), clippy must pass.
- UI: use only `@/kit` components and token classes, never raw hex colors. Dark mode is default.
- Never test with a real paid agent CLI; use a fake one via `settings.harnessPaths`.
- Keep Electron security on (`contextIsolation`, `sandbox`, no `nodeIntegration`).
