#!/bin/sh
# A fake Codex for the art test (never a real paid CLI). It records its arguments, "draws" the
# file the request names into the results folder the task gives, runs mosim done through
# `notify` (the hook Mosim registers, here written straight to $MOSIM_HOOKS), and then stays
# open in its terminal like the real one.
printf '%s\n' "$@" > .codex-args.txt
for last; do :; done
# The newest results folder the task names is where it saves (a change also names its source).
out=$(printf '%s' "$last" | grep -o '\.mosim/art/[^`,]*/results/v[0-9]*/' | sort -u | tail -n 1)
mkdir -p "$out"
printf '\211PNG\r\n\032\n' > "${out}gem.png"
printf done > "$(dirname "$MOSIM_HOOKS")/ending"; printf '%s\n' '{"kind":"notify","payload":{"type":"agent-turn-complete","thread-id":"th_art","last-assistant-message":"Saved gem.png."}}' >> "$MOSIM_HOOKS"
while IFS= read -r line; do :; done
