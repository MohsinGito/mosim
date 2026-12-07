# Studio video: fast recording and a light, pro-grade video editor

Status: Phases 1–6 built (2026-11-25), including Phase 2's media layer, Phase 3's proxies and Phase 4's Reverse; Phase 7 (agent help) left · mockups: `.mockups/studio-v3.html` (Studio), `.mockups/studio-video.html`
(video editor), `.mockups/studio-record.html` (recording settings), `.mockups/studio-tools.html` (tool list).
The earlier pro pages (`studio-edit.html`, `studio-color.html`, `studio-audio.html`, `studio-export.html`) are
the reference for tools that sit behind **More** in the simple editor.

## Why

Studio makes trailers, store previews, social clips and ads from the game. Today a clip is recorded with
`MediaRecorder` in the game page, cut into 1-second pieces, **base64-encoded into JSON**, sent over the live
link, decoded in Rust and appended to a file (`runtime/src/core/capture.ts`, `crates/core/src/daemon/link.rs`
`record-piece`). It is slow (≈33% bigger payload, JSON parsing of megabyte strings, one-at-a-time sends) and the
clip only exists after the last piece arrives. There is no editor at all.

Goal: recording that is ready the instant you press Stop, and an editor that feels like a native pro app while
Mosim stays small. **Performance is the first requirement, not a polish step.**

## What the user sees

- **Studio is one tab**: every picture and video (recorded in Play, imported, or made in Studio). Hovering a
  card shows **Edit**.
  - A **picture** opens in the picture editor we already have (`apps/web/src/areas/art/ArtEditor.tsx`,
    `useImageEdit.ts`), as an open-file pill in the Studio header.
  - A **video** opens the video editor as its own pill. Several can be open; Studio stays one click away.
- **Video editor** (`studio-video.html`): icon column + shelf (clips, music, text, transitions, effects,
  stickers/game art, looks), a big stage with a floating play deck, a contextual inspector
  (Frame · Look · Sound · Speed for clips; text and music get their own), and a timeline with a floating tool
  group, a clip bar under the picked clip, cut-on-playhead and transition dots between clips.
- **More** reveals the pro tools without changing the layout: keyframes and curves, color wheels/curves/scopes,
  mixer, ripple/roll/slip/slide, masks.
- **Record** (header button and Play's record button) uses the settings from `studio-record.html`.
- **Export** picks destinations (App Store, Google Play, Steam, YouTube, TikTok/Reels/Shorts, files), shows
  each shape before exporting, checks store rules, and runs in the background.

## Performance rules (apply to every phase)

1. **Never decode or encode video on the CPU in JS, and never in Rust.** All video decode/encode goes through
   **WebCodecs** (`VideoDecoder`/`VideoEncoder`), which uses the machine's hardware video chip (VideoToolbox on
   macOS, Media Foundation on Windows). This is the single biggest reason Mosim stays light: **no ffmpeg, no
   bundled codec libraries**, no native FFI (our Rust forbids `unsafe`).
2. **Rust owns the disk, the document and the heavy non-pixel work**: file I/O, MP4 demux/mux, the media index,
   audio decode/analysis (pure Rust), caches, the edit document, undo history, export jobs and checks.
3. **Pixels stay on the GPU.** Decoded `VideoFrame`s go straight into WebGPU textures (`importExternalTexture`),
   effects are shader passes, and nothing is read back to the CPU except at export (and then only as encoder
   input, which also stays on the GPU path).
4. **The UI thread only draws UI.** Decoding, compositing, audio mixing and export run in workers / an
   `AudioWorklet`. The timeline is one `<canvas>` (not a DOM node per clip), so 1,000 clips scroll at 60 fps.
5. **Bytes move as bytes.** Binary WebSocket frames and HTTP `Range` reads. No base64, no JSON around media.
6. **Bounded memory.** Every cache has a budget and an LRU: decoded frames (GPU memory budget), decoders (pool
   cap), thumbnails, waveforms. Nothing grows with clip length.
7. **Do the work once.** Probes, thumbnails, waveform peaks, beat grids, loudness and proxies are computed once
   per file (keyed by content hash) and cached on disk.
8. **Lazy everything.** The editor is a separate code chunk loaded on first open; the core does no Studio work
   until Studio is used. Mosim's idle memory and start time don't change.
9. **Measure, don't guess.** Each phase ends with the benchmark numbers below, run on fixture media, recorded in
   the PR. A phase is not done if a budget regresses.

## Architecture

```
 Game page (runtime)                Rust core (daemon)                      Editor (apps/web)
 ───────────────────                ──────────────────                      ─────────────────
 canvas → VideoFrame                link: binary frames ──▶ clip sink       Studio list, pills, inspector (React)
 VideoEncoder (H.264, HW)  ──────▶  fMP4 writer (streams to disk)           Timeline (one canvas)
 AudioEncoder (AAC/Opus)            replay ring buffer (last N s)            ┌─ engine worker ──────────────┐
 game events / hero position ────▶  sidecar: marks.json, focus.bin         │ demux index → VideoDecoder pool│
                                                                            │ frame cache (GPU budget)       │
                                    crates/media                            │ WebGPU compositor (WGSL)       │
                                     probe, demux index (sample table)  ◀── │ text → texture cache           │
                                     audio decode (symphonia)               │ export: VideoEncoder/AudioEnc  │
                                     peaks, loudness (EBU R128), beats      └───────────────┬───────────────┘
                                     MP4 mux (faststart), store checks  ◀── encoded chunks ─┘
                                     cache (content-hashed)                 AudioWorklet mixer (master clock)
                                    crates/engine/src/studio/edit.rs
                                     edit document, ops, undo, validation
```

### Who does what

