# Other sizes of a 9:16 video. 1:1, 16:9, iPad: the full picture over a blurred, darkened fill of itself. 4:5: a crop.
# appstore / ipad: 30 fps, AAC stereo at 320k (Apple wants 256k+), as App Store previews need.
#   python3 <scripts>/edit/reframe.py <video.mp4> <out-dir> [1x1 16x9 4x5 appstore ipad]   default 1x1 16x9
# CROP_Y: where the 4:5 crop sits, 0 top to 1 bottom (default 0.4).
import os, subprocess, sys

SIZES = {'1x1': (1080, 1080), '16x9': (1920, 1080), '4x5': (1080, 1350), 'appstore': (1080, 1920), 'ipad': (1200, 1600)}
STORE = ('appstore', 'ipad')
# ffmpeg's own aac undershoots the bitrate on simple mixes; macOS AudioToolbox holds it.
AAC = ['-c:a', 'aac_at', '-aac_at_mode', 'cbr'] if 'aac_at' in subprocess.run(
    ['ffmpeg', '-hide_banner', '-encoders'], capture_output=True, text=True).stdout else ['-c:a', 'aac']


def graph(tag):
    w, h = SIZES[tag]
    if tag == '4x5':
        return f'[0:v]scale={w}:-2,crop={w}:{h}:0:(ih-{h})*{os.environ.get("CROP_Y", "0.4")}'
    if tag == 'appstore':
        return f'[0:v]scale={w}:{h}'
    return (f'[0:v]split[a][b];[a]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},boxblur=30:2,eq=brightness=-0.18[bg];'
            f'[b]scale=-2:{h}[fg];[bg][fg]overlay=(W-w)/2:0')


def main():
    src, out, *tags = sys.argv[1:]
    os.makedirs(out, exist_ok=True)
    name = os.path.splitext(os.path.basename(src))[0]
    for tag in tags or ['1x1', '16x9']:
        store = tag in STORE
        vf = graph(tag) + (',fps=30' if store else '')
        audio = [*AAC, '-b:a', '320k', '-ac', '2', '-ar', '48000'] if store else ['-c:a', 'copy']
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-threads', '4', '-i', src, '-filter_complex', vf,
                        '-c:v', 'libx264', '-crf', '17', '-profile:v', 'high', '-pix_fmt', 'yuv420p', *audio,
                        '-movflags', '+faststart', f'{out}/{name}-{tag}.mp4'], check=True)
        print(f'{out}/{name}-{tag}.mp4')


if __name__ == '__main__':
    main()
