#!/bin/sh
# Films every shot a plan uses, fresh from the current game, two at a time (more slows the whole machine).
# Needs the game's dev server up. SHOTS="a b" films just those.
#   sh <scripts>/film/film.sh <plan.json>
HERE=$(cd "$(dirname "$0")" && pwd)
PLAN=$1
ids=${SHOTS:-$(python3 - "$PLAN" <<'PY'
import json, sys
p = json.load(open(sys.argv[1]))
uses = p['cuts'] + p.get('stills', []) + [r for a in p.get('ads', []) for r in a['refs'].values() if 'shot' in r]
uses += [p['endBackground']] if 'endBackground' in p else []
print(' '.join(dict.fromkeys(u['shot'] for u in uses if not u['shot'].startswith('ai-'))))
PY
)}
for id in $ids; do echo "$id"; done | xargs -P 2 -I {} sh -c "node '$HERE/capture.mjs' {} 2>&1 | grep -v '^\$'"
