#!/bin/sh
# A fake Claude Code for the session cost test (never a real paid CLI). One turn: a message whose
# usage grows across repeated lines (the real transcript repeats it per content block), a subagent
# transcript, and a paid call reported twice through the spend hook. It ends the turn only once
# the test has seen the tokens (`.release` appears), then reports its own
# cost through the status line once `.status` appears.
log="$PWD/.fake-transcript.jsonl"
hook() { printf '%s\n' "$1" >> "$MOSIM_HOOKS"; }
hook "{\"kind\":\"start\",\"payload\":{\"session_id\":\"fake-cost\",\"transcript_path\":\"$log\"}}"
msg() {
  printf '{"type":"assistant","message":{"id":"%s","model":"%s","usage":{"input_tokens":%s,"output_tokens":%s},"content":[{"type":"text","text":"Working."}]}}\n' "$1" "$2" "$3" "$4"
}
msg m1 claude-sonnet-5-5 1000 100 >> "$log"
msg m1 claude-sonnet-5-5 1000 500 >> "$log"
mkdir -p "$PWD/.fake-transcript/subagents"
msg s1 claude-haiku-5-5 10000 1000 >> "$PWD/.fake-transcript/subagents/agent-1.jsonl"
SPEND='{"kind":"spend","payload":{"key":"sfx-1","source":"elevenlabs","usd":0.01,"estimated":true,"detail":"sfx 2s · 40 credits"}}'
hook "$SPEND"
hook "$SPEND"
while [ ! -f "$PWD/.release" ]; do sleep 0.1; done
hook '{"kind":"stop","payload":{"last_assistant_message":"Which colour?"}}'
# Then Claude Code's own figure for the conversation (its status line): the model's cost.
while [ ! -f "$PWD/.status" ]; do sleep 0.1; done
hook '{"kind":"status","payload":{"cost":{"total_cost_usd":0.05}}}'
while IFS= read -r line; do :; done
