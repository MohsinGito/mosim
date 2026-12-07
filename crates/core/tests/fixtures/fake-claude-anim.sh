#!/bin/sh
# A fake Claude Code for the animation set test (never a real paid CLI). Asked for a monster
# action set, it writes the nine moves a blob monster needs and runs mosim done.
turn() {
  if [ "$n" -eq 1 ]; then
    printf '%s' "$1" > .anim-brief.txt
    d=.mosim/characters/slime/moves
    mkdir -p "$d"
    cat > "$d/idle.move.json" <<'J'
{ "name": "idle", "kind": "loop", "fps": 30, "length": 80,
  "poses": [
    { "at": 0, "role": "down", "spacing": "smooth", "hip": { "scale": [1.04, 0.96] } },
    { "at": 40, "role": "up", "spacing": "smooth", "hip": { "scale": [0.97, 1.04] }, "head": { "turn": 3 } }
  ] }
J
    cat > "$d/run.move.json" <<'J'
{ "name": "run", "kind": "loop", "fps": 30, "length": 20,
  "poses": [
    { "at": 0, "role": "down", "spacing": "smooth", "hip": { "y": 0, "scale": [1.12, 0.9] }, "chest": { "turn": -6 } },
    { "at": 10, "role": "up", "spacing": "smooth", "hip": { "y": 10, "scale": [0.94, 1.08] }, "chest": { "turn": -9 } }
  ] }
J
    cat > "$d/skill_1.move.json" <<'J'
{ "name": "skill_1", "kind": "action", "fps": 30, "length": 40, "feel": { "overlap": 0.3 },
  "poses": [
    { "at": 0, "role": "ready" },
    { "at": 7, "role": "anticipation", "spacing": "smooth", "hip": { "scale": [1.22, 0.8] }, "chest": { "turn": 10 } },
    { "at": 10, "role": "contact", "spacing": "snap", "hip": { "x": 14, "y": 8, "scale": [0.86, 1.18] }, "chest": { "turn": -16 } },
    { "at": 12, "role": "overshoot", "spacing": "linear", "chest": { "turn": -20 } },
    { "at": 28, "role": "settle", "spacing": "smooth", "hip": { "x": 0, "y": 0, "scale": [1, 1] }, "chest": { "turn": 0 } }
  ],
  "beats": [{ "at": 10, "moment": "slime-hit" }, { "at": 10, "signal": "hit" }] }
J
    cat > "$d/skill_2.move.json" <<'J'
{ "name": "skill_2", "kind": "action", "fps": 30, "length": 44, "feel": { "overlap": 0.35, "weight": 0.6 },
  "poses": [
    { "at": 0, "role": "ready" },
    { "at": 10, "role": "anticipation", "spacing": "smooth", "hip": { "y": -2, "scale": [1.28, 0.76] } },
    { "at": 14, "role": "up", "spacing": "snap", "hip": { "y": 22, "scale": [0.85, 1.2] } },
    { "at": 19, "role": "contact", "spacing": "snap", "hip": { "y": 0, "scale": [1.3, 0.74] }, "chest": { "turn": 4 } },
    { "at": 34, "role": "settle", "spacing": "smooth", "hip": { "scale": [1, 1] }, "chest": { "turn": 0 } }
  ],
  "beats": [{ "at": 19, "moment": "slime-slam" }, { "at": 19, "signal": "hit" }] }
J
    cat > "$d/hit.move.json" <<'J'
{ "name": "hit", "kind": "reaction", "fps": 30, "length": 18, "feel": { "overlap": 0.3 },
  "poses": [
    { "at": 0, "role": "ready" },
    { "at": 2, "role": "contact", "spacing": "snap", "hip": { "x": -8, "scale": [1.2, 0.82] }, "chest": { "turn": 14 } },
    { "at": 6, "role": "overshoot", "spacing": "smooth", "hip": { "x": -10, "scale": [0.92, 1.1] }, "chest": { "turn": 8 } },
    { "at": 17, "role": "settle", "spacing": "smooth", "hip": { "x": 0, "scale": [1, 1] }, "chest": { "turn": 0 } }
  ],
  "beats": [{ "at": 2, "moment": "slime-hurt" }] }
J
    cat > "$d/block.move.json" <<'J'
{ "name": "block", "kind": "reaction", "fps": 30, "length": 15, "feel": { "overlap": 0.25 },
  "poses": [
    { "at": 0, "role": "ready" },
    { "at": 3, "role": "contact", "spacing": "snap", "hip": { "scale": [1.24, 0.8] }, "chest": { "turn": 6 } },
    { "at": 5, "role": "hold", "spacing": "linear", "hip": { "scale": [1.22, 0.81] } },
    { "at": 14, "role": "settle", "spacing": "smooth", "hip": { "scale": [1, 1] }, "chest": { "turn": 0 } }
  ],
  "beats": [{ "at": 3, "sound": "slime.block" }] }
J
    cat > "$d/stun.move.json" <<'J'
{ "name": "stun", "kind": "reaction", "fps": 30, "length": 40, "feel": { "overlap": 0.4 },
  "poses": [
    { "at": 0, "role": "ready" },
    { "at": 6, "role": "extreme", "spacing": "smooth", "chest": { "turn": 12 }, "head": { "turn": 8 } },
    { "at": 16, "role": "breakdown", "spacing": "smooth", "chest": { "turn": -10 }, "head": { "turn": -6 } },
    { "at": 27, "role": "breakdown", "spacing": "smooth", "chest": { "turn": 7 }, "head": { "turn": 4 } },
    { "at": 39, "role": "settle", "spacing": "smooth", "chest": { "turn": 0 }, "head": { "turn": 0 } }
  ] }
J
    cat > "$d/knock_up.move.json" <<'J'
{ "name": "knock_up", "kind": "reaction", "fps": 30, "length": 45, "feel": { "overlap": 0.3 },
  "poses": [
    { "at": 0, "role": "ready" },
    { "at": 3, "role": "anticipation", "spacing": "snap", "hip": { "scale": [1.2, 0.82] } },
    { "at": 13, "role": "extreme", "spacing": "smooth", "hip": { "y": 40, "scale": [0.88, 1.14] }, "chest": { "turn": 20 } },
    { "at": 26, "role": "contact", "spacing": "smooth", "hip": { "y": 0, "scale": [1.3, 0.74] }, "chest": { "turn": 6 } },
    { "at": 42, "role": "settle", "spacing": "smooth", "hip": { "scale": [1, 1] }, "chest": { "turn": 0 } }
  ],
  "beats": [{ "at": 26, "moment": "slime-land" }] }
J
    cat > "$d/die.move.json" <<'J'
{ "name": "die", "kind": "reaction", "fps": 30, "length": 30, "feel": { "overlap": 0.3, "weight": 0.7 },
  "poses": [
    { "at": 0, "role": "ready" },
    { "at": 5, "role": "anticipation", "spacing": "smooth", "hip": { "scale": [0.9, 1.12] }, "head": { "turn": 10 } },
    { "at": 16, "role": "contact", "spacing": "snap", "hip": { "scale": [1.45, 0.5] }, "chest": { "turn": -4 } },
    { "at": 29, "role": "settle", "spacing": "smooth", "hip": { "scale": [1.55, 0.42] } }
  ],
  "beats": [{ "at": 16, "moment": "slime-die" }] }
J
  fi
}
STOP='{"kind":"stop","payload":{"last_assistant_message":"Wrote nine moves and checked them with mosim anim lint."}}'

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
hook '{"kind":"start","payload":{"session_id":"fake-anim"}}'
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
