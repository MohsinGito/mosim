# Mosim

An editor where AI agents build a web game and the user steers. The coding agent codes, the art agent
draws, and Mosim makes every agent session cheaper and better than a plain one: the agent starts with exactly what it
needs, works in formats Mosim can show and edit, and Mosim checks the result for free before any
model looks at it. The plan lives in [`docs/plan`](docs/plan/00-README.md).

## What's here

| Area | Status |
| --- | --- |
| **The Mosim Engine** (plan doc 02) | Index, Direction, Sections, brief compiler, free checks and sync-back, in Rust, behind the daemon and the `mosim` CLI |
| **The product shell** (plan doc 01, 13) | Activity bar, title and status bars, ⌘K palette, keep-alive area host, Make dock, light and dark themes |
| **Areas** | Game (Roadmap, Direction, Docs), Board, Play (Scene and Game views), Make: Characters, Art, UI (real-render gallery, flows, kit + slice editor), Feel, Audio, Studio; Monetization, Agents (brief inspector), Settings |
| **Later** | Agent session runner (doc 10), Live ops and Monetization views (doc 09) |

```
crates/project   mosim-project: project.json, folders, content kinds, JSON Schemas, devices
crates/index     mosim-index: SQLite index, tree-sitter code scan, where/uses/missing/map
crates/engine    mosim-engine: Direction, Sections, brief compiler, checks + UI lint, kit, agent files
crates/core      mosim-core: the daemon (HTTP, MessagePack WebSocket RPC + topics, watcher)
crates/cli       `mosim` binary: serve, init, and the agent commands
apps/web         React UI (browser + desktop): app shell, areas, Make dock, kit
apps/desktop     Electron main + preload; runs the core as a sidecar with a per-launch token
schemas/         JSON Schemas for every content file (embedded in the binary)
sections/        Built-in section manifests, agent skills and the core brief
runtime/         The game-side code: the content loader games copy in, the dev link, the 2D rig, and the
                 legacy @mosim/runtime
```

## The engine in one minute

Mosim reads a game as it is: its own code and the content files it ships (`<id>.screen.json`,
`<id>.actor.json`, `<id>.feel.json`, `<id>.tuning.json`, `theme.json`, read by a loader the game owns), and
`.mosim/` (what Mosim knows: Direction, docs, board, Scenarios; `local/` is git-ignored). Games made before
that keep their content in `.mosim/content/` and import `@mosim/runtime`.

- **Index.** Every content definition, every loader call in code (`content.screen(this, 'shop')`,
  `content.feel(this, 'crit')`) and plain engine key (`this.sound.play('jump')`), exported symbols, folder roles and assets, in `.mosim/local/index.db`, refreshed
  incrementally on file change.
- **Direction.** Short taste cards with a token budget, goldens (starred items agents match), and
  learned lines agents propose with `mosim direction learn` and the user accepts.
- **Sections.** Every area has a manifest, an agent skill and jobs, each run by the coding or art agent.
  `mosim init`/`install` puts the skills in `.claude/skills/`, one short block in `CLAUDE.md`, and
  permission rules that block reading build output and any release command.
- **Brief compiler.** Core guide, game card, Direction, section (cached prefix), then the target with
  its uses, goldens and lint, then the task. About 1.6k tokens for a UI tweak; budget 4k.
