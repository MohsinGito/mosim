# Images

| Need | Do |
|---|---|
| A frame as a PNG | `python3 $S/core/lib.py frame <shot> <anchor> <offset> /tmp/cs/x.png` |
| Store screenshots | `stills` in the plan → `stills.py` (clean and captioned, 1080x1920) |
| AI-polished screenshot | `python3 $S/images/polish.py <shot.png> "<HEADLINE>" "<gold word>" "<backdrop to paint>" <out.png>` (~30 s) |
| Brief for an outside image AI | fill `ai-brief-example.txt` (this folder); one folder per image: `01-screenshot.png`, `02-layout-idea.png`, `03-logo.png` |
| New key-art poster | `image-pro-max` skill, with hero, monster and backdrop references |
| YouTube thumbnail | a hook frame + `polish.py`, or `image-pro-max` with the frame as reference; 1280x720, 3 words max |
| Play feature graphic, icons | `store-listing/README.md` (its own renderer) |

`polish.py` never lets the AI touch game pixels: the AI paints only a backdrop and the headline, then the real
screenshot is framed on top. Read every AI image before calling it done; re-roll if a word is misspelled.

## A good screenshot

- One idea per image, in the order of the store's first 3: hook, core fight, progression/loot.
- Action at its peak, faces visible, numbers readable, no motion blur. Check frames around the moment.
- Headline max 5 words, top 20% of the image, in the game's brand (`game.json` `brand`), one accent word.