| Job | Where | Why there |
|---|---|---|
| Encode recordings | Game page, WebCodecs | Only place the frames exist; hardware encoder |
| Write recordings | Rust | Streams to disk; file is valid at every fragment |
| Demux / sample index | Rust | Fast, pure Rust; worker fetches exact byte ranges |
| Video decode, effects, compositing | Editor worker, WebCodecs + WebGPU | Hardware decode, GPU pixels |
| Audio decode for analysis | Rust (symphonia, pure Rust) | Waveforms, loudness, beats without the UI |
| Audio playback / mixing | `AudioWorklet` | Real-time, sample-accurate, master clock |
| Edit document, ops, undo | Rust (source of truth) + TS mirror | Agents and CLI edit the same file; UI applies ops instantly |
| Export encode | Editor worker, WebCodecs | Hardware encoder |
| Export mux, checks, queue | Rust | Correct MP4 (faststart), store rules, background jobs |

## Files on disk

Everything stays in `.mosim/` (Mosim never writes elsewhere in the project):

```
.mosim/studio/
  media/<name>.mp4             recordings (fragmented MP4, H.264 + AAC) and imports
  media/<name>.marks.json      marked moments from the game (events, manual marks)
  media/<name>.focus.bin       hero/camera position per frame (for smart reframe)
  pictures/<name>.png          screenshots and stills
  edits/<id>/edit.json         one video edit (timeline document)
  edits/<id>/exports/…         exported files
```

Derived data (thumbnails, peaks, beat grids, loudness, proxies, sample indexes) lives in the **app cache**
(`dirs::cache_dir()/Mosim/media/<content-hash>/`), not in the project, so repos stay small. It's rebuilt on
demand if deleted.

## Phase 1: recording that's ready at Stop

Replaces `MediaRecorder` + base64 pieces. Matches `studio-record.html`.

**Runtime (`runtime/src/core/capture.ts`)**
- After each rendered frame (Phaser and Three devlinks already hook the loop), make a `VideoFrame` from the
  canvas (scaled with an `OffscreenCanvas` only when the chosen size differs) and `encode()` it with a
  hardware `VideoEncoder` (`avc1.640033`, keyframe every 1 s so editing seeks are cheap). Frame timestamps come
  from the game clock, not wall time.
- Audio: the game's Web Audio output → `MediaStreamTrackProcessor` → `AudioEncoder` (AAC where the platform
  has it, else Opus). Music and effects on separate tracks when the engine routes them separately.
- Back-pressure: watch `encodeQueueSize`. In normal mode, skip a frame rather than stall the game. In
  **Never drop a frame** mode the runtime steps the game clock by a fixed `1/fps` and waits for the encoder,
  so output is perfect even if the game runs slower than real time.
- Send each `EncodedVideoChunk`/`EncodedAudioChunk` as a **binary** link frame: a 16-byte header (clip, track,
  key flag, timestamp, duration) + the bytes. JSON stays only for start/stop control.
- **Clean picture**: hide game UI/debug draw via the existing runtime hooks while recording.
- Game events (`boss-hit`, `level-up`, …) and manual marks go out as small JSON messages → `marks.json`.
- Hero/camera position per frame → `focus.bin` (used by smart reframe in Phase 5).
- Keep `MediaRecorder` as a fallback only where WebCodecs is missing.

**Core (`crates/core/src/daemon/link.rs`, new `crates/media`)**
- Accept binary frames on the link socket; hand them to a clip sink task (bounded channel, never blocks the
  link reader).
- The sink writes a **fragmented MP4** (`ftyp`+`moov` up front, then one `moof`+`mdat` per ~0.5 s) through a
  `BufWriter`. The file is playable at every fragment boundary, so **Stop = write the last fragment, close,
  notify**. No renames of huge files, no re-mux.
- **Replay buffer**: the sink keeps the last N seconds of encoded chunks in memory, trimmed at keyframes
  (≈45 MB for 30 s at 12 Mbps; the setting shows the cost). **Save last 30 s** writes them as a clip.
- On save, queue background prep in Rust: sample index, audio peaks, loudness. Thumbnails are made by the
  editor worker on first view (it has the hardware decoder) and written back to the cache.
- New link message types and RPCs (one line each in `rpc.rs` + handler): `studio.recordSettings`,
  `studio.saveReplay`. Settings are plain `TS` types.

**Recording settings** (per project, `.mosim/studio/settings.json`): size (game size/720p/1080p/1440p/4K), fps
(30/60/120), quality (Light/Good/Best/For editing = bitrate presets), shape (16:9, 9:16, both), clean picture,
never drop a frame, sound tracks, countdown, replay length, new clip per scene, auto marks, shortcuts.

**Done when**: Stop → clip in the Studio list < 300 ms; recording costs the game < 1 ms per frame at 1080p60;
a 10-minute recording uses flat memory; a killed game leaves a playable file up to the last fragment.

**Built** (2026-11-25): `crates/media` (chunk frame, fragmented MP4 writer, replay ring, probe),
`crates/core/src/daemon/recorder.rs` (one sink thread per game link), `runtime/src/core/recorder.ts`
(WebCodecs encoder; Phaser hooks for frames, holding the loop, clean picture, focus, scenes, moments),
`studio.recordSettings` / `studio.setRecordSettings` / `studio.saveReplay`, recording settings dialog (Play and
Studio), Mark moment, Save last…, countdown. `MediaRecorder` stays as the fallback.

Measured:

| Measure | Result | Source |
|---|---|---|
| Stop → clip ready | 22 ms (incl. 20 ms poll step) | `crates/core/tests/recording.rs`, debug and release |
| Recording cost per frame, 1280×720 canvas → 1080p60 | avg 0.28 ms, p95 0.60 ms, max 1.6 ms | headless Chrome for Testing 1243, this Mac, 180 frames |
| Browser-encoded clip decodes | 180/180 frames, AAC track, no decoder errors | ffmpeg/ffprobe on the writer's output |
| Cut-off file | plays up to its last whole fragment | `crates/media/tests/record.rs` |
| 10-minute recording memory | not measured (the writer holds ≈0.5 s of samples) | — |