- **Free checks.** Gate (the game's own commands), schema, refs and a static UI lint over every
  layout × state × device (raw font sizes, unknown styles and slices, text below a readable size in
  real device pixels, touch targets, missing states and bindings, overflow estimates). Failures
  become a short nudge for the same session.

Try it on a game (`-C` points at its folder):

```sh
cargo run -p mosim-cli -- where shop -C path/to/game
cargo run -p mosim-cli -- missing -C path/to/game
cargo run -p mosim-cli -- check --gate -C path/to/game
cargo run -p mosim-cli -- brief ui tweak -t ui:shop@long --task "titles feel small" -C path/to/game
cargo run -p mosim-cli -- explain ui.anchors
```

Every command takes `--json`. In a game folder, `-C` is not needed: commands find the nearest
`.mosim/project.json`.

## Stack

| Area | Tech |
| --- | --- |
| Core and CLI | Rust (edition 2024), tokio, axum, rusqlite, tree-sitter, notify, jsonschema, rmp-serde, ts-rs, clap |
| Web UI | React 19, TypeScript (strict), Vite, Tailwind v4 with Mosim tokens, Radix, cmdk, TanStack Query and Virtual, Zustand, react-resizable-panels |
| Desktop | Electron (sandboxed renderer, context isolation), electron-builder |
| Tooling | Cargo + npm workspaces, Biome, Vitest, cargo-nextest, clippy pedantic, rustfmt, GitHub Actions |

## Prerequisites

- **Node.js 22** (`nvm use` reads `.nvmrc`) and npm 10+
- **Rust** via [rustup](https://rustup.rs). `rust-toolchain.toml` pins the version and components, so your machine and CI use the same compiler.
- **cargo-nextest** for Rust tests: `cargo install cargo-nextest --locked`
  (or a [prebuilt binary](https://nexte.st/docs/installation/pre-built-binaries/))
- Platform build tools for Rust: Xcode Command Line Tools (macOS), the MSVC build tools (Windows),
  `build-essential` or equivalent (Linux).

```sh
npm run setup   # (= bash scripts/setup.sh) checks all of the above, installs what it can,
                # puts the `mosim` command on your PATH, and says what to run for the rest
```

After that, open a new terminal and `mosim setup` (or `mosim init` inside this repo) re-runs it;
`--check` only reports.
`npm install` alone is enough if you already have the tools.

The first `npm run dev` or `npm run dist` downloads the Electron binary (about 100 MB) if npm
hasn't already.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Builds the core (debug), starts Vite, and opens Electron. Electron spawns the core on a free port. The UI hot-reloads, and the Electron main process restarts when its code changes. Re-run to pick up Rust changes. |
| `npm run dev:web` | Runs the core on port 7420 plus Vite. Open http://127.0.0.1:7421. Vite proxies `/health`, `/ws` and `/f` to the core. Open a game folder to try every area. |
| `npm run lint` | `cargo fmt --check`, clippy (warnings are errors), and Biome |
| `npm run format` | Applies rustfmt and Biome fixes |
| `npm run typecheck` | `tsc` in every workspace |
| `npm test` | `cargo nextest run` + Vitest |
| `npm run gen:types` | Regenerates TS types from Rust (`apps/web/src/generated/`) |

The CLI can also run on its own:

```sh
cargo run -p mosim-cli -- --version
cargo run -p mosim-cli -- serve            # API + built web UI from apps/web/dist on :7420
```

### Configuration

| Env var | Flag | Default |
| --- | --- | --- |
| `MOSIM_HOST` | `--host` | `127.0.0.1` |
| `MOSIM_PORT` | `--port` | `7420` (`0` picks a free port) |
| `MOSIM_DATA_DIR` | `--data-dir` | `~/.mosim` (recent projects, settings) |
| `MOSIM_TOKEN` | `--token` | none; when set, `/ws` and `/f` require `?token=` (the desktop app always sets one) |
| `MOSIM_WEB_DIR` | `--web-dir` | `web/` next to the binary, then `./apps/web/dist` |
| `RUST_LOG` | | `info` |

## Build and distribute

| Command | Output |
| --- | --- |
| `npm run build` | `apps/web/dist`, `target/release/mosim`, `apps/desktop/dist` |
| `npm run dist` | Runs `build`, then makes an installer for the current OS in `apps/desktop/release/`: `.dmg` (macOS), NSIS `.exe` (Windows), `.AppImage` + `.deb` (Linux) |

The installer bundles the release `mosim` binary as `resources/bin/mosim[.exe]` and the web UI as
`resources/web`. On Linux the app's executable is `mosim-desktop`, so it doesn't clash with the
`mosim` CLI. Builds are unsigned and use the default Electron icon. Add icons under
`apps/desktop/build/` and set up code signing before you ship.

### Releases and auto-update

The desktop app updates itself with `electron-updater` (`apps/desktop/src/main/updater.ts`). It
checks the feed in `electron-builder.yml` (`publish.url`, `https://updates.mosim.dev`) on startup
and every 4 hours, downloads only the changed blocks, and installs on restart. Every installed copy
keeps that URL, so don't change it once you've shipped.

To release, bump `version` in `apps/desktop/package.json` and run this on each OS you ship:

```sh
npm run release                     # build + copy to apps/desktop/release/feed (local test feed)
npm run release -- --to r2          # build + upload to Cloudflare R2
npm run release -- --to r2 --rollout 10   # staged rollout to 10% of users
```

Other flags: `--dir <path>`, `--skip-build`, `--dry-run`, `--force`. For R2, copy
`apps/desktop/.env.release.example` to `.env.release` and fill it in. Uploads put the installers
first and the `latest*.yml` manifests last, and the script refuses to publish a version that isn't
newer than the one already on the feed.

To test an update locally, release an older and then a newer version to the local feed, serve the
folder with `npx serve apps/desktop/release/feed -l 8080`, and launch the older installed build with
`MOSIM_UPDATE_URL=http://127.0.0.1:8080`. `MOSIM_DISABLE_UPDATES=1` turns updates off.

macOS updates only work for signed and notarized builds. electron-builder reads `CSC_LINK`,
`CSC_KEY_PASSWORD` and the `APPLE_*` notarization variables from the environment.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, tests and the web and Electron builds on
macOS, Windows and Linux.
