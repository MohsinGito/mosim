# Klin plan

## Built

- Own product at `Mohsin/klin`; runs any game with a `klin.json`.
- One editor app: dock layout, project tree, Kineto editor as a native panel, agent dock, agents console.
- Panels: Home, Versions, Characters, Kineto, Art, Audio, Studio, Players, Agents, Setup.
- One agent layer (`agents/`), one keys file, one `package.json`.
- Modules folded in: Kineto, art, audio (one copy), studio, live-ops (generic + game adapter).
- Ask Klin = make anything: `prompts/jobs/base.md` lists every tool.

## Not yet

- Old page views (`ui/src/views`, `ui/src/build`) are plain JS inside the shell; port to TS when touched.
- Live-ops has no test: `ops.ts` runs on import and needs AWS.
- A full New character run (Codex art → rig → ship) and a full Studio job have not been run end to end from the new app.
