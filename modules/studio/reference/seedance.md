# AI video (Seedance on OpenRouter)

`V=$S/video`. Stdlib Python, no installs.
Key: `OPENROUTER_API_KEY` in Klin's `.env` (set it in Klin's Setup).

Use it for anything filming can't give: cinematic intros, beast reveals, hero close-ups, story beats, transitions,
animated key art, logo stings, loops. Mix it with real gameplay or use it alone.

## Rules

- **English only.** Every spoken line, voice and sound is in English. Say it in the prompt: "All dialogue is spoken in English."
- **One clip per shot.** No `--count`. Render once at the final resolution; re-roll only that shot if the user asks.

## Commands

```bash
python3 $V/seedance.py models                      # models, limits, credits left (free)
python3 $V/seedance.py gen --prompt "..." --seconds 5 --aspect 9:16 --out /tmp/cs/ai/x.mp4
python3 $V/seedance.py gen ... --dry-run           # request + cost guess, spends nothing
python3 $V/seedance.py shot /tmp/cs/ai/x.mp4 ai-x   # into the library as shot "ai-x"
python3 $V/openrouter.py credits
```

`gen` flags: `--first img`, `--last img`, `--ref file` (repeat), `--res 480p|720p`, `--aspect`, `--size WxH`,
`--seed`, `--no-audio`, `--model`, `--opt key=value` (passthrough, e.g. `watermark=false`), `--no-wait`.
Each take writes `x.json` next to it: the request, job id, real cost. Re-roll by changing the prompt or seed.

## Ways to make a video

| Want | Do |
|---|---|
| A scene from words | `--prompt` only |
| A game screenshot that comes alive | `--first frame.png` (from `lib.py frame`); the shot starts exactly on it |
| Move from one image to another | `--first a.png --last b.png`: a transition, a reveal, a before/after |
| Our heroes or beasts in a new scene | `--ref beast.png` (crop the character, up to 30 images); name it `<Image 1>` in the prompt |
| Copy a camera move, motion or sound | `--ref https://...mp4` / `--ref https://...mp3` as `<Video 1>` / `<Audio 1>` |
| Change part of a clip | `--ref https://...mp4`, prompt `Strictly edit <Video 1>, changing ... Keep everything else.` |
| Make a clip longer | `--ref https://...mp4`, prompt `Extend <Video 1>, the first frame continues from its last frame, then ...` |

Edit, extend and video/audio refs follow Seedance's docs; not yet tried here.
Refs are numbered per kind in the order given; the script prints the map (`<Image 1> = beast.png`).
Video and audio refs must be `https://` links; images can be local files.

## Models

| Model | Use for | Length | Res | ~$ per 5 s, 9:16 |
|---|---|---|---|---|
| `bytedance/seedance-2.5` (default) | best quality, multi-shot, refs, up to 30 s | 4-30 s | 480p, 720p | 0.52 (480p), 1.16 (720p) |
| `bytedance/seedance-2.0` | 1080p or 4K output | 4-15 s | to 4K | 0.76 (720p) |
| `bytedance/seedance-2.0-fast` | cheap drafts | 4-15 s | 480p, 720p | 0.45 (720p) |

Render at 720p. Prices move: `models` shows the live rate.

## Writing the prompt

One block, in this order. Skip what doesn't matter:

1. **Style:** "bold cartoon, thick black outlines, flat bright colours" (or "keep the style of <Image 1>").
2. **Refs:** what each one gives. "Refer to the armored whale in <Image 1>, same design, ignore the game interface."
3. **Place and light:** "night, moonlit stone road, blue-leaved trees".
4. **Shots with times:** "Shot 1 (0-2s): low angle, the beast rears up and roars. Hard cut. Shot 2 (2-5s): slow push-in on its glowing eye."
5. **Camera:** locked, push-in, orbit, tracking, low angle, handheld shake. One move per shot.
6. **Sound:** "deep roar, thunder, crashing water. No music." (Music comes from our mix.) Dialogue: "All dialogue is spoken in English."
7. **What stays out:** "no text, no UI".

Good to know:
- Strong verbs and one clear action per shot beat a long list of adjectives.
- Long clips: give each stage one event and an end state the next stage starts from.
- Words on screen come out wrong. Add text in our titles, not in the prompt.
- Moves on a map ("sail to the X") may go the wrong way. Say the screen direction: "moves up and to the left".

## Using a take in an edit

1. `python3 $V/seedance.py shot <take.mp4> ai-<name>`: scales to 1080x1920 60 fps, saves its sound as `ai/ai-<name>`.
2. Cut it like any shot: `{"shot": "ai-<name>", "at": "start", "offset": 0, "frames": 150, "sfx": "ai/ai-<name>"}`.
   Every cut field works (speed, push, shake, `in` transitions, titles).
3. A good pattern: AI reveal, `"in": "white"`, then the same moment in real gameplay.

Not 9:16? Make the take in the aspect you need, or `shot` crops it to fill.

## Facts (seen)

| | |
|---|---|
| Time | ~140 s for a 4-5 s 480p clip |
| Cost | guess within 3% of the bill. 4 s 480p first frame $0.42; 5 s 480p with an image ref $0.52 |
| Output | H.264 24 fps with AAC sound; 480x854 at 480p 9:16 |
| First frame | keeps the game's art, colours and readable text from the image |
| Image ref | kept a beast's exact design and dropped the game UI when told to |
| `--last` | needs `--first` too; alone it fails with a 400 |
| Audio flag | ~1 in 6 takes fails "output audio may be related to copyright"; re-run that shot |
| Morph | AI shot `--last` = a game frame, then cut the game from that frame: no visible join |
| Real person | 400 `may contain real person` on a realistic face (a key frame, or a frame taken from a take). Re-make the key as a clear 3D cartoon (`story_shots.py` does it once) |
| Same character | key 1, then every key made with `--ref` key 1 ("Same pirate as Image 1 ..."): stays the same across shots |
| Errors | 400 lists the allowed values; `Only HTTPS URLs are allowed` = a local video or audio ref |

## Stores and ads

AI footage is not gameplay. App Store previews: real captures only. Ads: it can't show gameplay the game doesn't
have. Read `rejections.md` before anything for a store or a paid ad.
