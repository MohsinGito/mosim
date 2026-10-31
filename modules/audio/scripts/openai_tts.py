# Narration with OpenAI TTS (ElevenLabs key has no TTS scope). Usage: openai_tts.py <voice> <lines.json {id: text}>; writes <voice>-<id>.mp3 here.
# TTS_STYLE overrides the voice direction (default: dark explainer narrator).
import json, os, sys, urllib.request
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..'))
from klin_env import key as env_key  # noqa: E402
key = env_key('OPENAI_API_KEY')
voice = sys.argv[1]
lines = json.load(open(sys.argv[2]))
style = os.environ.get("TTS_STYLE") or ("Voice of a viral 3D explainer short narrator. Calm, deep, intimate, slightly ominous, like telling a dark fact. "
         "Clear American English. Short dramatic pauses at commas and ellipses. Never cheesy, never shouting.")
for name, text in lines.items():
    out = f"{voice}-{name}.mp3"
    body = json.dumps({"model": "gpt-4o-mini-tts", "voice": voice, "input": text, "instructions": style, "response_format": "mp3"}).encode()
    req = urllib.request.Request("https://api.openai.com/v1/audio/speech", body, {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    open(out, "wb").write(urllib.request.urlopen(req).read())
    print(out)
