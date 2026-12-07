#!/bin/sh
# A fake Claude Code for the session lifecycle test (never a real paid CLI). Each start notes its
# pid and arguments, says hello through the hooks, and ends its turn: with a question when
# `.waiting` exists, else with `mosim done`. Then it sits open like the real CLI.
printf '%s\n' "$$" > "$PWD/.fake-pid"
{ printf '%s\n' "$@"; echo "=== end of start"; } >> "$PWD/.fake-starts"
hook() { printf '%s\n' "$1" >> "$MOSIM_HOOKS"; }
hook '{"kind":"start","payload":{"session_id":"fake-life"}}'
if [ -f "$PWD/.waiting" ]; then
  hook '{"kind":"stop","payload":{"last_assistant_message":"Which colour?"}}'
else
  printf done > "$(dirname "$MOSIM_HOOKS")/ending"; hook '{"kind":"stop","payload":{"last_assistant_message":"All done."}}'
fi
while IFS= read -r line; do :; done