Not built in Phase 1: the mockup's other sources (scenario take, trailer camera, phone, whole screen), face
camera, microphone, separate music/effects tracks, and keyboard shortcuts. "Hide game buttons and score" hides
the game's Mosim layouts only; Three.js games get frames, sound and moments but no loop hold, clean picture or
focus.

## Phase 2: one Studio tab, Edit, and the media layer

- `StudioArea` becomes the single library (`studio-v3.html`): groups (Made in Studio, Recorded in Play,
  Pictures), filter All/Videos/Pictures, search, Record, Import, New video. Old screenshot projects become
  pictures plus an existing "store screenshots" flow reached from a picture's menu.
- Open-file pills in the Studio header; route `studio/<kind>/<id>`; pills persist per project.
- Picture **Edit** → `ArtEditor` mounted inside Studio for that file (no copy; it edits the file in place).
- **`crates/media`** (new, pure Rust): `probe` (duration, size, fps, codecs, rotation), `index` (sample table:
  byte offset, size, pts, key flag, for MP4 and fMP4), `peaks` (multi-resolution min/max, binary), `loudness`
  (EBU R128 integrated/short-term/true peak), `beats` (onset detection + tempo → beat grid), `mux` (MP4,
  faststart). Audio decode via `symphonia` with only the needed features (isomp4, aac, mp3, wav, flac, vorbis).
  Work runs on the existing `rayon` pool; results cached by content hash.
- Imports: MP4/MOV (H.264/HEVC/AV1 as the platform decodes), WebM (VP9/AV1) via a small Rust Matroska index,
  pictures, audio. Formats the hardware can't decode are shown as "can't play here" (no software fallback; we
  don't bundle codecs).
- `StudioMedia` gains `duration`, `size`, `fps`, `hasAudio`, `ready` (index/peaks done). Run
  `npm run gen:types`.

**Done when**: Studio with 500 items opens < 150 ms (virtualized grid, thumbnails lazy); index + peaks for a
5-minute 1080p clip < 1 s.

**Built** (2026-11-25): one library (`apps/web/src/areas/studio/StudioArea.tsx`, `Library.tsx`, `items.ts`)
grouped Made in Studio / Recorded in Play / Imported, filters All · Videos · Pictures · Sounds, search, Record,
Import (button or drop; `PUT /studio-import/<project>` → `.mosim/studio/imports/`), hover Edit/Open with
Rename, Show in folder, Delete (sidecars too). Open files are tabs (route `studio/<picture|video|sound>/<path>`,
kept per project). Pictures open in the picture editor and save in place or as a new picture
(`studio.savePicture`); videos and sounds open in a player with their details and marked moments. Store
screenshot sets moved to `studio/sets` (`Sets.tsx`), reached from the library's More menu or a picture's menu.
`StudioMedia` gained `width`, `height`, `durationMs`, `fps`, `hasAudio`, `marks`, read from file headers
(`crates/media` probe for MP4/MOV, `imagesize` for pictures) and kept in memory by size and time.
Checked in the running web app (headless Chrome for Testing): library, a video tab, a picture rotated and
saved in place (1920×1080 → 1080×1920), an import, a refused `.txt` import.

**Built later** (2026-11-25, the media layer): `crates/media/src/audio.rs` (sound decoding with `symphonia`,
only isomp4, aac, mp3, wav, pcm, flac, vorbis, ogg, mkv), `peaks.rs` (min/max per 10 ms, 4 zoom levels,
binary `peaks.bin`), `beats.rs` (spectral-flux onsets, tempo by autocorrelation, beat grid by dynamic
programming, strong hits), `webm.rs` (WebM/MKV length, size, frame rate from the headers). Loudness reuses
Phase 5's meter. `crates/engine/src/studio/analysis.rs`: the content key (SHA-256 of the length and three
1 MB samples), the app cache (`<cache>/Mosim/media/<key>/`, `MOSIM_MEDIA_CACHE` overrides), one decode for
peaks + loudness + beats + hits, started in the background after a recording, a saved replay or an import,
and `studio.mediaAnalysis`. Sounds the browser can't read straight (MP3, Ogg, FLAC, WAV) are decoded once to
16-bit samples in the cache and indexed as `pcm-s16`, so game music in any of those formats plays and
exports. `GET/PUT /studio-cache/<key>/<file>` serves the cache (the editor writes only thumbnail strips).
Timeline: thumbnails (key frames only, decoded by the video chip in `engine/thumbs.worker.ts`, one JPEG
strip per file, saved to the cache), waveforms from the peaks on sound clips and under videos with sound,
beat ticks on music, and snapping to beats. Library: **New video** starts an empty edit. Sound files and
WebMs now show their length.

| Measure | Result | Source |
|---|---|---|
| Index + peaks, 5-minute 1080p60 fragmented MP4 (1 GB) | index 1.5 ms, + peaks 606 ms (+ beats and loudness: 782 ms in all) | `crates/media/tests/audio_ffmpeg.rs` (ignored test), release |
| Beat grid on 120 BPM clicks | 120.0–120.1 BPM; beats within 30 ms of each click | `beats.rs` tests, `audio_ffmpeg.rs` |
| Formats decoded | fragmented MP4 (AAC), MP3, Ogg Vorbis, FLAC, WAV, M4A | `audio_ffmpeg.rs` |
| 20 s MP3 added to an edit | plays, exported file has its sound | headless Chrome for Testing 1243 + ffmpeg |

Still not done in Phase 2: the 500-item open time is not measured (cards use `content-visibility: auto`
instead of a virtual list); WebM video isn't editable (only its length is read; the editor's sample index
reads MP4/MOV); sound in WebM/Ogg Opus isn't decoded (`symphonia` 0.5 has no Opus).

## Phase 3: the playback engine and the edit document

