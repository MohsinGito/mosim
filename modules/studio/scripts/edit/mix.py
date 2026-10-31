# The sound of a video: music (its final hit on the end card), sound cues, loudness at -14 LUFS / -1.5 dBTP.
import os, subprocess, sys
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
import lib
from fx import run
from game import GAME, KIT

GAME_AUDIO = GAME['audio']


def sfx_path(name):
    """A cue by name: this game's library sounds (AI clip audio), the shared promo kit, then the game's own sounds."""
    for base in (f'{lib.LIB}/sfx', KIT, GAME_AUDIO):
        for ext in ('wav', 'mp3', 'ogg'):
            if os.path.exists(f'{base}/{name}.{ext}'):
                return f'{base}/{name}.{ext}'
    raise SystemExit(f'no sound "{name}" in {lib.LIB}/sfx, {KIT} or {GAME_AUDIO} (make the kit: audio/kit.py)')


def final_hit(music, near):
    """Seconds to the loudest jump within 1.5 s of `near`: the track's final hit."""
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', music, '-ac', '1', '-ar', '1000', '-f', 's16le', '-'],
                         capture_output=True, check=True).stdout
    samples = [abs(int.from_bytes(raw[i:i + 2], 'little', signed=True)) for i in range(0, len(raw) - 1, 2)]
    win = [sum(samples[i:i + 50]) for i in range(0, len(samples) - 50, 10)]
    lo, hi = max(5, int((near - 1.5) * 100)), min(len(win), int((near + 1.5) * 100))
    jump = max(range(lo, hi), key=lambda i: win[i] - win[i - 5])
    return jump * 10 / 1000


def music_shift(music, end_at):
    """Seconds to skip into the track (negative: silence first, at most 0.4 s) so its final hit lands on `end_at`."""
    return max(-0.4, final_hit(music, end_at) - end_at)


def ease(x):
    """Smoothstep of x clipped to 0..1, as an ffmpeg expression."""
    return f'(clip({x},0,1)*clip({x},0,1)*(3-2*clip({x},0,1)))'


def duck_curve(ducks, down=0.3, up=0.6):
    """Music gain under ducks: eases down `down` s before each one and back up `up` s after; lines closer than the two ramps share one dip."""
    merged = []
    for a, b, v in sorted(ducks):
        if merged and a - merged[-1][1] < down + up:
            merged[-1] = (merged[-1][0], max(b, merged[-1][1]), min(v, merged[-1][2]))
        else:
            merged.append((a, b, v))
    curves = [f'(1-{1 - v:.3f}*{ease(f"(t-{a - down:.3f})/{down}")}*{ease(f"({b + up:.3f}-t)/{up}")})' for a, b, v in merged]
    out = curves[0]
    for c in curves[1:]:
        out = f'min({out},{c})'
    return out


def mix(silent, out, total, cues, music=None, shift=0.0, ducks=(), music_level=1.0):
    if music:
        inputs = ['-i', silent, '-ss', f'{max(0, shift):.3f}', '-i', music]
        pad = f'adelay={int(-shift * 1000)}:all=1,' if shift < 0 else ''
        level = f'{0.95 * music_level:.3f}' + (f'*{duck_curve(ducks)}' if ducks else '')
        parts = [f"[1:a]{pad}atrim=0:{total:.2f},volume='{level}':eval=frame,afade=out:st={total - 0.6:.2f}:d=0.6[m]"]
        gain = 0.6
    elif GAME.get('music'):
        inputs = ['-i', silent, '-stream_loop', '-1', '-i', GAME['music']]
        parts = [f'[1:a]atrim=0:{total:.2f},volume=0.55,afade=out:st={total - 1.2:.2f}:d=1.2[m]']
        gain = 1.1
    else:
        inputs = ['-i', silent, '-f', 'lavfi', '-t', f'{total:.2f}', '-i', 'anullsrc=r=48000:cl=stereo']
        parts = ['[1:a]anull[m]']
        gain = 1.0
    for k, (t, name, *level) in enumerate(cues):
        inputs += ['-i', sfx_path(name)]
        parts.append(f'[{k + 2}:a]adelay={int(t * 1000)}:all=1,volume={gain * (level[0] if level else 1):.3f}[s{k}]')
    labels = '[m]' + ''.join(f'[s{k}]' for k in range(len(cues)))
    parts.append(f'{labels}amix=inputs={len(cues) + 1}:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]')
    run([*inputs, '-filter_complex', ';'.join(parts), '-map', '0:v', '-map', '[a]', '-c:v', 'copy',
         '-c:a', 'aac', '-b:a', '192k', '-t', f'{total:.2f}', '-movflags', '+faststart', out])
