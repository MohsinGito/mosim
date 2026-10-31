---
name: live-ops
description: Answer questions about a game's live players and manage player data. Turns a plain question ("how many players", "what happened to this player", "unlock everything for my account", "give this player 500 sunstone", "restore this save") into telemetry queries or save reads/edits, then answers in plain words. Use for players, retention, DAU, revenue, a player's profile or events, looking up, unlocking, granting to or restoring a player's save, entitlements, or any live-ops / player-support task.
---

# Live ops

One CLI: `bun $KLIN_HOME/modules/liveops/ops.ts`. Run from the game folder.
Game rules (save key, tables, summary, what counts as a loss, unlock) come from the game's adapter: klin.json `liveops`.

- **Telemetry**: ClickHouse `hyve.events` through `skills/clickhouse-metrics`. Read-only.
- **Saves**: DynamoDB, table and key from the adapter. The value is the game's player document.
- **Player ID**: bottom of Settings = ClickHouse `user_id` = the save key's id.
- `--stage prod` is the default. Ask which stage when it isn't clear: a dev build on Jest uses `dev`.
- **Writes (`--yes`) always need the user's OK for that exact change.**

## Questions

| Question | Command |
|---|---|
| How many players? Growing? | `q pulse` |
| Do they come back? | `q retention --param platform=jest` |
| Where do they get stuck? | `q level-funnel --param platform=jest` |
| Money? | `q revenue` |
| One player | `player <id>`, `events <id>` |
| Everyone's progress | `saves stats` |

Answer in a few short lines: the number, what it means, the window. Today is a partial day.

## Changing a save

```bash
bun $KLIN_HOME/modules/liveops/ops.ts save get <id> --stage dev
bun $KLIN_HOME/modules/liveops/ops.ts save unlock <id> --stage dev          # dry run
bun $KLIN_HOME/modules/liveops/ops.ts save unlock <id> --stage dev --set items.1=50000 --yes   # --set works here too
bun $KLIN_HOME/modules/liveops/ops.ts save edit <id> --set items.2=5000 --yes
bun $KLIN_HOME/modules/liveops/ops.ts save get <id> --out /tmp/lw.json        # big edits: edit, then
bun $KLIN_HOME/modules/liveops/ops.ts save set <id> --file /tmp/lw.json
bun $KLIN_HOME/modules/liveops/ops.ts save backups <id>
bun $KLIN_HOME/modules/liveops/ops.ts save restore <id> <at> --allow-loss --reason "undo" --yes
```

Every write:
- is a dry run until `--yes`, and prints the diff;
- is refused if the player loses anything (the adapter's `losses`) unless `--allow-loss --reason`;
- uses the server's `rev` check, so it fails rather than clobbers if the player is playing;
- backs up to `opsbackup:<slug>:<id>:<at>` and `$TMPDIR/klin-ops/`, and prints an `undo:` line.

`unlock` moves only forward; what it opens is the adapter's `unlock`.

Ask the player to close the game first. Changes show on next launch.

## Gotchas

- `--set` values are JSON when they parse (`5`, `[1,2]`), else strings.
- Never edit `packs` to grant a purchase. Packs come from the entitlement counters.
- Don't pass `--param game=...`; `ops.ts` adds it.
- AWS must be the adapter's account and region; `ops.ts` checks.
