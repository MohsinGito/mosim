#!/usr/bin/env python3
"""Measure and finish game audio. WAV in (16-bit), stdlib only; `encode` needs ffmpeg.

    process.py info  a.wav [b.wav ...]          # duration, peak, RMS, silence, clipping, loop seam
    process.py oneshot in.wav out.wav           # mono, trim silence, peak -1 dBFS, click-free fades
    process.py oneshot in.wav out.wav --rms -18 # also match loudness across a set (UI kits)
    process.py loop  in.wav out.wav --xfade 0.3 # seamless loop: crossfade the tail into the head
    process.py loop  in.wav out.wav --xfade 0   # API loop=true output: level only, keep its seam
    process.py encode in.wav out.mp3 --kbps 48 --rate 32000   # ffmpeg; .ogg/.m4a also work
"""
import argparse
import array
import math
import os
import shutil
import subprocess
import sys
import wave

FULL = 32767.0


def load(path):
    with wave.open(path, "rb") as w:
        if w.getsampwidth() != 2:
            sys.exit("%s: only 16-bit WAV supported" % path)
        ch, rate = w.getnchannels(), w.getframerate()
        a = array.array("h")
        a.frombytes(w.readframes(w.getnframes()))
    if sys.byteorder == "big":
        a.byteswap()
    chans = [[float(x) for x in a[c::ch]] for c in range(ch)]
    return chans, rate


def save(path, chans, rate):
    n = len(chans[0])
    out = array.array("h", [0]) * (n * len(chans))
    for c, data in enumerate(chans):
        for i, x in enumerate(data):
            out[i * len(chans) + c] = int(max(-32768, min(32767, round(x))))
    if sys.byteorder == "big":
        out.byteswap()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with wave.open(path, "wb") as w:
        w.setnchannels(len(chans))
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(out.tobytes())


def db(x):
    return 20 * math.log10(x / FULL) if x > 0 else -120.0


def mono(chans):
    if len(chans) == 1:
        return chans
    n = len(chans)
    return [[sum(s) / n for s in zip(*chans)]]


def peak(chans):
    return max((abs(x) for c in chans for x in c), default=0.0)


def rms(chans):
    total = sum(x * x for c in chans for x in c)
    count = sum(len(c) for c in chans)
    return math.sqrt(total / count) if count else 0.0


def gain(chans, g):
    return [[x * g for x in c] for c in chans]


def envelope(chans):
    return [max(abs(c[i]) for c in chans) for i in range(len(chans[0]))]


def trim(chans, rate, start_db, end_db):
    """Thresholds are relative to the peak, so a quiet source keeps its ring-out."""
    env = envelope(chans)
    p = max(env) or 1.0
    s_thr, e_thr = p * 10 ** (start_db / 20), p * 10 ** (end_db / 20)
    start = next((i for i, x in enumerate(env) if x >= s_thr), 0)
    end = len(env) - next((i for i, x in enumerate(reversed(env)) if x >= e_thr), 0)
    start = max(0, start - int(0.002 * rate))  # keep 2 ms of pre-attack
    return [c[start:end] for c in chans]


def fade(chans, rate, fin, fout):
    n = len(chans[0])
    a, b = min(n, int(fin * rate)), min(n, int(fout * rate))
    for c in chans:
        for i in range(a):
            c[i] *= i / a
        for i in range(b):
            c[n - 1 - i] *= i / b
    return chans


def seam(chans):
    """Jump at the loop point / the 95th-percentile sample step. <=1 = seamless, >>1 = click."""
    worst = 0.0
    for c in chans:
        if len(c) < 3:
            continue
        steps = sorted(abs(c[i + 1] - c[i]) for i in range(len(c) - 1))
        p95 = steps[int(len(steps) * 0.95)] or 1.0
        worst = max(worst, abs(c[0] - c[-1]) / p95)
    return worst


def level(chans, peak_db, rms_db, name):
    """Peak-normalize, then optionally pull to a target RMS without passing the peak ceiling."""
    ceiling = FULL * 10 ** (peak_db / 20)
    chans = gain(chans, ceiling / (peak(chans) or 1.0))
    if rms_db is not None:
        g = FULL * 10 ** (rms_db / 20) / (rms(chans) or 1.0)
        if peak(chans) * g > ceiling:
            print("  note: %s can't reach %.1f dB RMS under the peak ceiling; capped" % (name, rms_db))
            g = ceiling / peak(chans)
        chans = gain(chans, g)
    return chans