**Edit document** (`crates/engine/src/studio/edit.rs`, `TS` exported)
- `Edit { settings (size, fps, shape, sample rate), tracks[], markers[] }`; `Track { kind: video|text|audio,
  clips[] }`; `Clip { id, media | text | color, start, in, out, speed, transform, look, effects[],
  keyframes{prop → [t, value, ease]}, volume, fades }`. Times are integer **microseconds** (no float drift).
- Edits are **ops** (`insert`, `move`, `trim`, `split`, `delete`, `set`, `addEffect`, …). The UI applies an op
  locally at once (TS mirror) and sends it to core (`studio.editApply`), which validates, applies, journals it
  for undo/redo and writes `edit.json` atomically (debounced). Agents and the CLI use the same ops.
- Rust and TS share **golden op fixtures** (`schemas/studio-ops/*.json`: doc before, op, doc after) run by both
  test suites, so the two never drift.

**Engine worker** (`apps/web/src/areas/studio/engine/`)
- Fetches the sample index from core, then reads exact sample byte ranges with HTTP `Range` from `/f/…`
  (served by `ServeFile`, already range-capable) and feeds `VideoDecoder`.
- **Decoder pool**: one decoder per active clip, capped (default 4), idle ones closed after 5 s. GOP-aware
  seek: start at the nearest keyframe, drop frames until the target.
- **Frame cache**: decoded `VideoFrame`s keyed by (media, pts), budgeted by GPU memory (default 512 MB), LRU,
  always `close()`d. Look-ahead decoding along the play direction.
- **Proxies** for smooth scrubbing on long or 4K clips: made in the background by the worker (540p, keyframe
  every 0.5 s) with the hardware encoder, stored in the cache. Playback uses originals; scrubbing and the
  timeline use proxies when present.
- **Compositor**: WebGPU on an `OffscreenCanvas` (WebGL2 fallback). Per frame: resolve visible clips → import
  each frame as an external texture → one pass per layer (transform, crop, opacity, blend) with effects
  fused where possible. Text is drawn once per text state with Canvas2D into a cached texture.
- **Audio**: `AudioDecoder` → PCM ring buffers → `AudioWorklet` mixer (volume, fades, pan, ducking). The
  audio clock is the master; video frames are picked for the audio time, so A/V never drifts.
- **Timeline**: one canvas, virtualized, thumbnails and waveform peaks drawn from cache at the right zoom
  level, 60 fps drag/trim, snapping to clip edges, playhead, markers and beats.

**Done when** (on an M1 MacBook Air, the floor we target): play 1080p60 with 3 video layers + 2 effects at a
steady 60 fps; seek/scrub shows the frame < 50 ms (proxy) / < 120 ms (original); editor opens < 300 ms;
editor JS chunk < 300 KB gzip; idle memory with the editor closed unchanged.

**Built** (2026-11-25): `crates/media/src/index.rs` (sample index of plain and fragmented MP4/MOV:
codec string, decoder description, byte offset, size, times, key frames; edit lists honoured),
`crates/engine/src/studio/edit.rs` (document, 17 ops, validation, undo/redo kept while Mosim runs, saved
on every op), 30 golden fixtures in `schemas/studio-ops/` run by both suites, RPCs `studio.mediaIndex`,
`studio.edits`, `studio.edit`, `studio.editCreate`, `studio.editApply`, `studio.editUndo`,
`studio.editDelete`, part `studioEdits`. Engine in `apps/web/src/areas/studio/engine/`: `ops.ts` (mirror),
`video.ts` (Range reads, one decoder per clip on screen, pool cap 4, idle close 5 s, key-frame seek),
`frames.ts` (frame cache, 512 MB budget, LRU, frames behind the playhead dropped while playing),
`gpu.ts` / `gl.ts` (WebGPU with external textures, WebGL2 fallback; transform, crop, flips, opacity,
fades, look, vignette, pixelate), `audio.ts` + `mixer.worklet.ts` (AudioDecoder → worklet mixer with
volume keys and fades; the audio clock drives the picture), `worker.ts`, `engine.ts`. Editor
(`studio/editor/`, its own chunk): stage, play deck, one-canvas timeline (move, move to another track,
trim, snapping, scrub, zoom), cut at playhead (S/B), delete (Shift: close the gap), undo/redo, mute/hide
tracks, dev perf HUD. Studio: **Edit** on a video starts an edit and opens it as a tab; edits listed in
the library.

Measured (this Mac, headless Chrome for Testing 1243 driven over CDP, sound muted):

| Measure | Result | Source |
|---|---|---|
| Index matches ffprobe packet by packet | plain MP4 with B-frames, fragmented MP4, MOV | `crates/media/tests/index_ffmpeg.rs` |
| Playback, 3 × 1080p60 layers + vignette + pixelate + title | 60 fps, 0 dropped in 58.5 s (WebGPU) | engine stats over 3 plays |
| Seek → frame drawn, original 1080p60 (1 s key-frame groups) | 3–19 ms over 8 seeks | `seek` until `drawn` |
| WebGL2 fallback | 60 fps, 0 dropped; seeks 2–18 ms | same, renderer forced |
| Frame cache peak | 510 MB (budget 512 MB) | engine stats |
| Mixer output | clean: largest sample step equals a pure 440 Hz tone's | output captured for 3.7 s |
| Editor chunk / worker / worklet | 10.6 KB gzip / 24.9 KB / 1.9 KB | `vite build` |

**Proxies built later** (2026-11-25): `engine/derive.worker.ts` decodes the file and re-encodes it at 540p
with a key frame every 0.5 s (video chip both ways); the chunks stream to `POST /studio-derive/<key>/proxy`
and `crates/engine/src/studio/derive.rs` muxes them into the cache (`studio.derived` answers its index).
Made in the background for videos over 1080p or 2 minutes; the engine worker reads the proxy while the
playhead moves paused, and the original once it rests 250 ms. A 150 s 720p clip's proxy: 4,500 frames,
300 key frames, made in about 10 s; scrubbing it: 4–20 ms per frame (12 seeks).

