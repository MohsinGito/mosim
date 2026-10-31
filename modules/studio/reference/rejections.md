# Rejections: what gets content refused

Rules change. Before a store upload or a big ad spend, check the console's current rules. Checked 2026-10.

## App Store (App Preview videos, screenshots)

| Rejected for | Do instead |
|---|---|
| Footage not captured from the app (guideline 2.3.4): AI video, concept art, live action | only real game captures; text, narration and design overlays are allowed |
| Device frames, hands, people | none in previews; frames are fine in screenshots only |
| Wrong spec | 15-30 s, 30 fps, 1080x1920 or 886x1920 (iPhone), 1200x1600 (iPad), H.264, stereo AAC 256k+: `reframe.py <mp4> <dir> appstore ipad`, then `qc.py --platform appstore` |
| Long intro, logo open, heavy effects | gameplay from the first second; light transitions; short outro |
| Prices, "free", other platforms, ranking claims | no `PLAY FREE`: set `endButton: ""` for store versions |
| Not what the app does | show the core loop |

## Google Play (screenshots, feature graphic, promo video)

| Rejected for | Do instead |
|---|---|
| Ranking or award claims: "#1", "Best", "Top", "App of the year", "Popular" | describe the game, not its rank |
| Price or promo text: "free", "sale", "-50%", "new" | none on store art |
| Calls to action: "download now", "play now", "install" | none on screenshots or the feature graphic |
| Art that doesn't show the real game | real captures; text and a backdrop around them are fine (`polish.py`) |
| Promo video | a YouTube link, ads off on that video, not age-restricted; real gameplay within 10 s; only the first 30 s autoplay, muted |
| Device frames, fingers, store badges, taglines over 20% of the image | none on store art |

## Paid ads (Meta, TikTok, Google/YouTube, ad networks)

| Rejected or banned for | Do instead |
|---|---|
| Gameplay that isn't in the game, or isn't its core (UK ASA: Playrix 2020, AppQuantum 2022, Evony 2024; Evony's footage was real) | real captures of the core loop; a "fail" must be a real loss in the real game; "not actual gameplay" small print doesn't help (`ua.md`) |
| Ad promises one thing, store page shows another | the store page must show what the ad shows |
| Fake UI: fake buttons, fake notifications, fake system pop-ups | only our game's own UI |
| Rewards or numbers the player can't get | real values from real saves (the library uses them) |
| Text over the platform's own buttons | keep text out of the safe zones (`review.py safe`) |
| Music without a licence | Eleven Music: indie-games licence only (`sound.md`); game music is ours |

Each game's own traps: `tools/promotions/notes.md`.
