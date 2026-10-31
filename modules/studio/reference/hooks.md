# Hooks: finding the moments that stop the scroll

## Hook types that work for most games

| Hook | What it shows |
|---|---|
| Giant boss | a boss or big enemy filling the screen |
| Crazy number | one hit, score or reward far bigger than expected |
| Power moment | a special ability or combo firing |
| Variety | a fast montage of 4-6 enemies, levels or worlds |
| Real rivals | PvP: a VS screen, beating a real player |
| Rare loot | a chest or rare-item reveal |
| Power fantasy | weak start → strong later, same enemy |
| Question | "Can you beat this?" over a hard moment |
| The pick | a choice (card, hero, upgrade), then it paying off |
| Near loss, comeback | low health, then the win |
| Fail, then win | a real loss, then the same fight won (the loss must be real: `rejections.md`) |
| Satisfying | a clean chain, a perfect fit, everything cleared |

The game's own hooks and the shots that film them: `tools/promotions/notes.md`.
For paid ads, a hook also picks the audience: which ones bring players who stay is in `ua.md`; per genre in `genres.md`.
A hook is three parts working together: what we see, what we hear, the caption. They add to each other, never repeat (`ad-brief.md`).

## Find them in this job's clips

```bash
python3 $S/film/hooks.py --top 16 --sheet /tmp/cs/hooks.jpg          # every filmed shot
python3 $S/film/hooks.py <shot> <shot> --top 8                        # some shots
python3 $S/edit/review.py moments <shot> /tmp/cs/m.jpg                # a frame at every game event
python3 $S/edit/review.py frames <shot> 280 1000 24 /tmp/cs/f.jpg
```

`hooks.py` prints `shot, frame, at, offset` ready for a cut or a still. It scores game events (weights in
`game.json` `events`), motion and flashes. A game with no events is scored on motion and flashes only.
It can't read numbers: check the sheet yourself. First run decodes every clip (~30 s); later runs use the cache.

## Film a shot

Profile with an adapter: follow `tools/promotions/notes.md`. No adapter: add `shots` to `game.json`
(`new-game.md`). Then `SHOTS="<id>" sh $S/film/film.sh <plan.json>`.

## Screenshots of a moment

```bash
python3 $S/core/lib.py frame <shot> <anchor> <offset> /tmp/cs/x.png
```

Good still = action at its peak, faces clear, numbers readable, nothing mid-blur. Check 3-5 frames around the
moment with `review.py frames` and pick the cleanest.

New hook ideas are welcome: anything real in the game that stops a thumb. Film it; add it to the game's notes if it works.
