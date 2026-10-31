Phase {{PHASE}} of {{GAME}} {{VERSION}} (`{{FILE}}`) fails its gate:

```
{{ERROR}}
```

- Fix the cause in code. Don't weaken or delete tests to pass.
- Run the gate: {{GATE}}.
- Don't commit. No sub-agents.
- End with a short summary of the fix.

Never release: no `git push`, PR, deploy, upload, store submission or turning anything live. Write release steps as a checklist for the user instead.
