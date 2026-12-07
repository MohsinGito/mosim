#!/bin/sh
# A fake Claude Code for the hand-edit test (never a real paid CLI). Turn 1 writes a scene that
# places a dino with literals, reports the write in its transcript, and waits for `.go` (the test
# hand-edits the dino meanwhile). Turn 2 is the user's next message (the CLI starts again with
# `--resume`, as Mosim closed it when the session was done): it logs it, notice included, and
# writes over the value the user set. Every message it gets is logged to `.fake-log`.
log="$PWD/.fake-log"
transcript="$PWD/.fake-transcript.jsonl"
hook() { printf '%s\n' "$1" >> "$MOSIM_HOOKS"; }
wrote() {
  printf '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t%s","name":"Write","input":{"file_path":"%s"}}]}}\n' \
    "$2" "$PWD/$1" >> "$transcript"
}
STOP='{"kind":"stop","payload":{"last_assistant_message":"Done."}}'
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
printf 'turn: %s\n' "$(printf '%s' "$last" | tr '\n' ' ' | cut -c1-200)" >> "$log"
resumed=0
for a; do [ "$a" = "--resume" ] && resumed=1; done
if [ $resumed = 1 ]; then
  hook "{\"kind\":\"start\",\"payload\":{\"session_id\":\"fake-hand\",\"transcript_path\":\"$transcript\"}}"
  sed 's/image(700,/image(500,/' src/scenes/Level.ts > src/scenes/Level.ts.tmp
  mv src/scenes/Level.ts.tmp src/scenes/Level.ts
  wrote src/scenes/Level.ts 2
  sleep 0.5
  printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook "$STOP"
  while IFS= read -r line; do :; done
  exit 0
fi
: > "$transcript"
hook "{\"kind\":\"start\",\"payload\":{\"session_id\":\"fake-hand\",\"transcript_path\":\"$transcript\"}}"
mkdir -p src/scenes
cat > src/scenes/Level.ts <<'TS'
export class Level {
  create() {
    const dino = this.add.image(640, 288, "dino");
  }
}
TS
wrote src/scenes/Level.ts 1
n=0
while [ ! -f .go ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n + 1)); done
printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook "$STOP"
while IFS= read -r line; do :; done