Not built in Phase 3: sample indexes in the disk cache (they're kept in memory; reading one takes about
1.5 ms), `npm run bench:studio` (numbers above come from a CDP script), and pitch-kept speed changes
(sound at other speeds is resampled, so pitch moves). Not measured: the M1 MacBook Air floor, editor
open time, idle memory with the editor closed. Undo history is lost when Mosim restarts.

## Phase 4: the simple editor (the mockup)

Turn the video editor mockup (`.mockups/studio-video.html`) into the real editor screen. It uses the playback
engine and edit document from Phase 3 underneath, so this phase is mostly screens and interactions.
- Shelf: clips/pictures/game art (from the project), music and sounds, text styles, transitions, effects,
  stickers, looks. Drag or **Add** puts it at the playhead.
- Timeline basics: select, cut (playhead button and `B`), trim, move, delete with ripple, snapping,
  linked video+sound, undo/redo, markers, zoom/fit, transition dots between clips.
- Clip bar: Cut, Speed (presets + custom; frame-blending later), Freeze, Copy, Delete. Reverse via a
  background reversed proxy.
- Inspector: **Frame** (position, zoom, rotate, crop, flip, opacity), **Look** (looks as pictures, strength,
  brightness/contrast/color/warmth, "use on all clips"), **Sound** (volume, fades, clean-up toggles),
  **Speed**. Text: style tiles, game font and colors, enter animations. Music: volume, ducking, fit to length.
- Shapes: 16:9 / 9:16 / 1:1 / 4:5 per edit with safe-area overlay.
- Autosave every op; "Saved" state in the header.

**Done when**: every action in the mockup works with mouse and keyboard; no interaction drops a frame in the
Chrome performance panel on the 3-layer fixture.

**Built** (2026-11-25): the editor screen from the mockup in `apps/web/src/areas/studio/editor/`:
`VideoEditor.tsx` (layout, keys, saving), `Shelf.tsx` (icon column and shelves: clips and pictures with
search, Add and drag, import by button or drop; music and sound; text styles; transitions; effects; game
pictures as stickers on a layer above; looks), `Stage.tsx` (shape · quality · fps chip, safe areas,
full/half preview quality, floating deck with frame steps, save frame, preview mute, full screen; drag the
picked clip to move it), `Inspector.tsx` (Frame · Look · Sound · Speed; text words, style tiles, game fonts,
colors, size, align, enter animations; music volume, ducking, fit to the video; the edit's name, shape,
quality and fps when nothing is picked), `TimelineCanvas.tsx` (select/cut/text/pan tools with V C T H, track
names, add/delete tracks, transition circles, the picked clip's bar with Cut · Speed · Freeze · Copy ·
Delete, cut button on the playhead, markers with M, snapping toggle, zoom slider and Fit, drop to add) and
`actions.ts` (the actions as ops, tested). The edit document gained `transition` (dissolve, dip to black,
slide, zoom; drawn in `engine/time.ts`) and `duck` (mixed in the worklet), with golden fixtures for both,
and the RPC `studio.editSource` (a Studio file as a clip with its exact length). Freeze and Save frame make
the still in the engine worker (off-screen WebGL2) and save it into Studio. Keys: Space, ←/→ (Shift: 1 s),
Home/End, S or B cut, Delete (Shift closes the gap), ⌘Z/⇧⌘Z, ⌘C/⌘X/⌘V, ⌘D, ⌘A, M, = and −, Shift+Z, Esc.
Fixed on the way: a clip playing to its file's end stalled on its last frames (the decoder now flushes once
the whole file is fed).

Measured (this Mac, headless Chrome for Testing 1243 over CDP, WebGPU, sound muted):

| Measure | Result | Source |
|---|---|---|
| Playback, 14 s edit at 1080×1920: video + sticker layer + animated title, dissolve, vignette, music | 60 fps, 0 dropped, full and half quality | engine stats |
| Dissolve into a clip after one that ends on its file's last frame | 0 dropped (32 before the flush fix) | engine stats |
| Timeline: moving, trimming and scrubbing clips | no long tasks; worst frame 18 ms | `PerformanceObserver` + frame times |
| Editor chunk / worker | 29.4 KB / 10.7 KB gzip | `vite build` |
| Freeze still | the clip's own frame, 1920×1080 PNG | file header |

