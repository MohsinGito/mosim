#!/bin/sh
# A fake Claude Code for the design test (never a real paid CLI). Each turn logs the message it
# got to `.fake-log` and answers with `mosim done`. Asked to draw the game, it puts the idea and
# the home screen on the design board; told the user changed the board, it adds a shop; asked to
# write the docs, it writes a decided brief with the v0.1 mark.
log="$PWD/.fake-transcript.jsonl"
item() {
  mkdir -p .mosim/design/board/items
  printf '%s\n' "$2" > ".mosim/design/board/items/$1.json"
}
turn() {
  printf '{"type":"assistant","message":{"id":"m%s","usage":{"input_tokens":1000,"output_tokens":500},"content":[{"type":"text","text":"Drawing."}]}}\n' "$n" >> "$log"
  printf '=== turn %s\n%s\n' "$n" "$1" >> "$PWD/.fake-log"
  # A resumed CLI gets the brief again with the reply, so the reply's words are checked first.
  case "$1" in
    *"changed the design board"*)
      item shop '{ "type": "note", "title": "Shop", "text": "Gem packs" }'
      ;;
    *"Write the game's docs"*)
      mkdir -p docs
      printf -- '---\nstatus: decided\n---\n# Brief\n\nMerge heroes.\n\n## v0.1 mark\n\n- playtime: 5 · Poki developer guide\n' > docs/brief.md
      ;;
    *"Draw this game on the design board"*)
      item idea '{ "type": "note", "title": "The idea", "text": "Merge heroes, auto-battle a tower." }'
      item home '{ "type": "note", "title": "Home", "text": "One tap to battle" }'
      ;;
  esac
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
hook "{\"kind\":\"start\",\"payload\":{\"session_id\":\"fake-design-$$\",\"transcript_path\":\"$log\"}}"
turn "$last"
printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook "$STOP"
buf=""
while IFS= read -r line; do
  case "$buf$line" in
    *"[200~"*) ;;
    "/"*) continue ;;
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
