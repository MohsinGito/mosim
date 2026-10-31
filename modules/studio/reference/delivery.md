# Delivery

Platform limits change. Check the console's current rules before a store upload.

## Sizes

| Where | Size | Length | Notes |
|---|---|---|---|
| TikTok, Reels, Shorts | 1080x1920 | 9-30 s best for ads; Shorts max 60 s | safe zones below |
| Instagram / Facebook feed | 1080x1350 (4:5) or 1080x1080 | 15-30 s | `reframe.py ... 4x5 1x1` |
| YouTube, landscape ads | 1920x1080 | any | `reframe.py ... 16x9` |
| App Store preview | 1080x1920 / 886x1920; iPad 1200x1600 | 15-30 s, 30 fps | `reframe.py <mp4> <dir> appstore ipad`; up to 3 per locale; set the poster frame |
| Google Play video | YouTube link | 30 s-2 min suggested | ads off on that YouTube video |
| Play / App Store screenshots | 1080x1920 | - | Play: 2-8, PNG/JPEG, sides 320-3840 px |
| Play feature graphic | 1024x500 | - | see `store-listing/README.md` |

## Safe zones (1080x1920 Reels/TikTok)

Top 270 px, bottom 670 px and the right 140 px are under the app's buttons and captions (Meta: 14% top, 35% bottom, 6% sides).
TikTok's zone moves with caption length: keep it short. Keep titles, the hook and the logo out of them:
`python3 $S/edit/review.py safe <mp4> 1 /tmp/cs/safe.jpg`.

## Paid ad asset packs

| Network | Give it |
|---|---|
| Meta | 9:16 (Reels, Stories) + 4:5 (Feed) per video; statics 4:5 + 1:1 + 9:16; up to 50 ads in an Advantage+ app campaign |
| TikTok | 9:16 video with sound; 3-5 clearly different ads per ad group |
| Google App | per ad group up to 20 videos in each of 16:9, 9:16, 1:1 (10-60 s, on YouTube), 20 images per 1.91:1 / 1:1 / 4:5, 5 headlines, 5 descriptions, HTML5 playables (ZIP ≤5 MB) |
| AppLovin | 9:16 video ≤60 s + an end card or playable (single HTML ≤5 MB) |
| Unity, Mintegral, Moloco, Liftoff | video + playable, each ~5 MB, packaging differs per network |

Playables (we don't build them yet): first tap by ~5 s, a hand cue not a text tutorial, first tap never opens the store,
store only after a moment of fun. AppLovin carries most playable traffic.

Music for paid ads: our own (Eleven Music, game music) works everywhere. TikTok's Commercial Music Library doesn't play on its ad network; Meta Reels ads can't use licensed songs.
AI-made assets need a label in some regions on Google (EU, India, New York).

Store versions break ad habits: no `PLAY FREE`, no prices, no rank claims. Read `rejections.md` first.

## Encoding

`edit.py` writes H.264 CRF 16, yuv420p, 60 fps, AAC 192k 48 kHz, faststart: right for every platform except the App Store (30 fps, 256k+ stereo audio: `reframe.py ... appstore`).
Smaller file for chat or email: `ffmpeg -i in.mp4 -c:v libx264 -crf 24 -preset medium -c:a aac -b:a 128k -movflags +faststart out.mp4`.

## Loudness

Target -14 LUFS integrated, true peak -1 dBTP or lower (YouTube, TikTok, Reels all normalise near this).
`mix.py` aims there; `qc.py <mp4> --platform <where>` checks (`appstore` also checks 15-30 s, 30 fps, audio); `qc.py <mp4> --fix` corrects any video.

## Folder

`deliver.sh` writes `~/Desktop/<job>/video/`, `screenshots/`, `clips/` (raw library clips). Name videos
`<job>-<length>-<ratio>.mp4`, e.g. `boss-ad-15s-9x16.mp4`.
