# Beats and big hits of a music track, so cuts can land on the music.
#   python3 <scripts>/edit/beats.py <music.wav>      tempo, beat times, the biggest hits
import subprocess, sys
import numpy as np

SR, HOP = 22050, 256


def onsets(music):
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', music, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(x, 1024)[::HOP] * np.hanning(1024)
    mag = np.log1p(np.abs(np.fft.rfft(frames, axis=1)))
    flux = np.maximum(0, np.diff(mag, axis=0)).sum(axis=1)
    return flux / (flux.max() or 1)


def tempo(flux):
    """Beat period in envelope frames, searched between 70 and 180 BPM."""
    ac = np.correlate(flux - flux.mean(), flux - flux.mean(), 'full')[len(flux) - 1:]
    rate = SR / HOP
    lo, hi = int(rate * 60 / 180), int(rate * 60 / 70)
    return lo + int(np.argmax(ac[lo:hi]))


def grid(music):
    """(bpm, beat times in seconds, hits: [(time, strength)] loudest first)."""
    flux = onsets(music)
    period = tempo(flux)
    phase = max(range(period), key=lambda p: flux[p::period].sum())
    rate = SR / HOP
    beats = [i / rate for i in range(phase, len(flux), period)]
    peaks = [i for i in range(1, len(flux) - 1) if flux[i] >= flux[i - 1] and flux[i] > flux[i + 1] and flux[i] > 0.35]
    hits = sorted(((i / rate, float(flux[i])) for i in peaks), key=lambda h: -h[1])
    return 60 * rate / period, beats, hits


def snap(t, beats, reach):
    near = min(beats, key=lambda b: abs(b - t), default=t)
    return near if abs(near - t) <= reach else t


if __name__ == '__main__':
    bpm, beats, hits = grid(sys.argv[1])
    print(f'{bpm:.0f} BPM, {len(beats)} beats')
    print('beats:', ' '.join(f'{b:.2f}' for b in beats))
    print('big hits:', ' '.join(f'{t:.2f}({s:.2f})' for t, s in sorted(hits[:12])))
