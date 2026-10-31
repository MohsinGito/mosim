# Ambience and loops

Ambience is the bed under play: sea, wind, forest, cave, tavern crowd, rain, engine hum. It must
loop invisibly and stay quiet.

## Generate

- Use `sfx --loop --seconds 6–15` with `--influence 0.3–0.4`. Longer loops repeat less obviously;
  for a bed heard for minutes, use 10–15 s.
- Prompt recipe: `<place>, <2–3 continuous layers>, <mood>, ambience, steady, no music, no voices`.
  - Good: "calm open sea, gentle waves on a wooden hull, light wind, distant gulls, steady ambience,
    no music".
  - Avoid one-off events in a loop prompt, such as "a door slams" or "thunder crack". They become an
    obvious repeat every cycle. Play those as separate random one-shots over the bed.
- Make 2–3 takes and pick the most even one.

## Finish

- API `--loop` output is already seamless (seen seam 0.9x). Level it only:
  `process.py loop in.wav out.wav --xfade 0 --mono --rms -24`.
  A crossfade on API loop output made it worse.
- A non-loop source (a long render, an outside recording): `--xfade 0.3–1.0`.
- Check `info`: loop-seam at or below about 1x is seamless; well above 1x will click.
- Encode mono at 40 kbps.

## In the game

- Loop gaplessly: WebAudio `loopStart`/`loopEnd`, or a circular-pad bake (see
  game-integration.md).
- Crossfade between beds over 1–2 s on area change.
- Add life with sparse random one-shots on top (a gull, a creak) at random intervals and pans.
