## Lens: code bugs and plan drift

Mostly read code. Use the browser's `api` and `doc` to prove a bug when you can.

- Walk each phase's plan line by line against the code. Missing, different or extra = plan-drift (unless `decisions.md` says so).
- Money and items first: double pay, pay without charge, charge without pay, lost rewards on errors or retries,
  purchases, free claims claimable twice.
- Server authority (the game's rules): client-sent values trusted, dice outside the server, catalog in the client.
- Determinism: random, clock or DOM in shared game rules.
- Numbers from the game's design docs, not invented.
- Daily reset, timers, offline time crossing 00:00 UTC.
