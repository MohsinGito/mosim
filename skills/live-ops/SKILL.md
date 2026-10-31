---
name: live-ops
description: Answer questions about a game's live players and manage player data. Turns a plain question ("how many players", "what happened to this player", "unlock everything for my account", "give this player 500 sunstone", "restore this save") into telemetry queries or save reads/edits, then answers in plain words. Use for players, retention, DAU, revenue, a player's profile or events, looking up, unlocking, granting to or restoring a player's save, entitlements, or any live-ops / player-support task.
---

Live ops is part of Klin: `{{KLIN}}/modules/liveops`. Read `{{KLIN}}/modules/liveops/SKILL.md` and follow it.
CLI: `bun {{KLIN}}/modules/liveops/ops.ts`, from the game folder. Game rules: klin.json `liveops`.