def cmd_info(a):
    for path in a.files:
        chans, rate = load(path)
        n = len(chans[0])
        env = envelope(chans)
        p = max(env) or 1.0
        thr = p * 10 ** (-50 / 20)
        lead = next((i for i, x in enumerate(env) if x >= thr), n) / rate
        tail = next((i for i, x in enumerate(reversed(env)) if x >= thr), n) / rate
        clipped = sum(1 for x in env if x >= 32700)
        print("%s\n  %.3fs  %dch  %d Hz  peak %.1f dBFS  rms %.1f dBFS  lead %.3fs  tail %.3fs  clipped %d  loop-seam %.1fx"
              % (path, n / rate, len(chans), rate, db(p), db(rms(chans)), lead, tail, clipped, seam(chans)))
        warn = []
        if db(p) < -30:
            warn.append("near-silent take: regenerate")
        if clipped:
            warn.append("clipped at source: prefer another take")
        if lead > 0.05:
            warn.append("late start: run oneshot to trim")
        for w in warn:
            print("  WARN " + w)


def cmd_oneshot(a):
    chans, rate = load(a.input)
    if not a.stereo:
        chans = mono(chans)
    chans = gain(chans, FULL * 10 ** (a.peak / 20) / (peak(chans) or 1.0))
    chans = trim(chans, rate, a.start_db, a.end_db)
    chans = level(chans, a.peak, a.rms, a.input)
    chans = fade(chans, rate, a.fade_in, a.fade_out)
    save(a.output, chans, rate)
    print("oneshot %s -> %s  %.3fs  peak %.1f  rms %.1f dBFS"
          % (a.input, a.output, len(chans[0]) / rate, db(peak(chans)), db(rms(chans))))


def cmd_loop(a):
    chans, rate = load(a.input)
    if a.mono:
        chans = mono(chans)
    n = len(chans[0])
    x = int(a.xfade * rate)
    if x * 2 >= n:
        sys.exit("xfade too long for a %.2fs file" % (n / rate))
    out = chans
    if x > 0:
        out = []
        for c in chans:
            body = c[: n - x]
            tail = c[n - x:]
            # Equal-power: the tail fades out over the head, so the end flows into the start.
            for i in range(x):
                t = i / x
                body[i] = c[i] * math.sin(t * math.pi / 2) + tail[i] * math.cos(t * math.pi / 2)
            out.append(body)
    out = level(out, a.peak, a.rms, a.input)
    save(a.output, out, rate)
    print("loop    %s -> %s  %.3fs  seam %.1fx (was %.1fx)"
          % (a.input, a.output, len(out[0]) / rate, seam(out), seam(chans)))


def cmd_encode(a):
    ff = shutil.which("ffmpeg")
    if not ff:
        sys.exit("encode needs ffmpeg (macOS: brew install ffmpeg). The .wav is still usable as-is.")
    args = [ff, "-v", "error", "-y", "-i", a.input]
    if a.mono:
        args += ["-ac", "1"]
    if a.rate:
        args += ["-ar", str(a.rate)]
    ext = os.path.splitext(a.output)[1]
    if ext == ".ogg":
        args += ["-c:a", "libvorbis", "-q:a", str(a.quality)]
    else:
        args += ["-b:a", "%dk" % a.kbps]
    subprocess.check_call(args + [a.output])
    print("encode  %s -> %s  %d B" % (a.input, a.output, os.path.getsize(a.output)))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    i = sub.add_parser("info")
    i.add_argument("files", nargs="+")

    o = sub.add_parser("oneshot")
    o.add_argument("input")
    o.add_argument("output")
    o.add_argument("--stereo", action="store_true", help="Keep stereo (default: mono).")
    o.add_argument("--peak", type=float, default=-1.0, help="Peak ceiling dBFS.")
    o.add_argument("--rms", type=float, help="Target RMS dBFS, e.g. -18 to match a set.")
    o.add_argument("--start-db", type=float, default=-45.0)
    o.add_argument("--end-db", type=float, default=-58.0)
    o.add_argument("--fade-in", type=float, default=0.003)
    o.add_argument("--fade-out", type=float, default=0.03)

    lp = sub.add_parser("loop")
    lp.add_argument("input")
    lp.add_argument("output")
    lp.add_argument("--xfade", type=float, default=0.3, help="Crossfade seconds; 0 for API loop=true output.")
    lp.add_argument("--rms", type=float, help="Target RMS dBFS (ambience beds sit low, e.g. -24).")
    lp.add_argument("--mono", action="store_true")
    lp.add_argument("--peak", type=float, default=-1.0)

    e = sub.add_parser("encode")
    e.add_argument("input")
    e.add_argument("output", help=".mp3 / .ogg / .m4a")
    e.add_argument("--kbps", type=int, default=64)
    e.add_argument("--quality", type=int, default=3, help="Vorbis -q:a for .ogg.")
    e.add_argument("--rate", type=int)
    e.add_argument("--mono", action="store_true")

    a = p.parse_args()
    {"info": cmd_info, "oneshot": cmd_oneshot, "loop": cmd_loop, "encode": cmd_encode}[a.cmd](a)


if __name__ == "__main__":
    main()
