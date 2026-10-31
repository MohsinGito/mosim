# Finds the best moments in filmed shots: hook openers, big beats for a cut, frames for screenshots.
# Scores every 1 s window on game events (weights: game.json `events`) plus picture energy (motion, flashes).
#   python3 <scripts>/film/hooks.py [shot ...] [--top 16] [--sheet out.jpg]     no shots = the whole library
import bisect, os, subprocess, sys, tempfile
import numpy as np
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
import lib
from game import GAME
from review import sheet, shot_tiles

FPS, WIN = 60, 60
EVENT_SCORE = GAME['events']


def energy(shot):
    """Per frame: (motion, brightness jump), each scaled 0-1 within the shot. Cached next to the clip."""
    cache = f'{lib.shot_dir(shot)}/energy.npy'
    if os.path.exists(cache) and os.path.getmtime(cache) > os.path.getmtime(lib.clip(shot)):
        return tuple(np.load(cache))
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', lib.clip(shot), '-vf', 'scale=54:96', '-pix_fmt', 'gray',
                          '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
    f = np.frombuffer(raw, np.uint8).reshape(-1, 96 * 54).astype(np.float32)
    motion = np.r_[0, np.abs(np.diff(f, axis=0)).mean(axis=1)]
    light = f.mean(axis=1)
    flash = np.r_[0, np.maximum(0, np.diff(light))]
    norm = lambda a: a / (np.percentile(a, 99) or 1)
    out = np.clip(norm(motion), 0, 1), np.clip(norm(flash), 0, 1)
    np.save(cache, np.stack(out))
    return out


def events(shot):
    t = lib.timeline(shot)
    stamps = [f[1] for f in t['frames']]
    out, seen = [], {}
    for e in t['events']:
        if e['e'] not in EVENT_SCORE:
            continue
        name = f"{e['e']}:{e['detail']}" if e.get('detail') else e['e']
        seen[name] = seen.get(name, 0) + 1
        out.append((bisect.bisect_left(stamps, e['t']), e['e'], name + (f'#{seen[name]}' if seen[name] > 1 else '')))
    return out


def moments(shot):
    motion, flash = energy(shot)
    evs = events(shot)
    found = []
    for start in range(0, len(motion) - WIN, WIN // 4):
        inside = [e for e in evs if start <= e[0] < start + WIN]
        score = motion[start:start + WIN].mean() * 2 + flash[start:start + WIN].max() + sum(EVENT_SCORE[e[1]] for e in inside)
        peak = start + int(np.argmax(motion[start:start + WIN] + flash[start:start + WIN]))
        anchor = inside[0] if inside else None
        found.append({'shot': shot, 'frame': peak, 'score': round(float(score), 2),
                      'at': anchor[2] if anchor else 'start',
                      'offset': peak - anchor[0] if anchor else peak - lib.frame_at(shot, 'start'),
                      'why': ' '.join(e[2] for e in inside) or ('flash' if flash[start:start + WIN].max() > 0.6 else 'motion')})
    keep = []
    for m in sorted(found, key=lambda m: -m['score']):
        if all(abs(m['frame'] - k['frame']) > WIN for k in keep):
            keep.append(m)
    return keep


def main():
    args = sys.argv[1:]
    top = int(args[args.index('--top') + 1]) if '--top' in args else 16
    out = args[args.index('--sheet') + 1] if '--sheet' in args else None
    shots = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] not in ('--top', '--sheet'))]
    shots = shots or sorted(s for s in os.listdir(lib.SHOTS) if lib.has(s))
    best = sorted((m for s in shots for m in moments(s)[:4]), key=lambda m: -m['score'])[:top]
    for n, m in enumerate(best):
        print(f"{n:2d} {m['score']:5.2f}  {m['shot']:24s} frame {m['frame']:5d}  at {m['at']} offset {m['offset']:+d}  ({m['why']})")
    if out:
        tiles = []
        for n, m in enumerate(best):
            tiles += shot_tiles(m['shot'], [m['frame']], lambda f, n=n, m=m: f"{n} {m['shot'][:16]} {f}")
        sheet(tiles, out)


if __name__ == '__main__':
    main()
