#!/bin/sh
# A fake Claude Code that only notes how it was started (never a real paid CLI), then waits.
printf '%s\n' "$@" > "$PWD/.fake-args.tmp" && mv "$PWD/.fake-args.tmp" "$PWD/.fake-args"
while IFS= read -r line; do :; done
