Lead QA for {{GAME}} {{VERSION}}: verify the testers' findings and write the bug list. Plan: `{{PLANS}}/{{VERSION}}/`.

Testers found. You judge. **Don't fix anything.** No commits. No sub-agents.

{{CONTEXT}}

## 1. Read

- {{DOCS}}, the plan README, `decisions.md`, phase files: {{PHASES}}.
- The three reports: `{{DIR}}/qa-ui.md`, `{{DIR}}/qa-code.md`, `{{DIR}}/qa-crash.md`.

## 2. Verify every finding

- Open the cited code. Check the plan line, `decisions.md` and the game docs for intent.
- Reproduce UI and route findings with the driver (servers are up; don't start or stop them):
  `node {{KLIN}}/stages/driver.mjs open --player qa-lead --port 9310 --device se &`, then `send --port 9310 …`
  (`wait 20000`, `ss name`, `tap x y`, `logs`, `doc`, `api post /route '{json}'`, `close`).
- Mark each: **bug**, **feedback**, **intended** (drop, say why) or **dupe** (merge).
- Fix wrong severity. Money or item loss goes first.

## 3. Write `{{PLANS}}/{{VERSION}}/qa-bugs.md`

Short, simple words, lists. Tone: an earlier version's `qa-bugs.md`, if there is one.

```
# {{VERSION}} QA

Found <date>. Gate: typecheck / test / build results. Reproduced in a browser: yes/no per item.

## Loses money or items (fix first)
1. **Title (sev).** What happens. `path:line`. Repro: … Fix: … Test: (only for money/items)

## Crashes
## Other bugs
## Plan drift   (each: fix code, or record a decision — say which)
## UI bugs
## Feedback     (suggestions; user picks)
## Checked, not bugs   (one line each: what and why it's intended)
```

Every bug gets a **Fix:** line. Number items once, across sections.

## 4. Write `{{FINDINGS}}`

The app shows this as a board where the user ticks what to fix. One entry per numbered item:

```json
[{ "n": 1, "section": "money" | "crash" | "bug" | "drift" | "ui" | "feedback" | "intended",
   "title": "…", "severity": "loses-money-or-items" | "high" | "med" | "low",
   "where": "path:line or screen", "what": "one line", "fix": "one line",
   "reproduced": true, "evidence": "screenshot path or log line", "status": "open" }]
```

Add the "Checked, not bugs" items too, with `"section": "intended"` and no `n` (use 0).

End with the counts per section and the top 3.

Never release: no `git push`, PR, deploy, upload, store submission or turning anything live.
