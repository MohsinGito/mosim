# One cut of a plan rendered to its own clip: speed, speed ramp, hit-stop, push-in, punch, shake, letterbox, flash,
# glitch, grade, raw filters (`vf`), overlays, title.
import os, subprocess, sys
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
import lib

FPS = 60
GRADES = {
    'none': [],
    'pop': ['eq=contrast=1.06:saturation=1.18', 'vignette=angle=PI/7'],
    'warm': ['eq=contrast=1.05:saturation=1.12', 'colorbalance=rm=0.05:bm=-0.05', 'vignette=angle=PI/7'],
    'cool': ['eq=contrast=1.05:saturation=1.1', 'colorbalance=rm=-0.04:bm=0.06', 'vignette=angle=PI/7'],
}


def run(args):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *args], check=True)


def out_frames(cut):
    """Frames the cut lasts in the video, after speed, ramp and freeze."""
    frames, speed = cut['frames'], cut.get('speed', 1)
    ramp = cut.get('ramp')
    if ramp:
        frames += ramp['frames'] / ramp['speed'] - ramp['frames']
    return round(frames / speed) + cut.get('freeze', {}).get('frames', 0)


def timing(cut):
    """Input timestamps: plain speed, or a slow (or fast) stretch inside the cut."""
    speed, ramp = cut.get('speed', 1), cut.get('ramp')
    if not ramp:
        return f'setpts={1 / speed}*PTS'
    a, b, r = ramp['at'], ramp['at'] + ramp['frames'], ramp['speed']
    t = f'if(lt(N,{a}),N,if(lt(N,{b}),{a}+(N-{a})/{r},{a}+{b - a}/{r}+N-{b}))'
    return f"setpts='({t})/({speed}*{FPS}*TB)'"


def camera(cut, total):
    """Push-in toward `focus` (0 top, 1 bottom), a decaying zoom `punch`, and a decaying shake from frame `shakeAt`."""
    push, focus = cut.get('push', 0.04), cut.get('focus', 0.4)
    punch = cut.get('punch')
    kick = f"+{punch['amount']}*exp(-max(on-{punch['at']},0)/6)*gte(on,{punch['at']})" if punch else ''
    amp = 16 if cut.get('shake') is True else cut.get('shake', 0)
    k = cut.get('shakeAt', 0)
    margin = 2.2 * amp / 1080 if amp else 0
    wobble = lambda f, w: f'+{w * amp}*{f}(on*1.9)*exp(-max(on-{k},0)/9)*gte(on,{k})' if amp else ''
    return (f"zoompan=z='1+{margin:.4f}+{push}*on/{max(1, total)}{kick}'"
            f":x='iw/2-iw/zoom/2{wobble('sin', 1)}':y='ih*{focus}-ih*{focus}/zoom{wobble('cos', 0.7)}'"
            f':d=1:s=1080x1920:fps={FPS}')


def overlay_input(o, total):
    """An overlay's input: a PNG (held for `frames`), a folder of 0000.png frames, or a video (alpha .mov works)."""
    f = os.path.expanduser(o['file'])
    if os.path.isdir(f):
        return ['-framerate', str(FPS), '-i', f'{f}/%04d.png']
    if f.endswith('.png'):
        return ['-loop', '1', '-t', str(o.get('frames', total) / FPS), '-i', f]
    return ['-i', f]


def render_cut(cut, titles, grade, out):
    total = out_frames(cut)
    vf = [timing(cut), f'fps={FPS}']
    if cut.get('freeze'):
        vf += [f"loop=loop={cut['freeze']['frames']}:size=1:start={cut['freeze']['at']}", f'setpts=N/({FPS}*TB)']
    vf += [camera(cut, total), *GRADES[grade]]
    if cut.get('letterbox'):
        bar = round(1920 * cut['letterbox'])
        vf += [f'drawbox=x=0:y=0:w=iw:h={bar}:color=black:t=fill', f'drawbox=x=0:y=ih-{bar}:w=iw:h={bar}:color=black:t=fill']
    raw = cut.get('vf', [])
    vf += [raw] if isinstance(raw, str) else raw
    if cut.get('glitch'):
        vf.append("rgbashift=rh=-14:bh=14:gv=6:enable='lt(t,0.12)'")
    if cut.get('flash'):
        vf.append('fade=in:st=0:d=0.14:color=white')
    inputs = [*lib.seek(lib.cut_start(cut)), '-i', lib.clip(cut['shot'])]
    graph = f"[0:v]{','.join(vf)}[v]"
    for o in [cut['overlay']] if isinstance(cut.get('overlay'), dict) else cut.get('overlay', []):
        inputs += overlay_input(o, total)
        k = inputs.count('-i') - 1
        graph += f";[{k}:v]format=rgba,setpts=PTS+{o.get('at', 0) / FPS}/TB[o{k}];[v][o{k}]overlay={o.get('x', 0)}:{o.get('y', 0)}:eof_action=pass[v]"
    if cut.get('title'):
        anim = f"{titles}/anim-{cut['title']}"
        if os.path.isdir(anim):
            inputs += ['-framerate', str(FPS), '-i', f'{anim}/%04d.png']
            k = inputs.count('-i')
            inputs += ['-framerate', str(FPS), '-i', f'{anim}/%04d.png']
            graph += f';[v][{k}:v]overlay=0:0:eof_action=repeat[v]'
        else:
            k = inputs.count('-i')
            inputs += ['-loop', '1', '-i', f"{titles}/title-{cut['title']}.png"]
            graph += f';[{k}:v]format=rgba,fade=in:st=0:d=0.12:alpha=1[t];[v][t]overlay=0:0:shortest=1[v]'
    run([*inputs, '-filter_complex', graph, '-map', '[v]', '-frames:v', str(total),
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', out])
    return total / FPS


def render_end(plan, titles, out):
    end_s = plan.get('endSeconds', 2.6)
    anim = f'{titles}/end-anim'
    if os.path.isdir(anim):
        run(['-framerate', str(FPS), '-i', f'{anim}/%04d.png', '-vf', f'tpad=stop_mode=clone:stop_duration={end_s}',
             '-t', str(end_s), '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', out])
    else:
        run(['-loop', '1', '-i', f'{titles}/end-card.png', '-t', str(end_s), '-vf',
             f"fps={FPS},zoompan=z='1.06-0.06*on/{int(end_s * FPS)}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=1080x1920:fps={FPS},fade=in:st=0:d=0.2:color=white",
             '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', out])
    return end_s