**Reverse built later** (2026-11-25): **Reverse** / **Forward** in the clip bar sets the clip's `reverse`
(golden fixtures `reverse*.json`). The editor makes a reversed copy once (`derive.worker.ts`: one key-frame
group at a time from the end, 12 frames held at most, up to 1080p) into the cache; preview and export read
it. Reversed clips are silent. Checked: the copy has all 180 frames back to front (SSIM 0.977 against
ffmpeg's `reverse`), plays at 60 fps with 0 dropped, and the export starts on the original's last frame.

Not built in Phase 4: sound clean-up
toggles (Phase 6), the mockup's
Ask for a cut, Captions and Cut to beat (Phase 7) and Export (Phase 5) — left out rather than shown doing
nothing. Transitions go only between touching clips on video tracks, and sound doesn't cross-fade under
them. A video's sound stays part of its clip (no detaching). On the picture only moving is
direct; size and turn are in the inspector. Not measured: ducking by ear (test sound is muted), the M1
MacBook Air floor.

## Phase 5: export

- **Destinations are plugins** (`crates/engine/src/studio/destinations/<name>.rs` + one line in `all()`):
  size, fps, length limits, codec, bitrate, loudness target, caption rules, store checks. First set: App Store
  preview, Google Play (YouTube link), Steam, YouTube, TikTok/Reels/Shorts, Square, Master file, GIF/stills.
- Render is **offline** (not real time): the worker composites each frame and feeds a hardware
  `VideoEncoder`/`AudioEncoder`; chunks stream as binary to Rust, which muxes a faststart MP4 and runs the
  destination's checks. Several destinations share one decode pass where sizes allow.
- **Smart reframe** for other shapes uses the recorded `focus.bin` (the game knows where the hero is), so
  tall/square versions keep the hero in view without any AI.
- Loudness: integrated loudness measured in Rust, gain applied in the mix to hit the destination target
  (−14 LUFS social/stores), true-peak limiter in the worklet.
- Queue in the core (survives closing the editor), progress events over `/ws`, cancel, "show file", and the
  optional "add to the release's store page".

**Done when**: 30 s 1080p export ≥ 5× faster than real time on the M1 floor; 4K30 ≥ 1.5×; App Store preview
passes Apple's spec checks (size, fps, length, audio) in tests.

**Built** (2026-11-25): destinations as plugins in `crates/engine/src/studio/destinations/` (App Store
preview, Google Play, Steam trailer, YouTube, TikTok/Reels/Shorts, Square post, Master file; one file each,
one line in `all()`), each with the rules its own page publishes and that page in `source`: App Store sizes
per device, 15–30 s, ≤ 30 fps, ≤ 500 MB, 44.1/48 kHz stereo; Steam 1920×1080, ≤ 60 fps; YouTube 48 kHz and
its bit-rate table. TikTok/Reels/Shorts and Square carry no rules (their pages disagree), Google Play is a
YouTube upload. `crates/engine/src/studio/export.rs`: what each destination gets from an edit (size by the
edit's shape, fps, length cut to the longest allowed, bit rates, sample rate), the checks before and on the
finished file, records beside each file (`edits/<id>/exports/<name>.mp4` + `.export.json`).
`crates/media`: `mp4.rs` (fast-start MP4 writer: samples spool to disk, `moov` first, no edit lists,
`ctts` for reordered frames, `co64` past 4 GB) and `loudness.rs` (BS.1770-4 / EBU R128 integrated loudness
and 4× true peak, streaming). Core: `daemon/exports.rs` holds the queue (jobs survive closing the editor;
one quiet for 90 s is marked stopped), RPCs `studio.exportPlan`, `studio.exportStart`,
`studio.exportTracks`, `studio.exportFinish`, `studio.exportCancel`, `studio.exportRemove`, part
`studioExports`, and binary routes `POST /studio-export/<project>/<job>` (chunk batches) and `…/loudness`
(the mix, measured as it streams in). Editor: `engine/export.worker.ts` renders offline frame by frame
(WebGL2 compositor → hardware `VideoEncoder`, H.264 High at the lowest level that fits; key frame every
half second), mixes the sound offline with the live mixer's code (`engine/mix.ts`, `offline.ts`), evens it
to −14 LUFS (Mosim's setting) with a −1 dB peak limiter, encodes AAC (Opus where AAC is missing), and
streams chunks to the core; `engine/reframe.ts` is smart reframe (fitted pictures re-fit the new shape;
with Fill, pictures that filled the edit fill the new frame and recordings with a `focus.bin` slide to keep
the hero in view, as `transform.x/y` keys every 0.25 s; stickers and titles keep their place and share of
the frame); `engine/exports.ts` is the queue on the app's side and the shape stills; `editor/ExportView.tsx`
is the screen from the mockup (destinations, a still of each shape with its verdict, size and fit, sound,
the store check with its source, the queue with progress, cancel, show file, delete). Fixed on the way: a
paused seek whose decode took longer than the next request restarted forever (`video.ts`), so stills of
some frames never came.

Measured (this Mac, headless Chrome for Testing 1243 over CDP, release core, 14 s edit with 3 video
layers, a title, a sticker and music):

| Measure | Result | Source |
|---|---|---|
| Export speed, 1080×1920 / 1920×1080 / 886×1920 (with loudness pass) | 6.0× / 6.0× / 6.8× real time | job records |
| Export speed, master file (no loudness pass) | 6.2× | job records |
| Files | H.264 High (level 4.0 at 1080p30), AAC-LC 48 kHz stereo, `ftyp moov mdat`, decode with no errors, 421 frames for 14.04 s | ffprobe / ffmpeg |
| Loudness after evening | −14.0 LUFS on every file (mix measured −18.3) | ffmpeg `ebur128` |
| Loudness meter | EBU Tech 3341 cases 1–2 within 0.1 LU; 14 s stereo in 17 ms (release) | `crates/media` tests |
| Writer | an ffmpeg H.264 (B-frames) + AAC file copied through decodes cleanly, 60/60 frames | `crates/media/tests/export.rs` |
| Smart reframe | a 16:9 recording in a 9:16 export follows the hero left → middle → right | frames at 0.3 / 3 / 5.8 s |
| Shape stills | 8–33 ms each | `ExportPreviewer` |
| Editor playback after the `video.ts` fix | 60 fps, 0 dropped over the whole edit (WebGPU) | engine stats |

Not built in Phase 5: captions, "add to the release's store page", GIF/stills, "Blur sides", ads cut-downs,
"Save as my preset", cover picture, and one decode pass shared by several destinations (each export
decodes on its own). The AAC encoder here gave about 196 kbps when 256 kbps was asked (Apple's figure);
sound runs about 80 ms past the picture (the encoder's last packet). Not measured: 4K30 speed, the M1
MacBook Air floor, a 30 s export.

## Phase 6: pro tools behind More

Each is its own feature, built in this order (from the tool list's "Now" picks first):
1. Keyframes on any property + ease presets + curve editor.
2. Ripple / roll / slip / slide trims and `J K L` shuttle, in/out points.
3. Speed ramps with frame blending; freeze-frame holds.
4. **Effects are plugins** (one WGSL shader + a params schema per file, one line in `all()`): game-feel set
   first (shake, zoom punch, hit flash, color split, freeze, speed lines), then blur/glow/sharpen, retro
   (pixel, VHS, CRT, grain), glitch, vignette, chroma key, masks.
5. Color: wheels, curves, HSL pick, 3D LUT import (`.cube` → 33³ texture), scopes (waveform, vectorscope,
   parade) computed on the GPU with compute shaders at reduced resolution.
6. Audio: mixer with meters, EQ, compressor, reverb, limiter in the worklet; voice clean-up (noise gate +
   spectral denoise in the worklet; heavier models only as an optional plugin).
7. Compound clips, adjustment layers, picture-in-picture presets, device frames.
8. Multi-track voiceover recording straight to the timeline.

**Built** (2026-11-25, items 1–5). **More** in the editor header (kept per machine) shows the pro tools.
- **Effects as plugins** (`apps/web/src/areas/studio/engine/effects/`): one file per effect with its
  settings (up to 12) and WGSL + GLSL stages (`uv`, `sample`, `color`), listed in `all()`. 20 effects:
  shake, zoom punch, hit flash, color split, speed lines, blur, glow, sharpen, pixelate, VHS, CRT, film
  grain, glitch, vignette, color wheels, curves, change one color (HSL pick), color table (`.cube` LUT,
  up to 65³, a 3D texture), chroma key, mask (box/oval, soft, inverted). `effects/shader.ts` builds one
  shader per mix of effects for both compositors (cached); two or more reading effects run as separate
  passes into textures, so their costs add instead of multiply. Up to 6 effects per clip. A shader that
  fails shows a note and draws without its effects. Shelf lists them by group; the inspector's Look
  facet has the stack (add, on/off, order, remove, settings). `.cube` files import into Studio (not
  listed as media); `ClipEffect.file` names it. Vignette and pixelate keep their old ids.
- **Keyframes**: ◆ next to every setting (frame, look, volume, effect settings `effects.<id>.<setting>`)
  adds or removes a key at the playhead; once a setting has keys, its slider sets the key at the
  playhead (`editor/keyframes.ts`, `keyAware`). Curve editor (`editor/Keys.tsx`): drag keys in time and
  value, ease per key (even, smooth, speed up, slow down, jump), double-click to add, delete; key
  diamonds on the picked clip in the timeline.
- **Trims** (`engine/trims.ts`, tested): ripple (R), roll (N), slip (Y), slide (U) tools, previewed live
  while dragging. `J K L` shuttle (1×, 2×, 4×, 8× each way; K stops), `I`/`O` in and out points
  (⌥X clears), shown on the ruler; playback loops between them.
- **Speed ramps**: `speed` keys shape the pace inside a clip while it keeps its length and in/out points
  (`time.ts` `rampShare`, a speed of 0 holds the picture); presets (slow in the middle, slow at the end,
  speed up, hit pause) in the Speed facet. **Smooth slow-mo** (`EditClip.blend`): the next frame is drawn
  over at the fraction between them, in preview and export. Golden fixtures `speed-ramp*.json`.
- **Scopes** (`engine/scopes.ts`): waveform, RGB parade and vectorscope (with the skin line), counted by
  a compute shader on a 384×216 grid of the drawn frame and painted on the GPU into their own canvas,
  ten times a second. WebGPU only.

Measured (this Mac, headless Chrome for Testing 1243, WebGPU, sound muted):

| Measure | Result | Source |
|---|---|---|
| Every effect compiles and changes the picture | 20/20 (the LUT needs a file) | stills (WebGL2) + no shader notes (WebGPU) |
| 6 effects on one 1080p clip (blur, glow, color split, VHS, CRT, curves), playing | 14 fps fused → 60 fps, 0 dropped with passes | engine stats |
| Same stack, WebGPU vs WebGL2 picture | match by eye | screenshots |
| Speed ramp + smooth slow-mo, playing | 60 fps, 0 dropped | engine stats |

Not built in items 1–5: the "freeze" game-feel effect (Freeze in the clip bar does it), custom bezier
handles in the curve editor (ease presets only), speed-ramped clips' sound (they're silent, like
reversed ones), keyframes on crop and text settings, scopes on WebGL2.

**Built** (2026-11-25, items 6–8).
- **Audio** (item 6): `engine/dsp.ts` holds the sound processing and `engine/mix.ts` the `Mixer`
  both the live mixer (`mixer.worklet.ts`) and exports (`offline.ts`) run, block by block. Each
  clip's sound (cleaned up when asked) goes into its track's channel: 3-band EQ (RBJ low shelf
  120 Hz, peak 1 kHz, high shelf 8 kHz), a one-knob compressor (threshold, ratio and make-up move
  together), volume, balance-style pan (the centre stays as it was) and a reverb send; the
  channels and a Freeverb room sum into the master, which a limiter keeps under −0.2 dB. Voice
  clean-up per clip (`EditClip.clean`): STFT noise removal (512-point frames at 75% overlap, a
  minimum-statistics noise floor over about a second, Wiener-style gain with a floor) then a noise
  gate; it delays the sound by 384 samples, so the mixer reads that far ahead and the cleaned sound
  lines up with the picture. The worklet reports peak levels about 20 times a second
  (`Engine.onMeters`). Editor: **Mixer** (pro, `editor/Mixer.tsx`) over the stage, a strip per
  track that makes sound with its meter, mute, volume, left · right, lows, middle, highs, squeeze,
  room and reset, and the whole mix's meter; **Clean up voice** (less noise, quiet gaps) in the
  Sound facet and for sound clips. Golden fixtures `track-mix*.json`, `clean*.json`.
- **Compound clips, adjustment layers, picture in picture, device frames** (item 7):
  `ClipSource` gained `adjust` and `compound` (`tracks`, `duration`), in Rust and the TS mirror,
  with golden fixtures `adjust*.json`, `compound*.json`. A compound holds the grouped clips on
  their own tracks and times; it plays at speed 1 and doesn't nest. `time.ts` expands it into
  `open`, the clips inside at the compound's time, `close`; both compositors draw a group into its
  own see-through frame and draw that frame with the compound's frame, look and effects. An
  adjustment layer draws what's under it again through its look and effects (masks work, so it
  can change part of the frame). Both compositors take this slower path only when a frame has a
  group or an adjustment layer. A compound's sound is the clips inside, moved to the outer
  timeline and heard only while it plays, through its track's channel. Editor: **Group into one
  clip** (⌘G, several clips picked), **Ungroup** (⇧⌘G, clip bar, the clip's menu; the clips come
  back cut to the part it showed), **Adjustment layer** at the top of the Effects shelf (pro),
  **Picture in picture** presets in the Frame facet (pro: four corners at a third, the middle at
  half, full), and the **Device frame** effect (phone or tablet bezel, round corners, a phone's
  camera dot, see-through outside) as one more effect plugin.
- **Voiceover** (item 8, `editor/Voice.tsx`): **Record voice** in the timeline bar (pro) plays
  the edit from the playhead while the microphone records (echo cancellation on, the rest left to
  the clip's clean-up), with a timer and level; Stop saves the take into Studio as an MP4 sound
  (AAC, Opus where AAC is missing; the editor's file reader is MP4 only) and puts it where it was
  spoken on a sound track with room, else a new one, so takes stack up and nothing moves
  (`voiceOps`).

Measured (this Mac, headless Chrome for Testing 1243 over CDP, sound muted):

| Measure | Result | Source |
|---|---|---|
| Group (half size), group at half opacity, adjustment layer (grey, and masked to half), device frame | the same pixels on WebGPU and WebGL2; no shader notes | pixels read back |
| Mixer in the `AudioWorklet`: plain, panned, EQ, compressor, reverb, gate | runs; plain and gate-only give the sound back unchanged (RMS 0.3536 of a 0.5 sine) | `OfflineAudioContext` render |
| Mixer cost: 4 channels with EQ, compressor and reverb, 2 clips cleaned, 1 ducked | 0.066 ms per 128-frame block (2.5% of real time) | `performance.now()` |
| Noise removal on steady hiss | −9 dB or more once the floor is learned (about a second); words on and off kept within −2 dB | `mix.test.ts` |
| A recorded take (fake microphone) | MP4, AAC 48 kHz mono, read by Mosim's sample index (93 samples, 1.98 s) | `mosim_media::index` |
| Mixer and voice panels | render, meters follow the reports, Reset sends one `setTrack` | rendered in the page |

Not built in items 6–8: solo buttons, meters while paused, per-clip effects on sound beyond
clean-up, cross-fading sound under transitions; opening a compound to edit inside it (ungroup to
edit), a compound's own fades and clean-up on its sound (only its volume), compounds inside
compounds; adjustment layers on text tracks; device frames as real device art (the bezel is
drawn); a count-in, punch-in and the take drawn growing on the timeline while recording, and
output-latency compensation for takes. The reverb is a plain Freeverb: on a steady tone its
answer can partly cancel the dry sound. Not measured: the sound by ear (test sound is muted),
voice clean-up on real speech, the M1 MacBook Air floor.

## Phase 7: agent help

Not started (2026-11-25).

- The edit document and ops are the agent's tools (CLI `mosim studio edit …` + skill). The agent reads
  `marks.json`, beat grids and loudness from the cache, so **Make a cut** is cheap: pick marked moments, cut on
  beats, add titles from the game's text, captions, end card. The user tweaks the result like any edit.
- Captions: speech-to-text is a **paid provider plugin** (never a real paid CLI in tests; use a fake via
  `settings.harnessPaths`).
- Match colors across clips: compare per-clip color stats (computed on the GPU, stored in the cache) and set
  each clip's Look.

## Benchmarks and how we measure

`npm run bench:studio` runs headless Electron on fixture media in `apps/web/src/areas/studio/engine/fixtures`
(generated by a script, not committed binaries) and prints a table into the PR.

| Measure | Budget |
|---|---|
| Stop → clip ready in Studio | < 300 ms |
| Recording cost on the game thread (1080p60) | < 1 ms / frame |
| Index + peaks, 5-min 1080p clip | < 1 s |
| Studio list with 500 items, first paint | < 150 ms |
| Editor open (chunk load + first frame) | < 300 ms |
| Playback 1080p60, 3 layers + 2 effects | steady 60 fps, 0 dropped in 60 s |
| Scrub to frame (proxy / original) | < 50 ms / < 120 ms |
| Export 30 s 1080p / 4K30 | ≥ 5× / ≥ 1.5× real time |
| GPU frame cache | ≤ 512 MB (configurable) |
| Added Rust binary size | < 3 MB |
| Editor JS chunk | < 300 KB gzip |
| Mosim idle memory with Studio unused | unchanged |

A dev-only perf HUD in the editor shows fps, dropped frames, decode queue, cache use and GPU time per frame.

## Risks and checks

- **WebCodecs support**: Electron 45 (Chromium) has full WebCodecs; AAC encode depends on the platform (macOS
  and Windows yes). Opus-in-MP4 is the fallback. The browser build (`npm run dev:web`) gets the same features
  where the browser supports them.
- **HEVC/AV1 imports** depend on the machine's hardware; we show "can't play here" instead of shipping codecs.
- **TS/Rust op drift**: guarded by shared golden fixtures run in both test suites.
- **WebGPU gaps** on older GPUs: WebGL2 compositor fallback with the same shader set (GLSL generated from a
  shared source per effect).
- **Game recording slows the game**: measured per frame in Phase 1; "never drop a frame" mode removes the
  problem for trailers at the cost of real-time play.

## Not doing

- No ffmpeg or other bundled codecs, no native FFI, no `unsafe`.
- No cloud rendering; everything runs on the user's machine.
- No Unity, Godot or Cocos anything; Studio records the web games Mosim builds.
