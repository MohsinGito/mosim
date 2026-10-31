# Checks a finished video before it ships: size, frame rate, length, loudness, black or frozen picture, silent start.
#   python3 <scripts>/edit/qc.py <video.mp4> [--platform reels|tiktok|shorts|youtube|appstore|ads] [--fix]
# --fix writes <name>.loudnorm.mp4 at -14 LUFS / -1.5 dBTP, picture copied.
import json, re, subprocess, sys

PLATFORMS = {  # (w, h) options, max seconds
    'reels': ([(1080, 1920)], 90), 'tiktok': ([(1080, 1920)], 600), 'shorts': ([(1080, 1920)], 60),
    'youtube': ([(1920, 1080), (1080, 1920)], 43200),
    'appstore': ([(1080, 1920), (886, 1920), (1920, 1080), (1920, 886), (1200, 1600), (1600, 1200)], 30),
    'ads': ([(1080, 1920), (1080, 1080), (1920, 1080), (1080, 1350)], 60),
}
PLATFORMS['store'] = PLATFORMS['appstore']


def probe(path):
    info = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', path],
                                     capture_output=True, text=True, check=True).stdout)
    v = next(s for s in info['streams'] if s['codec_type'] == 'video')
    a = next((s for s in info['streams'] if s['codec_type'] == 'audio'), None)
    num, den = map(int, v['r_frame_rate'].split('/'))
    return v['width'], v['height'], num / den, float(info['format']['duration']), a


def scan(path):
    log = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-vf', 'blackdetect=d=0.25,freezedetect=n=0.002:d=0.7',
                          '-af', 'ebur128=peak=true,silencedetect=n=-45dB:d=0.4', '-f', 'null', '-'],
                         capture_output=True, text=True).stderr
    lufs = re.findall(r'I:\s+(-?[\d.]+) LUFS', log)
    peak = re.findall(r'Peak:\s+(-?[\d.]+) dBFS', log)
    return {
        'lufs': float(lufs[-1]) if lufs else None,
        'peak': float(peak[-1]) if peak else None,
        'black': re.findall(r'black_start:([\d.]+)', log),
        'frozen': re.findall(r'freeze_start: ([\d.]+)', log),
        'silent_start': re.search(r'silence_start: (-?0(\.\d+)?)\b', log) is not None,
    }


def main():
    args = sys.argv[1:]
    path = args[0]
    platform = args[args.index('--platform') + 1] if '--platform' in args else 'ads'
    w, h, fps, secs, audio = probe(path)
    s = scan(path)
    sizes, max_s = PLATFORMS[platform]
    checks = [
        ((w, h) in sizes, f'{w}x{h} for {platform}'),
        (fps >= 29.9, f'{fps:.0f} fps'),
        (secs <= max_s, f'{secs:.1f} s (max {max_s})'),
        (audio is not None, 'has sound' if audio else 'no sound track'),
        (s['lufs'] is not None and -15.5 <= s['lufs'] <= -12.5, f"loudness {s['lufs']} LUFS (aim -14)"),
        (s['peak'] is not None and s['peak'] <= -1.0, f"true peak {s['peak']} dBFS (max -1)"),
        (not s['black'], f"black picture at {', '.join(s['black'])} s" if s['black'] else 'no black frames'),
        (not s['frozen'], f"picture frozen at {', '.join(s['frozen'])} s (fine on an end card)" if s['frozen'] else 'no frozen stretch'),
        (not s['silent_start'], 'silent first 0.4 s' if s['silent_start'] else 'sound from the first frame'),
    ]
    if platform in ('appstore', 'store'):
        kbps = int(audio.get('bit_rate', 0)) // 1000 if audio else 0
        checks += [
            (secs >= 15, f'{secs:.1f} s (App Store min 15)'),
            (fps <= 30.01, f'{fps:.0f} fps (App Store max 30: reframe.py <mp4> <dir> appstore)'),
            (not audio or (audio.get('channels') == 2 and kbps >= 250), f"audio {audio.get('channels') if audio else 0} ch {kbps} kbps (stereo AAC 256k)"),
        ]
    for ok, text in checks:
        print(('ok    ' if ok else 'CHECK ') + text)
    if '--fix' in args:
        out = path.rsplit('.', 1)[0] + '.loudnorm.mp4'
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', path, '-c:v', 'copy', '-af',
                        'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out], check=True)
        print(out)


if __name__ == '__main__':
    main()
