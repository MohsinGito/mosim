# Music for explainer videos: a quiet story bed, one big hit on the first game frame, the final hit on the end card.
#   python3 <scripts>/audio/music_fit.py plan --plan <job plan.json> --out m.json [--bed "styles"] [--game-styles "styles"]
#       ElevenLabs composition plan sized to the video (then eleven.py music --plan m.json, 2 takes at once)
#   python3 <scripts>/audio/music_fit.py fit --plan <job plan.json> --story a.wav [--game b.wav] [--onset auto|29.17]
#       [--game-gain 0.55] [--ease 0.8] [--dip 14.2-17] [--out <library>/music/<job>-fit.wav]
#       story bed from a (loud swells dipped, fades out into the game), game part from b's hit easing in once the game is
#       on screen, stretched so its final hit lands on the end card.
import argparse, json, os, subprocess, sys
import numpy as np
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../studio/scripts')
sys.path[:0] = [os.path.join(HERE, d) for d in ('core', 'edit')]
from game import LIB
from mix import final_hit

NO_VOICE = ['vocals', 'singing', 'lyrics', 'speech']
BED = ['dark ambient drone', 'deep slow heartbeat pulse', 'sparse low piano notes', 'quiet, intimate, mysterious']
RISE = ['ominous orchestral swell', 'low taiko drums slowly building', 'growing to a huge peak at the very end']
GAME = ['starts instantly on one massive hit', 'fast sea shanty fiddle riff', 'stomp clap drums', 'heroic brass',
        '135 bpm', 'high energy']
FINALE = ['massive final orchestral impact on the first beat', 'brass and fiddle chord held and ringing out']


def times(plan_path):
    e = json.load(open(plan_path))['explainer']
    return e['gameAt'], e['endAt']


def make_plan(a):
    game_at, end = times(a.plan)
    bed = max(3.0, round(game_at * 0.5, 2))
    styles = lambda s: [x.strip() for x in s.split(',')] if s else None
    chunk = lambda name, sec, pos, extra=(): {'text': f'[{name}]', 'duration_ms': int(round(sec * 1000)),
                                              'positive_styles': pos, 'negative_styles': NO_VOICE + list(extra)}
    plan = {'positive_global_styles': ['cinematic documentary explainer score', 'instrumental', 'tension', 'adventure'],
            'negative_global_styles': NO_VOICE + ['choir words'],
            'chunks': [chunk('Dread', bed, styles(a.bed) or BED, ['drums', 'upbeat']),
                       chunk('Rise', game_at - bed, RISE, ['fade out']),
                       chunk('Adventure', end - game_at, styles(a.game_styles) or GAME, ['slow intro', 'fade in']),
                       chunk('Finale', 3.2, FINALE)]}
    json.dump(plan, open(a.out, 'w'), indent=1)
    print(f'{a.out}: bed {bed:.1f} s, rise {game_at - bed:.1f} s, game {end - game_at:.1f} s, finale 3.2 s')


def pcm(path, rate=8000):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(rate), '-f', 's16le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(float) / 32768


def db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)


def onset(path):
    """The game hit: the biggest step up into the track's loud part (stays loud 6 s; 3 s after vs 3 s before), then its steepest 50 ms jump."""
    a, w = pcm(path), 400
    lv = np.array([db(a[i:i + w]) for i in range(0, len(a) - w, w)])
    ks = range(60, len(lv) - 100)
    after = {k: lv[k:k + 120].mean() for k in ks}
    loud = max(after.values()) - 2
    k = max((k for k in ks if after[k] >= loud), key=lambda k: lv[k:k + 60].mean() - lv[k - 60:k].mean())
    return max(range(k - 10, k + 10), key=lambda j: lv[j] - lv[j - 4:j].min()) / 20


