# Static ads

Image ads for Meta, TikTok, Google App campaigns and ad networks. Real game frames go in as references; GPT Image
paints the ad around them. Researched 2026-10.

## Ask first

Before any plan, ask with `AskUserQuestion`. Keep the options short and plain.

**1. What kind?**

| Option | What you make |
|---|---|
| From the game | play the game, find hook moments, build the ad on a real frame |
| Poster | new key art around the game's characters, headline on top |
| Hook → poster | take a game hook frame and turn it into a poster |
| Poster → hook | take a poster and turn it into a hook ad, real frame as `proof` |

**2. New or update?**

| Option | What you do |
|---|---|
| New | film fresh, pick or write a hook, make new ads |
| Update | start from an existing ad or hook: ask which, then change only what they name |

Then ask which hooks, how many, and which networks (sizes).

## Each kind

| Kind | How |
|---|---|
| From the game | film the shots, rank moments with `hooks.py <shots...> --top 8 --sheet /tmp/cs/hooks.jpg`, show the best frames, let the user pick, then match each to a hook below |
| Poster | refs are clean crops of characters and a backdrop; write a `scene` ("key art poster, ..."), no `proof` |
| Hook → poster | the picked hook frame is a ref; `scene` repaints it as a poster with the same characters |
| Poster → hook | the poster is a `{file, about}` ref; use a hook prompt or `scene`, add a real frame as `proof` |
| Update an ad | the old ad is a `{file, about}` ref; `scene` says what to change and to keep the rest |
| Update a hook | edit its prompt in the game's `ad-hooks.json`, or re-film its frame |
| New hook | add a key to the game's `ad-hooks.json` if it will be reused, else a `scene` in the plan |

## What makes a static ad stop the thumb

| Rule | Why |
|---|---|
| One idea, one focal point | it's read in under a second in a feed |
| A hook in the picture, not the copy: scale, a choice, a before/after, a big number, a challenge | the scroll stops on a picture; the post text does the rest |
| Max 5 words on the image; headline at the top | Meta still advises under ~20% text; more text, less reach |
| Faces clear, eyes visible, characters large | faces are what the eye finds first |
| Bold, high-contrast colour that differs from the feed | dull ads blend in |
| A question or a choice ("CAN YOU BEAT THIS?", "PICK ONE") | the viewer answers it in their head, then taps |
| Show what the game really is | the store page must match the ad (`rejections.md`) |
| Native look sometimes beats polish (phone in hand) | test both |
| Make 3-5 hooks, not 1 perfect ad | statics tire faster than video; IPM shortlists, D7 retention decides (`ua.md`) |
| A tap cue (hand, crosshair) on a real screenshot | says "you play this" |
| A short true claim that sets it apart ("No WiFi needed") | only if it's true; never "#1" or "only 1% win" without proof |
| Casual: bright, playful type. RPG/strategy: darker, cinematic | the look says the genre before the words do |
| Same hero, colour and logo spot as the game's other ads | recognised faster (`ad-brief.md`) |

**Where statics fit:** about 1 in 4-6 game ads (more in casino). Cheapest way to test an angle before making the video,
and good for retargeting. Google App campaigns: no logo or button in the image (Google adds them), minimal text.
Meta carousel: 2-10 cards, 4:5 for images. TikTok carousel: 2-35 images, needs your own music (TikTok's library doesn't play on its ad network).

## Hooks (`tools/promotions/ad-hooks.json`)

Each game keeps its hooks in its profile: `{hook: {sells, capture, headline, prompt}}`. A prompt has `{name}` slots:
the names are the ad's `refs` keys; `vars` fills any other slot. Write your own `scene` when no hook fits (or the game has none).
Hooks that work for most games: giant boss, weak vs strong, pick one, crazy number, rare loot, can you beat it, collect them, rivals, phone in hand.
The game's table and where to film each: `tools/promotions/notes.md`.

## Capture: what to look for

| Want | Where |
|---|---|
| A boss or character big on screen | its own spawn event, +0..+30 |
| A clean character ref | `crop` it: `[x, y, w, h]` in 1080x1920 pixels, no HUD |
| A real-game proof panel | a full frame, uncropped, used as `proof` |

Check the frames before spending: `review.py moments <shot>`, `review.py frames <shot> <a> <b> 8`, then
`static_ads.py refs` and read `refs.jpg`.

## Run it

```bash
P=$G/plans/<job>.json                               # start from games/pirates-path/tools/promotions/plans/static-ads.json
sh $S/film/film.sh $P                                   # films every shot the ads' refs use, fresh
python3 $S/images/static_ads.py refs $P --dry-run          # refs.jpg per ad + the prompt (free)
python3 $S/images/static_ads.py draft $P --ad boss-scale   # 2 takes at the first size, quality medium
python3 $S/images/static_ads.py sizes $P --ad boss-scale --pick 1   # the other sizes from take 1, quality high
python3 $S/images/static_ads.py sheet $P                   # every final ad on /tmp/cs/ads/ads.jpg
```

Files: `/tmp/cs/ads/<ad>/` → `refs/`, `draft/<ad>-1.png` (raw) + `-view.png` (with proof), `final/<ad>-<size>.png`.
Deliver: copy `final/` into `~/Desktop/<job>/ads/`.

## Plan fields (`ads` in the plan)

| Field | |
|---|---|
| `name` | file names |
| `hook` | a key in the game's `ad-hooks.json` |
| `refs` | `{name: {shot, at, offset, crop?, about}}` or `{name: {file, about}}`; logo is added last |
| `headline`, `gold` | max 5 words; one gold word |
| `vars` | other slots in the hook prompt |
| `scene` | your own prompt instead of the hook's |
| `proof` | 1-based ref number: that real frame goes on top as a small card, lower-right, so the game pixels are never AI. The AI often still puts a hero behind it: check `-view.png`, re-roll |
| `sizes` | first one is the master. Default `4x5 1x1 9x16 1.91x1` |

## Sizes

| Size | Delivered | For |
|---|---|---|
| `4x5` | 1080x1350 | Meta/Instagram feed (best default) |
| `1x1` | 1200x1200 | Meta, Google App campaigns |
| `9x16` | 1080x1920 | Stories, Reels, TikTok; top 12% and bottom 25% kept clear |
| `1.91x1` | 1200x628 | Google App campaigns, ad networks |
| `16x9` | 1920x1080 | TikTok landscape, YouTube |

The API wants multiples of 16, so each size is made a bit bigger and scaled down.

## Model

`gpt_image.py` defaults to `gpt-image-2.5-sunburst` (OpenAI's newest, best at keeping references and spelling).
`--model gpt-image-2.5-flare` is faster for drafts. Up to 16 refs per call. Cost is token-based (~$0.05-0.25
per image at high); each take's `.json` has the real usage.

## Check every ad before showing it

- Read the image. Headline spelled right? Re-roll if not.
- Characters look like ours (compare with `refs.jpg`)? Logo unchanged? Words in `about` steer it: "walrus" added tusks the boss doesn't have.
- Faces showing? Groups tend to come out seen from behind.
- Nothing that isn't in the game: no invented characters, items, features or UI. Numbers only if real.
- 9:16: nothing important in the top 12% or bottom 25%.
- Claims must be true: no "day 1", "#1", "only 1% win" unless we can prove it (`rejections.md`).
