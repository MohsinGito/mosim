# ffmpeg recipes

Re-encode when trimming (`-c copy` can drop frames at a cut). Always `-pix_fmt yuv420p -movflags +faststart` for delivery.
Library clips are constant 60 fps, so frame `n` = `-ss n/60`.

| Job | Command |
|---|---|
| Clip a range | `ffmpeg -ss 4.5 -i clip.mp4 -t 3 -c:v libx264 -crf 16 -pix_fmt yuv420p out.mp4` |
| Half speed | `ffmpeg -i in.mp4 -vf "setpts=2*PTS" -an out.mp4` |
| Smooth slow-mo (slow to render) | `-vf "setpts=4*PTS,minterpolate=fps=60:mi_mode=mci"` |
| One frame | `ffmpeg -ss 2.0 -i in.mp4 -frames:v 1 out.png` |
| GIF preview | `ffmpeg -i in.mp4 -t 4 -vf "fps=15,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" out.gif` |
| Smaller file | `ffmpeg -i in.mp4 -c:v libx264 -crf 24 -c:a aac -b:a 128k -movflags +faststart out.mp4` |
| Replace music | `ffmpeg -i in.mp4 -i m.wav -map 0:v -map 1:a -c:v copy -c:a aac -shortest out.mp4` |
| Loudness fix | `python3 $S/edit/qc.py in.mp4 --fix` |
| Two clips side by side | `ffmpeg -i a.mp4 -i b.mp4 -filter_complex "[0:v][1:v]hstack" out.mp4` (before/after) |
| Length, size | `ffprobe -v error -show_entries format=duration:stream=width,height -of csv=p=0 in.mp4` |

## Filters this machine has

`xfade` (58 transitions), `zoompan`, `rgbashift`, `chromashift`, `gblur`, `vignette`, `eq`, `colorbalance`, `lut3d`,
`minterpolate`, `loudnorm`, `ebur128`, `scdet`, `blackdetect`, `freezedetect`, `silencedetect`, `drawbox`.
**No `drawtext`**: render text with `titles.mjs` (HTML in Chrome) and overlay the PNG.

## Effects by hand

| Effect | Filter |
|---|---|
| Hit-stop | `loop=loop=8:size=1:start=40,setpts=N/(60*TB)` |
| Shake | zoom in 3% then move `x`/`y` with `sin(on)*exp(-on/9)` inside `zoompan` (see `fx.py camera`) |
| RGB glitch | `rgbashift=rh=-14:bh=14:enable='lt(t,0.12)'` |
| White flash in | `fade=in:st=0:d=0.14:color=white` |
| Transition | `[a][b]xfade=transition=smoothleft:duration=0.13:offset=<len(a)-0.13>` (inputs need `fps=60,settb=1/60`) |