def swells(path, stop):
    """Stretches of the story bed more than 7 dB over its median: loud hits that would fight the voice."""
    a, w = pcm(path), 4000
    lv = [db(a[i:i + w]) for i in range(0, min(len(a), int(stop * 8000)) - w, w)]
    if not lv:
        return []
    loud = [k for k, v in enumerate(lv) if v > np.median(lv) + 7 and k * 0.5 > 1]
    out = []
    for k in loud:
        a0, b0 = k * 0.5 - 0.3, k * 0.5 + 0.8
        if out and a0 <= out[-1][1]:
            out[-1][1] = b0
        else:
            out.append([a0, b0])
    return [(max(0, x), min(stop, y)) for x, y in out]


def fit(a):
    game_at, end = times(a.plan)
    if a.start is not None:
        game_at = a.start
    game = a.game or a.story
    hit = onset(game) if a.onset == 'auto' else float(a.onset)
    if game == a.story and abs(hit - game_at) > 1.5:
        print(f'warning: this take hits at {hit:.2f} s, not near the game start {game_at:.2f} s; the story bed is cut '
              f'there anyway, but its build-up may peak early. Better: --game <a take that hits late> or a new take')
    final = final_hit(game, hit + (end - game_at))
    tempo = (final - hit) / (end - game_at)
    if not 0.85 <= tempo <= 1.15:
        print(f'warning: tempo {tempo:.3f} changes the music a lot; try another take')
    dips = [tuple(map(float, d.split('-'))) for d in a.dip] or swells(a.story, game_at)
    dip = '*'.join(f"if(between(t,{x:.2f},{y:.2f}),0.4,1)" for x, y in dips) or '1'
    # Game music eases in while the story bed fades out (overlapped), holds at game_gain, full again on the end card.
    ease = f"min(1,(t-{game_at:.3f})/{a.ease})" if a.ease > 0 else "1"
    duck = f"if(between(t,{game_at:.3f},{end - 0.02:.2f}),{a.game_gain}*{ease},1)"
    out = a.out or f"{LIB}/music/{json.load(open(a.plan))['name']}-fit.wav"
    # edit.py lines the track up by final_hit(music, end card), so re-measure the output until that lands on the end card.
    for _ in range(4):
        fade = max(a.ease, 0.3)
        graph = (f"[0]atrim=0:{game_at + fade:.3f},volume='{dip}':eval=frame,afade=out:st={game_at:.3f}:d={fade:.3f}[a];"
                 f"[1]atrim=start={hit - 0.05:.3f},asetpts=N/SR/TB,atempo={tempo:.4f},adelay={int(game_at * 1000)}:all=1,"
                 f"volume='{duck}':eval=frame[b];"
                 f"[a][b]amix=inputs=2:normalize=0:duration=longest")
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a.story, '-i', game, '-filter_complex', graph, '-ar', '48000', out],
                       check=True)
        got = final_hit(out, end)
        if abs(got - end) < 0.06:
            break
        tempo = (hit + (got - game_at) * tempo - hit) / (end - game_at)
    print(f'{out}: hit {hit:.2f} s in the game take -> {game_at:.2f} s, end card {end:.2f} s (x{tempo:.3f})')
    print('dipped story swells: ' + (', '.join(f'{x:.1f}-{y:.1f}' for x, y in dips) or 'none'))
    print(f'check: final hit at {got:.2f} s (want {end:.2f})' + ('' if abs(got - end) < 0.06 else '  NOT LINED UP: try --game another take'))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['plan', 'fit'])
    ap.add_argument('--plan', required=True)
    ap.add_argument('--out')
    ap.add_argument('--bed', help='story bed styles, comma separated')
    ap.add_argument('--game-styles', help='game part styles, comma separated')
    ap.add_argument('--game')
    ap.add_argument('--story')
    ap.add_argument('--onset', default='auto')
    ap.add_argument('--game-gain', type=float, default=0.55)
    ap.add_argument('--start', type=float, help='second the game music starts (default: the first game cut)')
    ap.add_argument('--ease', type=float, default=0.8, help='seconds the game music fades in over (0 = start on the hit)')
    ap.add_argument('--dip', action='append', default=[])
    a = ap.parse_args()
    make_plan(a) if a.cmd == 'plan' else fit(a)
