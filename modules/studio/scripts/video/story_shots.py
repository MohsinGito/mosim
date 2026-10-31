# The AI half of an explainer: key frames (GPT Image) and Seedance shots for every story cut in a story spec.
#   python3 <scripts>/video/story_shots.py keys <story.json> [name ...] [--force]   missing (or named) key frames + sheet
#   python3 <scripts>/video/story_shots.py shots <story.json> [name ...] [--force]  missing (or named) shots, into the library
# Story cut fields used here: "key" (first-frame prompt), "keyRef" (another cut whose key keeps the same character),
# "keyFrom" (start from another cut's key), "motion" (Seedance prompt), "seconds" (take length), "last" ("<shot>@<frame>" to end on a game frame).
# Runs from the game folder. Retries Seedance's copyright-audio refusals, and re-styles a key it calls a "real person".
import argparse, json, math, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(HERE, d) for d in ('core', 'edit')]
import lib
from game import ROOT, WORK

STYLE = ("Style: viral 3D animated explainer short (the Zack D. Films look): obviously computer-generated 3D animation, "
         "stylized CGI characters with smooth simplified skin and slightly exaggerated features, clean cinematic lighting, "
         "gentle depth of field, rich colours. NOT a photograph, NOT a real person. Vertical 9:16. No text, no captions, "
         "no logos, no UI.")
CARTOON = (" Make every person a clearly stylized 3D animated cartoon character (Pixar-like proportions, big expressive "
           "eyes, simplified skin), never realistic.")
MOTION = ("Keep the exact 3D animated explainer style of the first frame: clean CGI render, smooth stylized materials, "
          "cinematic light. No text, no captions, no UI. No music. No speech, no voices. ")


def paths(job, name):
    d = f'{WORK}/{job}'
    os.makedirs(f'{d}/key', exist_ok=True)
    os.makedirs(f'{d}/ai', exist_ok=True)
    return f'{d}/key/{name}.png', f'{d}/ai/{name}.mp4'


def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT)
    return p.stdout + p.stderr


def key(spec, c, extra=''):
    png, _ = paths(spec['job'], c['ai'])
    cmd = ['python3', f'{HERE}/images/gpt_image.py', 'gen', '--size', '1024x1824', '--out', png,
           '--prompt', f"{spec.get('style', STYLE)} {c['key']}{extra}"]
    refs = c.get('keyRef') or []
    for r in [refs] if isinstance(refs, str) else refs:
        cmd += ['--ref', os.path.join(ROOT, r) if '/' in r else paths(spec['job'], r)[0]]
    log = run(cmd)
    return f"key {c['ai']}: " + ('ok' if os.path.exists(png) else log.strip().splitlines()[-1])


def seconds(spec, c):
    if c.get('seconds'):
        return c['seconds']
    try:
        talk = sum(json.load(open(f"{lib.LIB}/sfx/vo/{spec['job']}-{l}.words.json"))['duration'] for l in c.get('lines', []))
    except FileNotFoundError:
        talk = 3.5
    return max(4, min(12, math.ceil((talk + 0.2) * 1.3)))


def shot(spec, c):
    job, name = spec['job'], c['ai']
    png, mp4 = paths(job, c.get('keyFrom', name))[0], paths(job, name)[1]
    if not os.path.exists(png):
        return f'shot {name}: no key frame (run keys first)'
    cmd = ['python3', f'{HERE}/video/seedance.py', 'gen', '--first', png, '--seconds', str(seconds(spec, c)),
           '--aspect', '9:16', '--res', '720p', '--prompt', MOTION + c['motion'], '--out', mp4]
    if c.get('last'):
        s, f = c['last'].split('@')
        last = f'{WORK}/{job}/key/{name}-last.png'
        run(['python3', f'{HERE}/core/lib.py', 'frame', s, 'start', str(int(f) - lib.frame_at(s, 'start')), last])
        cmd += ['--last', last]
    log = ''
    for attempt in range(3):
        log = run(cmd)
        if os.path.exists(mp4):
            break
        if 'real person' in log and attempt == 0:
            src = next((x for x in spec['story'] if x['ai'] == c.get('keyFrom', name)), c)
            if src.get('key'):
                key(spec, src, CARTOON)
        elif 'copyright' not in log:
            break
    if not os.path.exists(mp4):
        return f'shot {name}: FAILED ' + log.strip().splitlines()[-1]
    run(['python3', f'{HERE}/video/seedance.py', 'shot', mp4, f'ai-{job}-{name}'])
    cost = [l for l in log.splitlines() if l.startswith('spent')]
    return f"shot {name}: ok, ai-{job}-{name} {cost[-1] if cost else ''}"


def sheet(job, kind, names):
    files = [p for n in names for p in [paths(job, n)[0 if kind == 'keys' else 1]] if os.path.exists(p)]
    if not files:
        return
    out = f'{WORK}/{job}/{kind}.jpg'
    if kind == 'keys':
        ins = [x for f in files for x in ('-i', f)]
        graph = ';'.join(f'[{i}]scale=240:-1[v{i}]' for i in range(len(files))) + ';' + \
            ''.join(f'[v{i}]' for i in range(len(files))) + f'hstack={len(files)}' if len(files) > 1 else 'scale=240:-1'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *ins, '-filter_complex', graph, out], check=True)
    else:
        rows = []
        for i, f in enumerate(files):
            row = f'{WORK}/{job}/ai/.row{i}.jpg'
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f, '-vf', 'fps=1.2,scale=160:-1,tile=8x1', '-frames:v', '1', row],
                           check=True)
            rows.append(row)
        ins = [x for r in rows for x in ('-i', r)]
        graph = ''.join(f'[{i}]' for i in range(len(rows))) + f'vstack={len(rows)}' if len(rows) > 1 else 'null'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *ins, '-filter_complex', graph, out], check=True)
    print(f'sheet: {out}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['keys', 'shots'])
    ap.add_argument('spec')
    ap.add_argument('names', nargs='*')
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    spec = json.load(open(a.spec))
    need = 'key' if a.cmd == 'keys' else 'motion'
    cuts = [c for c in spec['story'] if c.get(need) and (not a.names or c['ai'] in a.names)]
    pick = lambda c: a.force or a.names or not os.path.exists(paths(spec['job'], c['ai'])[0 if a.cmd == 'keys' else 1])
    todo = [c for c in cuts if pick(c)]
    if a.cmd == 'keys':
        names = {x['ai'] for x in spec['story']}
        refs = lambda c: [c['keyRef']] if isinstance(c.get('keyRef'), str) else c.get('keyRef') or []
        first = [c for c in todo if not any(r in names for r in refs(c))]
        then = [c for c in todo if c not in first]
        with ThreadPoolExecutor(4) as ex:
            for wave in (first, then):
                for line in ex.map(lambda c: key(spec, c), wave):
                    print(line)
    else:
        with ThreadPoolExecutor(6) as ex:
            for line in ex.map(lambda c: shot(spec, c), todo):
                print(line)
    sheet(spec['job'], a.cmd, [c['ai'] for c in cuts])


if __name__ == '__main__':
    main()
