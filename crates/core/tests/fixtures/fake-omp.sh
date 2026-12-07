#!/bin/sh
# A fake OMP for the coding agent test (never a real paid CLI). It records its arguments, writes
# a session log in OMP's format under `--session-dir` (a padded title line, the session header, a
# user message, and an assistant reply whose usage carries OMP's own cost), calls Mosim's hooks
# the way its generated extension does (here written straight to $MOSIM_HOOKS), and then stays
# open in its terminal like the real one.
printf '%s\n' "$@" > .omp-args.txt
dir=""
prev=""
for arg; do
  [ "$prev" = "--session-dir" ] && dir="$arg"
  prev="$arg"
done
mkdir -p "$dir"
log="$dir/2026-11-26T10-00-00-000Z_fake-omp.jsonl"
hook() { printf '%s\n' "$1" >> "$MOSIM_HOOKS"; }
{
  printf '%s\n' '{"type":"title","v":1,"title":"","pad":"          "}'
  printf '%s\n' '{"type":"session","version":3,"id":"fake-omp","cwd":"."}'
  printf '%s\n' '{"type":"message","id":"u1","message":{"role":"user","content":[{"type":"text","text":"go"}]}}'
} > "$log"
hook "{\"kind\":\"start\",\"payload\":{\"session_id\":\"fake-omp\",\"transcript_path\":\"$log\"}}"
printf '%s\n' '{"type":"message","id":"a1","message":{"role":"assistant","content":[{"type":"text","text":"Which colour?"}],"usage":{"input":1000,"output":200,"cacheRead":0,"cacheWrite":0,"cost":{"total":0.02}},"stopReason":"stop"}}' >> "$log"
printf '%s\n' '{"type":"model_usage","id":"m1","purpose":"title","usage":{"input":50,"output":5,"cost":{"total":0.001}}}' >> "$log"
hook '{"kind":"stop","payload":{"session_id":"fake-omp","last_assistant_message":"Which colour?"}}'
while IFS= read -r line; do :; done
