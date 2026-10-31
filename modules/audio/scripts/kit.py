# Builds the shared promo SFX kit (game.KIT, every game uses it): takes from sfx-kit.json, finishes the least clipped audible take.
#   python3 <scripts>/audio/kit.py [name ...]        missing sounds only; FORCE=1 remakes them
# Takes stay in <kit>/takes for an audition page: `python3 <scripts>/audio/audition.py <kit>/takes`.
import json, os, re, subprocess, sys
sys.path[:0] = [os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../studio/scripts/core'), os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..')]
from game import KIT

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = KIT
TAKES = f'{OUT}/takes'


def clipped(take):
    """Clipped samples in a take; None when it is near-silent."""
    info = subprocess.run(['python3', f'{HERE}/process.py', 'info', take], capture_output=True, text=True).stdout
    return None if 'near-silent' in info else int(re.search(r'clipped (\d+)', info).group(1))


def main():
    kit = json.load(open(f'{HERE}/sfx-kit.json'))
    want = sys.argv[1:] or [a['name'] for a in kit['assets']]
    todo = [a for a in kit['assets'] if a['name'] in want and (os.environ.get('FORCE') or not os.path.exists(f"{OUT}/{a['name']}.wav"))]
    if not todo:
        return print('kit complete')
    os.makedirs(TAKES, exist_ok=True)
    manifest = f'{TAKES}/manifest.json'
    json.dump({'defaults': kit['defaults'], 'assets': todo}, open(manifest, 'w'))
    force = ['--force'] if os.environ.get('FORCE') else []
    subprocess.run(['python3', f'{HERE}/eleven.py', 'batch', manifest, '--out-dir', TAKES, *force], check=True)
    for a in todo:
        n = a.get('count', kit['defaults'].get('count', 1))
        takes = [f"{TAKES}/{a['name']}-{i}.wav" if n > 1 else f"{TAKES}/{a['name']}.wav" for i in range(1, n + 1)]
        scored = [(clipped(t), t) for t in takes if os.path.exists(t)]
        scored = sorted((c, t) for c, t in scored if c is not None)
        if not scored:
            print(f"{a['name']}: every take near-silent, run again")
            continue
        subprocess.run(['python3', f'{HERE}/process.py', 'oneshot', scored[0][1], f"{OUT}/{a['name']}.wav", '--rms', '-16'], check=True)
        print(f"{a['name']}: {os.path.basename(scored[0][1])} ({scored[0][0]} clipped samples)")


if __name__ == '__main__':
    main()
