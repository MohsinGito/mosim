# Narration for explainer videos: lines -> OpenAI TTS -> trimmed, paced voice files + Whisper word times.
#   python3 <scripts>/audio/narrate.py <job> <lines.json {"01": "text"}> [--voice cedar] [--tempo 1.22] [--pause 0.25] [--force]
# Writes <library>/sfx/vo/<job>-<id>.wav and .words.json (plans use "vo/<job>-<id>"), prints each line's length and
# numbered words for caption chunks. Raw takes stay in <work>/vo/<job>/; re-runs only re-pace them (--force re-voices).
import argparse, json, os, subprocess, sys, urllib.request
sys.path[:0] = [os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../studio/scripts/core'), os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..')]
from game import LIB, WORK
from klin_env import key as env_key

STYLE = ("Voice of a viral 3D explainer short narrator. Calm, deep, intimate, slightly ominous, like telling a dark fact. "
         "Clear American English. Short dramatic pauses at commas and ellipses. Never cheesy, never shouting.")


def key():
    return env_key('OPENAI_API_KEY')


def speak(text, voice, out):
    body = json.dumps({'model': 'gpt-4o-mini-tts', 'voice': voice, 'input': text, 'instructions': STYLE,
                       'response_format': 'mp3'}).encode()
    req = urllib.request.Request('https://api.openai.com/v1/audio/speech', body,
                                 {'Authorization': f'Bearer {key()}', 'Content-Type': 'application/json'})
    open(out, 'wb').write(urllib.request.urlopen(req).read())


def words(wav):
    out = subprocess.run(['curl', '-s', 'https://api.openai.com/v1/audio/transcriptions', '-H', f'Authorization: Bearer {key()}',
                          '-F', f'file=@{wav}', '-F', 'model=whisper-1', '-F', 'response_format=verbose_json',
                          '-F', 'timestamp_granularities[]=word'], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('job')
    ap.add_argument('lines')
    ap.add_argument('--voice', default='cedar')
    ap.add_argument('--tempo', type=float, default=1.22)
    ap.add_argument('--pause', type=float, default=0.25, help='longest pause kept inside a line, seconds')
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    raw_dir, out_dir = f'{WORK}/vo/{a.job}', f'{LIB}/sfx/vo'
    os.makedirs(raw_dir, exist_ok=True)
    os.makedirs(out_dir, exist_ok=True)
    lines = json.load(open(a.lines))
    for n, text in lines.items():
        raw, wav = f'{raw_dir}/{a.voice}-{n}.mp3', f'{out_dir}/{a.job}-{n}.wav'
        said = f'{raw}.txt'
        if a.force or not os.path.exists(said) or open(said).read() != text:
            speak(text, a.voice, raw)
            open(said, 'w').write(text)
        af = (f'silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration={a.pause}:'
              f'stop_threshold=-45dB,atempo={a.tempo},apad=pad_dur=0.05')
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', raw, '-af', af, '-ar', '48000', wav], check=True)
        w = words(wav)
        json.dump(w, open(f'{out_dir}/{a.job}-{n}.words.json', 'w'))
        print(f"{n} {w['duration']:.2f}s  " + ' '.join(f"{i}:{x['word']}" for i, x in enumerate(w['words'])))


if __name__ == '__main__':
    main()
