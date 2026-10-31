# Explainer videos (3D fact story -> real game): a short story spec becomes a normal plan, timed from the voice.
#   python3 <scripts>/edit/explainer.py build <$G/plans/<job>.story.json>   plan + caption PNGs, prints the timeline
#   python3 <scripts>/edit/explainer.py check <story.json> <video.mp4>        is the voice clear over the game part?
# Spec fields: reference/explainer.md. Voice comes from narrate.py (<library>/sfx/vo/<job>-<id>.wav + .words.json).
import json, os, subprocess, sys
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(HERE, d) for d in ('core', 'edit')]
import lib
from game import DIR, WORK
from edit import starts

FPS = 60
PLAN = {'grade': 'none', 'openSfx': False, 'musicLevel': 0.75, 'voLevel': 1.9, 'voDuck': 0.12, 'endSfx': 'impact'}
GAME_CUT = {'at': 'start', 'push': 0.03, 'sfxLevel': 0.25}
AI_CUT = {'at': 'start', 'push': 0.02, 'sfxLevel': 0.6}


def words(job, line):
    return json.load(open(f'{lib.LIB}/sfx/vo/{job}-{line}.words.json'))


def clean_start(shot, start, frames):
    """The nearest start (within -40..+60 frames) whose cut has no recorder skip inside."""
    marks = [h for h, _ in lib.hitches(shot)]
    for d in sorted(range(-40, 61), key=abs):
        s = start + d
        if s >= 0 and not any(s < h < s + frames for h in marks):
            return s
    return start


def ai_cut(job, c, lead, gap, top=1.5):
    lines = c.get('lines', [])
    durs = [words(job, l)['duration'] for l in lines]
    out = c.get('out') or lead + sum(durs) + gap * len(durs)
    shot = c.get('shot') or f"ai-{job}-{c['ai']}"
    offset = c.get('offset', 0)
    avail = lib.duration(lib.clip(shot)) * FPS - offset - 1
    speed = c.get('speed') or min(c.get('maxSpeed', top), max(1.0, avail / (out * FPS)))
    if out * FPS * speed > avail:
        speed = avail / (out * FPS)
        print(f'warning: {shot} is too short for {out:.2f} s; plays at {speed:.2f}x (make a longer take)')
    vo, t = [], lead
    for l, d in zip(lines, durs):
        vo.append([f'vo/{job}-{l}', round(t, 3)])
        t += d + gap
    extra = {k: v for k, v in c.items() if k not in ('ai', 'lines', 'out', 'speed', 'maxSpeed', 'offset', 'shot')}
    frames = round(out * speed * FPS)
    cut = {**AI_CUT, 'shot': shot, 'offset': offset, 'frames': frames, 'speed': round(speed, 3),
           'sfx': cut_sound(shot, offset, frames, speed), **extra}
    if vo:
        cut['vo'] = vo
    return cut


def cut_sound(shot, offset, frames, speed):
    """The take's own sound, cut to the part on screen and sped up with it: the full take would play on under the next cuts."""
    src, name = f'{lib.LIB}/sfx/ai/{shot}.wav', f'ai/{shot}-cut'
    length = frames / speed / FPS
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{offset / FPS:.3f}', '-t', f'{frames / FPS:.3f}', '-i', src,
                    '-af', f'atempo={speed:.4f},afade=out:st={max(0, length - 0.2):.3f}:d=0.2', f'{lib.LIB}/sfx/{name}.wav'],
                   check=True)
    return name


def game_cut(c):
    shot, frames = c['shot'], round(c['s'] * FPS)
    start = clean_start(shot, c['frame'], frames) if c.get('fixJumps', True) else c['frame']
    if start != c['frame']:
        print(f"  {shot} {c['frame']} -> {start} (recorder skip)")
    extra = {k: v for k, v in c.items() if k not in ('shot', 'frame', 's', 'fixJumps')}
    return {**GAME_CUT, 'shot': shot, 'offset': start - lib.frame_at(shot, 'start'), 'frames': frames, **extra}


