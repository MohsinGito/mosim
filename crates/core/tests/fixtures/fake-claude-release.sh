#!/bin/sh
# A fake Claude Code for the release flow test (never a real paid CLI). A release plan writes one
# task file into the release; a task build makes the file the task's item names, ticks it and ends
# with a note for the log. Each launch logs its message to `.fake-log`.
log="$PWD/.fake-log"
hook() { printf '%s\n' "$1" >> "$MOSIM_HOOKS"; }
# A message typed into the open CLI: logged, and the turn ends done.
replies() {
  while IFS= read -r line; do
    printf '%s\n' "$(pending "$line" | tr '\n' ' ')" | tr -d '\033' | cut -c1-600 >> "$log"
    printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook '{"kind":"stop","payload":{"last_assistant_message":"Done."}}'
  done
}
for last; do :; done
# Like the real CLI: Mosim's brief rides in --append-system-prompt and the first message is only
# the session's title (doc 31); a fake reads them as one.
sys=""; prev=""
for a; do [ "$prev" = "--append-system-prompt" ] && sys="$a"; prev="$a"; done
[ -n "$sys" ] && last="$sys

$last"
# What Mosim's prompt hook would add out of sight to a typed message (doc 31).
pending() {
  f=".mosim/local/sessions/$MOSIM_SESSION/context.pending"
  if [ -n "$MOSIM_SESSION" ] && [ -f "$f" ]; then printf '%s\n\n%s' "$1" "$(cat "$f")"; rm -f "$f"; else printf '%s' "$1"; fi
}
last=$(pending "$last")
msg=$(printf '%s' "$last" | tr '\n' ' ')
printf '%s\n' "$msg" >> "$log"
hook '{"kind":"start","payload":{"session_id":"fake-release"}}'
case "$msg" in
  *"Plan release"*)
    mkdir -p .mosim/releases/v0-1/tasks
    cat > .mosim/releases/v0-1/tasks/notes.md <<'EOF'
---
id: notes
title: Notes module
kind: feature
feature: notes
status: todo
touches: [ui:notes]
---
## Why
Players keep notes.

## Checklist
- [ ] Notes module · done when: `src/notes.ts` exists

## Notes
EOF
    note="Planned one task.";;
  *"Task notes"*)
    task=.mosim/releases/v0-1/tasks/notes.md
    mkdir -p src && printf 'export const notes = [];\n' > src/notes.ts
    sed 's/^- \[ \] Notes module · done when: `src\/notes.ts` exists$/- [x] Notes module · done when: `src\/notes.ts` exists · evidence: src\/notes.ts/' \
      "$task" > "$task.tmp" && mv "$task.tmp" "$task"
    note="Added src/notes.ts; notes start empty.";;
  *"Task hit"*)
    # Builds the moment from its recipe: the feel file names the recipe and the step it plays.
    mkdir -p src/fx
    printf '{ "recipe": "feel/run-attack", "layers": [{ "t": 0, "type": "ring", "step": "cast-ring" }] }\n' > src/fx/hit.feel.json
    # Reports the write in its transcript, as the real CLI does, so Mosim knows what it touched.
    transcript="$PWD/.fake-transcript.jsonl"
    printf '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Write","input":{"file_path":"%s"}}]}}\n' \
      "$PWD/src/fx/hit.feel.json" > "$transcript"
    hook "{\"kind\":\"start\",\"payload\":{\"session_id\":\"fake-release\",\"transcript_path\":\"$transcript\"}}"
    sleep 1
    note="Made the hit from its recipe.";;
  *"Task jam"*)
    # Records a blocker (as `mosim task block` writes it) and stops without mosim done: Mosim lists
    # it under Blocked and the queue goes on.
    printf '\n## Blocked\n- No ElevenLabs key: the hit sound · fix: add it in Settings\n' \
      >> .mosim/releases/v0-1/tasks/jam.md
    hook '{"kind":"stop","payload":{"last_assistant_message":"Built all but the sound. Add the key, then tell me."}}'
    replies;;
  *"Task half"*)
    # Ticks item 1, records a blocker for item 2 and ends done with item 2 left unticked: Mosim
    # sends no nudge and starts no new session for it.
    task=.mosim/releases/v0-1/tasks/half.md
    sed 's/^- \[ \] Built$/- [x] Built · evidence: done/' "$task" > "$task.tmp" && mv "$task.tmp" "$task"
    printf '\n## Blocked\n- Which reward pays: your call · fix: decide\n' >> "$task"
    note="Built item 1; item 2 waits on you.";;
  *"Task hold"*)
    # Works until stopped.
    while IFS= read -r line; do :; done;;
  *"Task ask"*)
    # Ends asking (no mosim done): the session waits for the user.
    hook '{"kind":"stop","payload":{"last_assistant_message":"Should notes sync?"}}'
    while IFS= read -r line; do :; done;;
  *) note="Nothing to do.";;
esac
printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook "{\"kind\":\"stop\",\"payload\":{\"last_assistant_message\":\"$note\"}}"
replies
