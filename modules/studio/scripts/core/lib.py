# The promo library: every filmed shot kept once as a 60 fps clip + its game-event timeline, plus base saves,
# music takes and renders, so nothing is filmed or generated twice.
#   python3 <scripts>/core/lib.py list                         what is filmed, its events, music takes
#   python3 <scripts>/core/lib.py ingest <frames-dir> <shot>   frames + timeline.json -> library clip
#   python3 <scripts>/core/lib.py frame <shot> <anchor> <offset> <out.png>
# One library per game (game.json `library`); CS_LIB moves it.
import bisect, json, os, shutil, subprocess, sys
from game import LIB

FPS = 60
SHOTS = f'{LIB}/shots'


def shot_dir(shot):
    return f'{SHOTS}/{shot}'


def clip(shot):
    return f'{shot_dir(shot)}/clip.mp4'


def has(shot):
    return os.path.exists(clip(shot))


def timeline(shot):
    return json.load(open(f'{shot_dir(shot)}/timeline.json'))


def frame_at(shot, anchor):
    """Frame index of `anchor`: 'start' (the action), an event name ('died') or name:detail ('ability:<id>'); '#2' picks the 2nd."""
    t = timeline(shot)
    stamps = [f[1] for f in t['frames']]
    if anchor == 'start':
        return bisect.bisect_left(stamps, t['startedAt'])
    anchor, _, nth = anchor.partition('#')
    kind, _, detail = anchor.partition(':')
    hits = [e for e in t['events'] if e['e'] == kind and (not detail or e.get('detail') == detail)]
    if len(hits) < int(nth or 1):
        raise SystemExit(f'{shot}: no {anchor}{"#" + nth if nth else ""}')
    return bisect.bisect_left(stamps, hits[int(nth or 1) - 1]['t'])


def cut_start(cut):
    return frame_at(cut['shot'], cut['at']) + cut['offset']


PRESETS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'edit', 'presets.json')


def presets(plan):
    """Cut presets: presets.json, then the plan's own `presets` on top."""
    return {**json.load(open(PRESETS))['cuts'], **plan.get('presets', {})}


def resolve(plan, cut):
    """A cut with its `preset` (a name or a list, applied in order) filled in; the cut's own fields win."""
    names = cut.get('preset') or []
    out = {}
    for name in [names] if isinstance(names, str) else names:
        if name not in presets(plan):
            raise SystemExit(f'no preset "{name}" (presets.json or plan.presets)')
        out.update({k: v for k, v in presets(plan)[name].items() if not k.startswith('_')})
    out.update(cut)
    return out


def cuts(plan):
    return [resolve(plan, c) for c in plan['cuts']]


def hitches(shot, ms=50):
    """Frames where the recorder skipped more than `ms`: the picture jumps there."""
    stamps = [f[1] for f in timeline(shot)['frames']]
    return [(i + 1, round((b - a) * 1000)) for i, (a, b) in enumerate(zip(stamps, stamps[1:])) if b - a > ms / 1000]


def cut_hitches(cut):
    start = cut_start(cut)
    return [h for h in hitches(cut['shot']) if start < h[0] < start + cut['frames']]


def seek(index):
    """ffmpeg input args that start `clip` exactly at frame `index` (the clip is constant 60 fps)."""
    return ['-ss', f'{index / FPS:.4f}']


def duration(path):
    return float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                                capture_output=True, check=True, text=True).stdout)


def export_frames(shot, indices, out_dir):
    """Writes frame i as <out_dir>/<i>.png for each index, in one decode."""
    os.makedirs(out_dir, exist_ok=True)
    for i in sorted(set(indices)):
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *seek(i), '-i', clip(shot), '-frames:v', '1',
                        f'{out_dir}/{i}.png'], check=True)
    return {i: f'{out_dir}/{i}.png' for i in indices}


def ingest(frames, shot):
    os.makedirs(shot_dir(shot), exist_ok=True)
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', str(FPS), '-i', f'{frames}/frames/%05d.jpg',
                    '-c:v', 'libx264', '-crf', '14', '-preset', 'medium', '-g', '30', '-pix_fmt', 'yuv420p',
                    clip(shot)], check=True)
    for f in ('timeline.json', 'save.json'):
        if os.path.exists(f'{frames}/{f}'):
            shutil.copy(f'{frames}/{f}', shot_dir(shot))
    shutil.rmtree(f'{frames}/frames')
    print(f'{shot}: in the library ({os.path.getsize(clip(shot)) // 1_000_000} MB)')


def list_all():
    print(f'library: {LIB}')
    for shot in sorted(os.listdir(SHOTS)) if os.path.isdir(SHOTS) else []:
        if not has(shot):
            continue
        t = timeline(shot)
        s = t['shot']
        stamps = [f[1] for f in t['frames']]
        at = lambda x: bisect.bisect_left(stamps, x)
        evs = ' '.join(f"{at(e['t'])}:{e['e']}{('/' + e['detail']) if e.get('detail') else ''}" for e in t['events'][:10])
        jumps = ' '.join(str(h[0]) for h in hitches(shot, 100))
        print(f"- {shot}: {s.get('label', '')} {len(stamps) / FPS:.0f}s, start {at(t['startedAt'])} | {evs}"
              + (f' | jumps at {jumps}' if jumps else ''))
    music = f'{LIB}/music'
    if os.path.isdir(music):
        print('music:', ' '.join(sorted(f for f in os.listdir(music) if f.endswith('.wav'))))


if __name__ == '__main__':
    cmd, *args = sys.argv[1:]
    if cmd == 'list':
        list_all()
    elif cmd == 'ingest':
        ingest(*args)
    elif cmd == 'frame':
        shot, anchor, offset, out = args
        i = frame_at(shot, anchor) + int(offset)
        shutil.move(export_frames(shot, [i], os.path.dirname(os.path.abspath(out)) + '/.f')[i], out)
        print(out)
