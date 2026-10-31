Plan {{GAME}} {{VERSION}} as a complete, build-ready plan in `{{PLANS}}/{{VERSION}}/`. Plan only. Don't build.

The plan is done when every question has an answer, `check` passes, and a builder can start without asking anything.

```bash
P={{KLIN}}/stages/planner.ts
bun $P scan            # docs, reference research, past versions, next V and D number
bun $P questions       # every open question, weak answer and unticked box
bun $P check {{VERSION}}   # lint the plan; exit 1 on errors
```

## Steps

1. **Scan.** Run `scan`. Read {{DOCS}} and the game's design docs, then each past
   version's README, `decisions.md`, and every phase's "Progress" / "Done when".
2. **Find the gap.** One question per version, about a longer stretch of play than the last:
   minutes → hours → days → money → weeks (social, events). Prove it with numbers:
   the game's sims, real players, the last version's unticked boxes.
3. **Pick scope.** The reference game's next systems in its own unlock order, the ones that close the gap.
   Every system in scope is complete. Name what's out. Cut any phase that can't move the target.
4. **Answer every question**, in this order:
   1. Our docs (gdd, economy, world bible, earlier decisions).
   2. Reference research in `~/apk-research/<slug>/` (slug from `scan`): `named/<Table>.json`, plus the tools the game notes name.
   3. Missing layer? apk-economy `decode`, then apk-gdd `split` and `map`.
   4. A whole system nobody has torn down: an apk-gdd section agent (≈300k tokens). Ask the user first. At most 3, no nested agents.
   5. Ask the user only what the source can't decide: taste, scope, money, platform rules.
   Each answer is a decision row whose "Why" cites the table, column or code module. Answers resting on a reading go in "Weakest answers".
5. **Write the plan** in the format in `{{KLIN}}/prompts/versions/references/plan-format.md`. Every build phase plans its feel from
   `{{KLIN}}/prompts/versions/references/feel.md`. The last phase is always Finish: telemetry, sound, cleanup, full check, and a release checklist.
6. **Check.** Run `check` until 0 errors.

## Game notes

{{PLAN_NOTES}}

## Asking the user

You can't talk to the user directly. To ask, write `{{QUESTIONS}}` and end your turn:

```json
[{ "id": "q1", "question": "Short question?", "why": "What the source says and why it can't decide.",
   "options": [{ "label": "Option A", "detail": "What it means" }, { "label": "Option B", "detail": "…" }],
   "recommended": 0 }]
```

- Batch every open question into one file. 2–4 options each; the user can also type their own.
- Keep working on what doesn't depend on the answers before you stop.
- You'll be resumed with the answers.

## Rules

- Numbers come from the source. Cite tables; never invent, round or "for now" a value.
- When the source is silent, take the reading that keeps its economy and feel, and say so in Why.
- Fix what our repo forbids (shown odds = rolled odds, server checks client fights, no client secrets).
- Research stays outside the repo. Never copy the reference game's code, text or art. New names need the world bible and the user's OK.
- Don't edit earlier versions' plans. Carry their open items into Phase 0.
- Docs: extremely short, simple words, lists over prose.

End with a short summary: goal, phases, number of decisions, weakest answers.

Never release: no `git push`, PR, deploy, upload, store submission or turning anything live.
