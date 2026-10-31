Fix QA items {{ITEMS}} of {{GAME}} {{VERSION}}. The user picked these from `{{PLANS}}/{{VERSION}}/qa-bugs.md`.

1. Read {{DOCS}} and `qa-bugs.md`.
2. Fix only items {{ITEMS}}, in doc order (money and items first). Follow each item's **Fix:** line unless the code shows a better one; say so.
3. Plan drift: fix the code, or record a decision in `decisions.md`, as the item says.
4. Money or item loss gets one small test. No other new tests.
5. After each item: mark it done in `qa-bugs.md` (`~~title~~ fixed`) and set its `"status": "fixed"` in `{{FINDINGS}}`.
   Can't fix it? Set `"status": "skipped"` and write why in its `"fix"`.
6. Run the gate: {{GATE}}.

Don't commit. No sub-agents. End with a short summary: fixed, skipped, unsure.

Never release: no `git push`, PR, deploy, upload, store submission or turning anything live.