def build(spec_path):
    spec = json.load(open(spec_path))
    job, lead, gap = spec['job'], spec.get('lead', 0.1), spec.get('gap', 0.1)
    cuts, first_game = [], None
    for c in spec['story']:
        cuts.append(ai_cut(job, c, lead, gap, spec.get('maxSpeed', 1.5)))
    for g in spec['game']:
        group = [game_cut(c) for c in g['cuts']]
        if g.get('line'):
            group[0]['vo'] = [[f"vo/{job}-{g['line']}", lead]]
        first_game = len(cuts) if first_game is None else first_game
        cuts += group

    begin, end = starts(cuts)
    cap_dir = f'{lib.LIB}/titles/{job}/captions'
    chunks_out, chunks = [], spec.get('chunks', {})
    spans = []
    for i, cut in enumerate(cuts):
        for name, delay in cut.get('vo', []):
            line = name.split('-')[-1]
            if line in chunks:
                spans.append((line, begin[i] + delay))
    spans.sort(key=lambda s: s[1])
    for k, (line, at) in enumerate(spans):
        w = words(job, line)
        stop = at + w['duration'] + 0.25
        if k + 1 < len(spans):
            stop = min(stop, spans[k + 1][1] - 0.05)
        ch = chunks[line]
        for j, (wi, html) in enumerate(ch):
            a = at + w['words'][wi]['start']
            b = at + w['words'][ch[j + 1][0]]['start'] if j + 1 < len(ch) else stop
            cid = f'{line}{chr(97 + j)}'
            chunks_out.append({'id': cid, 'text': html})
            for i, s in enumerate(begin):
                if first_game is not None and i >= first_game:
                    break  # captions stay off gameplay
                e = begin[i + 1] if i + 1 < len(begin) else end
                lo, hi = max(a, s), min(b, e)
                if hi - lo > 1 / FPS:
                    cuts[i].setdefault('overlay', []).append(
                        {'file': f'{cap_dir}/{cid}.png', 'at': round((lo - s) * FPS), 'frames': max(6, round((hi - lo) * FPS))})

    game_at = begin[first_game] if first_game is not None else end
    plan = {'name': job, **PLAN, **spec.get('plan', {}), 'cuts': cuts,
            'explainer': {'gameAt': round(game_at, 2), 'endAt': round(end, 2)}}
    out = f"{DIR}/plans/{job}.json"
    json.dump(plan, open(out, 'w'), indent=1)
    os.makedirs(f'{WORK}/{job}', exist_ok=True)
    cj = f'{WORK}/{job}/captions.json'
    json.dump(chunks_out, open(cj, 'w'), indent=1)
    if chunks_out:
        subprocess.run(['node', os.path.join(HERE, 'edit', 'captions.mjs'), cj, cap_dir], check=True, capture_output=True)

    print(f'{out}: {len(cuts)} cuts, {len(chunks_out)} captions')
    for i, cut in enumerate(cuts):
        vo = ' '.join(f"{n.split('-')[-1]}@{begin[i] + d:.2f}" for n, d in cut.get('vo', []))
        print(f"  {begin[i]:6.2f}  {cut['shot']:<24} {cut['frames'] / cut.get('speed', 1) / FPS:4.2f}s"
              f"{' x%.2f' % cut['speed'] if cut.get('speed', 1) != 1 else '':7} {vo}")
    print(f'story {game_at:.2f} s, game {end - game_at:.2f} s, end card at {end:.2f} s')
    print(f'music: story bed {game_at:.2f} s, hit on {game_at:.2f}, final hit on {end:.2f} (audio/music_fit.py --plan {out})')


def loudness(video, a, b):
    out = subprocess.run(['ffmpeg', '-nostats', '-ss', f'{a:.2f}', '-to', f'{b:.2f}', '-i', video, '-af', 'ebur128',
                          '-f', 'null', '-'], capture_output=True, text=True).stderr
    return float([l for l in out.splitlines() if ' I:' in l][-1].split()[1])


def check(spec_path, video):
    job = json.load(open(spec_path))['job']
    plan = json.load(open(f'{DIR}/plans/{job}.json'))
    begin, end = starts(plan['cuts'])
    game_at = plan['explainer']['gameAt']
    voiced = sorted((begin[i] + d, begin[i] + d + words(job, n.split('-')[-1])['duration'])
                    for i, c in enumerate(plan['cuts']) for n, d in c.get('vo', []))
    lines = [(a, b) for a, b in voiced if a >= game_at - 0.01]
    gaps = [(b1 + 0.2, a2 - 0.2) for (_, b1), (a2, _) in zip(lines, lines[1:] + [(end, end)]) if a2 - b1 > 1.0]
    story = [(a, b) for a, b in voiced if b <= game_at]
    v = [loudness(video, a, b) for a, b in lines]
    q = [loudness(video, a, b) for a, b in gaps]
    s = [loudness(video, a, b) for a, b in story]
    avg = lambda xs: sum(xs) / len(xs) if xs else float('nan')
    print(f'story with voice {avg(s):.1f} LUFS, game with voice {avg(v):.1f}, game without voice {avg(q):.1f}')
    # Approved mix: game without voice ~1 dB under game with voice; the one the user found too loud was 0.4 dB over.
    if q and avg(q) > avg(v) - 0.5:
        print('LOUD BED between lines: fine if it is only music (the user wants to hear it); if it is hits and booms, '
              'lower game sfxLevel. Under the voice, voDuck sets the music.')
    else:
        print('ok: voice sits on top of the game part')


if __name__ == '__main__':
    cmd, *args = sys.argv[1:]
    {'build': build, 'check': check}[cmd](*args)
