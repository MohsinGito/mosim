#!/bin/sh
# Puts a finished job in one folder: every video in the render dir, its screenshots, and the raw library clip of
# each shot the plan uses.
#   sh <scripts>/edit/deliver.sh <plan.json> <render-dir> <out-dir>
HERE=$(cd "$(dirname "$0")" && pwd)
PLAN=$1; RENDER=$2; OUT=$3
LIB=$(python3 -c "import sys; sys.path.insert(0, '$HERE/../core'); import game; print(game.LIB)")
mkdir -p "$OUT/video" "$OUT/clips"
cp "$RENDER"/*.mp4 "$OUT/video/"
[ -d "$RENDER/screenshots" ] && cp -R "$RENDER/screenshots" "$OUT/"
for s in $(python3 -c "import json; p=json.load(open('$PLAN')); print(' '.join(dict.fromkeys(c['shot'] for c in p['cuts'] + p.get('stills', []))))"); do
  cp "$LIB/shots/$s/clip.mp4" "$OUT/clips/$s.mp4"
done
echo "delivered to $OUT"
