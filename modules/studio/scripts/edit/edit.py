# Cuts filmed shots into a video from a plan: every cut, the transitions between them, the end card, music and sound.
#   python3 <scripts>/edit/edit.py <plan.json> <out.mp4> [music.wav] [--version 15s]
# Footage comes from the library (`lib.py`); titles from `titles.mjs` (run it first). Presets: `presets.json`.
# Plan fields: reference/plan-format.md.
import json, os, sys
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
import lib
from game import GAME
from beats import grid, snap
from fx import FPS, out_frames, render_cut, render_end, run
from mix import mix, music_shift, sfx_path

TRANSITIONS = {'whip': 'smoothleft', 'zoom': 'zoomin', 'blur': 'hblur', 'white': 'fadewhite', 'black': 'fadeblack',
               'pixel': 'pixelize', 'slide': 'slideleft', 'circle': 'circleopen'}


def titles_dir(plan):
    return f"{lib.LIB}/titles/{plan['name']}"


def overlap(cut):
    return cut.get('inFrames', 8) / FPS if cut.get('in') else 0


def starts(cuts):
    """Start second of each cut in the video, and where the last one ends."""
    at, out = 0.0, []
    for cut in cuts:
        at -= overlap(cut)
        out.append(at)
        at += out_frames(cut) / FPS
    return out, at


def vo_lines(cut):
    """A cut's voice lines as (sound, seconds after the cut starts): "vo": "name" or [["name", 1.2], ...]."""
    vo = cut.get('vo', [])
    return [(vo, 0)] if isinstance(vo, str) else [(v, 0) if isinstance(v, str) else tuple(v) for v in vo]


def snap_to_beats(cuts, beats, first=0):
    """Stretches or trims each cut (at most a quarter) so the next cut starts on a beat."""
    for i, cut in enumerate(cuts):
        if i < first:
            continue
        begin, end = starts(cuts)
        cut_end = begin[i + 1] if i + 1 < len(cuts) else end
        length = out_frames(cut) / FPS
        delta = snap(cut_end, beats, length / 4) - cut_end
        cut['frames'] = max(6, round(cut['frames'] + delta * FPS * cut.get('speed', 1)))


def assemble(clips, cuts, out):
    inputs, graph = [], []
    for k, clip in enumerate(clips):
        inputs += ['-i', clip]
        graph.append(f'[{k}:v]fps={FPS},settb=1/{FPS},format=yuv420p[c{k}]')
    cur = '[c0]'
    length = lib.duration(clips[0])
    for k in range(1, len(clips)):
        cut = cuts[k] if k < len(cuts) else {}
        if cut.get('in'):
            d = overlap(cut)
            kind = TRANSITIONS.get(cut['in'], cut['in'])
            graph.append(f'{cur}[c{k}]xfade=transition={kind}:duration={d:.3f}:offset={length - d:.3f}[x{k}]')
            length -= d
        else:
            graph.append(f'{cur}[c{k}]concat=n=2:v=1:a=0,settb=1/{FPS}[x{k}]')
        cur = f'[x{k}]'
        length += lib.duration(clips[k])
    run([*inputs, '-filter_complex', ';'.join(graph), '-map', cur, '-c:v', 'libx264', '-preset', 'medium', '-crf', '16',
         '-pix_fmt', 'yuv420p', out])
    return length


def main():
    args = sys.argv[1:]
    version = args.pop(args.index('--version') + 1) if '--version' in args else None
    args = [a for a in args if a != '--version']
    plan_path, out = args[:2]
    music = args[2] if len(args) > 2 else None
    plan = json.load(open(plan_path))
    cuts = lib.cuts(plan)
    if version:
        cuts = [cuts[i] for i in plan['versions'][version]]
    for i, cut in enumerate(cuts):
        jumps = lib.cut_hitches(cut)
        if jumps:
            print(f"warning: cut {i} ({cut['shot']}) jumps {max(g for _, g in jumps)} ms near source frame {jumps[0][0]}: move it or re-film")
    titles = titles_dir(plan)

    shift = 0.0
    # A cut with "music": true starts the track; the cuts before it play on their own sound.
    first = next((i for i, c in enumerate(cuts) if c.get('music')), None)
    if music:
        if 'musicShift' in plan:
            shift = plan['musicShift']
        else:
            shift = -starts(cuts)[0][first] if first is not None else music_shift(music, starts(cuts)[1])
        if plan.get('beats'):
            snap_to_beats(cuts, [b - shift for b in grid(music)[1]], first or 0)

    work = os.path.splitext(out)[0] + '-parts'
    os.makedirs(work, exist_ok=True)
    clips = []
    for i, cut in enumerate(cuts):
        clips.append(f'{work}/{i:02d}.mp4')
        render_cut(cut, titles, plan.get('grade', 'none'), clips[-1])
    begin, end_at = starts(cuts)
    cues = [(t, c['sfx'], c.get('sfxLevel', 1)) for t, c in zip(begin, cuts) if c.get('sfx')]
    voice = [(t + delay, name) for t, c in zip(begin, cuts) for name, delay in vo_lines(c)]
    # Feeds judge the first second; a silent open loses it.
    if not cuts[0].get('sfx') and plan.get('openSfx', 'impact'):
        cues.insert(0, (0.0, plan.get('openSfx', 'impact')))
    if plan.get('endCard', True):
        clips.append(f'{work}/end.mp4')
        render_end(plan, titles, clips[-1])
        cues.append((end_at, plan.get('endSfx', GAME['endSfx'])))
    total = assemble(clips, cuts, f'{work}/video.mp4')
    ends = begin[1:] + [end_at]
    ducks = [(b, e, c['duck']) for b, e, c in zip(begin, ends, cuts) if 'duck' in c]
    ducks += [(t, t + lib.duration(sfx_path(name)), plan.get('voDuck', 0.4)) for t, name in voice]
    cues += [(t, name, plan.get('voLevel', 1.6)) for t, name in voice]
    mix(f'{work}/video.mp4', out, total, cues, music, shift, ducks, plan.get('musicLevel', 1.0))
    print(f"{out}: {total:.1f} s, {len(cuts)} cuts{f' ({version})' if version else ''}")


if __name__ == '__main__':
    main()
