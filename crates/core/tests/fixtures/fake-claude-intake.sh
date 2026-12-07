#!/bin/sh
# A fake Claude Code for the intake test (never a real paid CLI). It is the study: each turn logs
# the message it got to `.fake-log` and answers with `mosim done`. The first turn writes the
# economy's overview docs and the pitch card. Each turn writes an assistant line with token usage
# to its transcript (named by the start hook), as the real CLI does, so Mosim can price it.
log="$PWD/.fake-transcript.jsonl"
turn() {
  printf '{"type":"assistant","message":{"id":"m%s","usage":{"input_tokens":1000,"output_tokens":500},"content":[{"type":"text","text":"Studying."}]}}\n' "$n" >> "$log"
  printf '=== turn %s\n%s\n' "$n" "$1" >> "$PWD/.fake-log"
  if [ "$n" -eq 1 ]; then
    mkdir -p docs/economy
    for f in currencies sources-sinks items; do
      printf -- '---\nstatus: decided\n---\n# %s\n\nGold from battles.\n' "$f" > "docs/economy/$f.md"
    done
  fi
}
STOP='{"kind":"stop","payload":{"last_assistant_message":"Done."}}'

# Like the real CLI in its terminal: the first message is the last argument; later ones are
# typed in as a bracketed paste ending in ESC[201~ and Enter. Hooks go to $MOSIM_HOOKS.
hook() { printf '%s\n' "$1" >> "$MOSIM_HOOKS"; }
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
n=1
hook "{\"kind\":\"start\",\"payload\":{\"session_id\":\"fake-intake\",\"transcript_path\":\"$log\"}}"
turn "$last"
printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook "$STOP"
# Mosim's own notes come typed as one plain line instead, pointing at a note file for the rest
# (read like the real agent would).
buf=""
while IFS= read -r line; do
  case "$buf$line" in
    *"[200~"*) ;;
    *)
      msg="$line"
      note=$(printf '%s' "$line" | sed -n 's/.*`\(\.mosim\/local\/notes\/[^`]*\)`.*/\1/p')
      [ -n "$note" ] && [ -f "$note" ] && msg=$(cat "$note")
      n=$((n + 1))
      turn "$(pending "$msg")"
      printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook "$STOP"
      continue
      ;;
  esac
  buf="$buf$line
"
  case "$line" in
    *"[201~"*)
      n=$((n + 1))
      turn "$(pending "$buf")"
      printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook "$STOP"
      buf=""
      ;;
  esac
done
