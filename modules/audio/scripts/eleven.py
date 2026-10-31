#!/usr/bin/env python3
"""ElevenLabs CLI for game audio: sound effects, music, voice. Stdlib only (Python 3.9+).

Key: $ELEVENLABS_API_KEY, else Klin's .env.

    eleven.py check                                   # which endpoints this key may call (free)
    eleven.py sfx   --prompt "..." --seconds 0.6 --count 4 --out out/coin.wav
    eleven.py sfx   --prompt "..." --seconds 8 --loop --out out/waves.wav
    eleven.py music-plan --prompt "..." --ms 60000 --out plan.json   # free, edit then render
    eleven.py music --plan plan.json --out out/theme.mp3
    eleven.py music --prompt "..." --ms 30000 --instrumental --out out/menu.mp3
    eleven.py tts   --voice <voice_id> --text "Arr!" --out out/bark.mp3
    eleven.py voices                                  # list voice ids (needs voices_read)
    eleven.py batch manifest.json --out-dir out/      # many assets, skips existing files

Output by extension: .wav = lossless master (pcm_44100 -> stereo WAV), .mp3 = --format.
--count N writes name-1.ext ... name-N.ext (variants / candidates).
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import wave

BASE = "https://api.elevenlabs.io"
HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(os.path.dirname(HERE))


sys.path.insert(0, os.path.normpath(os.path.join(HERE, '../..')))
from klin_env import key as env_key  # noqa: E402


def find_key():
    return env_key("ELEVENLABS_API_KEY")


def request(method, path, body=None, query=None, key=None, retries=4):
    url = BASE + path
    if query:
        url += "?" + "&".join("%s=%s" % (k, v) for k, v in query.items() if v is not None)
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("xi-api-key", key)
        if data is not None:
            req.add_header("content-type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            payload = e.read()
            if (e.code == 429 or e.code >= 500) and attempt < retries:
                wait = 3 * (attempt + 1)
                print("  %d, retrying in %ds" % (e.code, wait), file=sys.stderr)
                time.sleep(wait)
                continue
            return e.code, dict(e.headers), payload


def fail(status, payload):
    try:
        detail = json.loads(payload).get("detail", payload)
    except Exception:
        detail = payload[:400]
    sys.exit("HTTP %s: %s" % (status, detail))


def write_audio(path, raw, rate):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    if path.endswith(".wav"):
        # ElevenLabs pcm_* is 16-bit little-endian, interleaved STEREO (not mono).
        with wave.open(path, "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(raw)
    else:
        with open(path, "wb") as f:
            f.write(raw)


def output_format(path, fmt):
    if path.endswith(".wav"):
        return "pcm_44100", 44100
    return fmt, 0


def numbered(path, i, count):
    if count == 1:
        return path
    stem, ext = os.path.splitext(path)
    return "%s-%d%s" % (stem, i, ext)


def cost(headers):
    h = {k.lower(): v for k, v in headers.items()}
    return h.get("character-cost", "?")


def do_sfx(key, a):
    fmt, rate = output_format(a.out, a.format)
    body = {"text": a.prompt, "model_id": a.model, "prompt_influence": a.influence}
    if a.seconds is not None:
        body["duration_seconds"] = max(0.5, min(30.0, a.seconds))
    if a.loop:
        body["loop"] = True
    for i in range(1, a.count + 1):
        out = numbered(a.out, i, a.count)
        if os.path.exists(out) and not a.force:
            print("skip   %s (exists)" % out)
            continue
        status, headers, payload = request("POST", "/v1/sound-generation", body, {"output_format": fmt}, key)
        if status != 200:
            fail(status, payload)
        write_audio(out, payload, rate)
        print("sfx    %s  %d B  cost %s" % (out, len(payload), cost(headers)))


def do_music_plan(key, a):
    body = {"prompt": a.prompt, "model_id": a.model}
    if a.ms:
        body["music_length_ms"] = a.ms
    status, _, payload = request("POST", "/v1/music/plan", body, None, key)
    if status != 200:
        fail(status, payload)
    plan = json.loads(payload)
    if a.instrumental:
        make_instrumental(plan)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(plan, f, indent=2)
    parts = plan.get("chunks") or plan.get("sections") or []
    total = sum(x.get("duration_ms", 0) for x in parts)
    print("plan   %s  %d %s  %d ms  (%s)" % (a.out, len(parts), "chunks" if "chunks" in plan else "sections",
                                         total, "music_v2/v2_5 shape" if "chunks" in plan else "music_v1 shape"))


VOCAL = ("vocal", "voice", "sing", "choir", "shout", "chant", "rap", "lyric")


def make_instrumental(plan):
    """The planner slips voices into styles even for instrumental prompts; strip them."""
    clean = lambda styles: [x for x in styles if not any(v in x.lower() for v in VOCAL)]
    if "chunks" in plan:  # v2 / v2.5: keep only the [Section] tag of each chunk's text
        for c in plan["chunks"]:
            c["text"] = " ".join(re.findall(r"\[[^\]]*\]", c.get("text", ""))) or "[Instrumental]"
            c["positive_styles"] = clean(c.get("positive_styles", []))
            neg = c.get("negative_styles") or []
            c["negative_styles"] = neg + [x for x in ("vocals", "lyrics", "singing") if x not in neg]
        return
    neg = plan.setdefault("negative_global_styles", [])
    neg += [x for x in ("vocals", "singing", "voice", "choir") if x not in neg]
    for sec in plan.get("sections", []):
        sec["lines"] = []
        sec["positive_local_styles"] = clean(sec.get("positive_local_styles", []))


def do_music(key, a):
    fmt, rate = output_format(a.out, a.format)
    body = {"model_id": a.model}
    if a.plan:
        with open(a.plan) as f:
            body["composition_plan"] = json.load(f)
        # The plan shape is per model: chunks = v2/v2.5, sections = v1. A mismatch is an error.
        if "chunks" in body["composition_plan"] and body["model_id"] == "music_v1":
            body["model_id"] = "music_v2_5"
        if "sections" in body["composition_plan"] and body["model_id"] != "music_v1":
            body["model_id"] = "music_v1"
    elif a.prompt:
        body["prompt"] = a.prompt
        if a.ms:
            body["music_length_ms"] = a.ms
        if a.instrumental:
            body["force_instrumental"] = True
    else:
        sys.exit("music needs --prompt or --plan")
    if a.seed is not None:
        body["seed"] = a.seed
    for i in range(1, a.count + 1):
        out = numbered(a.out, i, a.count)
        if os.path.exists(out) and not a.force:
            print("skip   %s (exists)" % out)
            continue
        status, headers, payload = request("POST", "/v1/music", body, {"output_format": fmt}, key)
        if status != 200:
            fail(status, payload)
        write_audio(out, payload, rate)
        song = {k.lower(): v for k, v in headers.items()}.get("song-id", "")
        print("music  %s  %d B  song-id %s" % (out, len(payload), song))


def do_tts(key, a):
    fmt, rate = output_format(a.out, a.format)
    body = {"text": a.text, "model_id": a.model}
    settings = {}
    if a.stability is not None:
        settings["stability"] = a.stability
    if a.similarity is not None:
        settings["similarity_boost"] = a.similarity
    if a.style is not None:
        settings["style"] = a.style
    if settings:
        body["voice_settings"] = settings
    if a.seed is not None:
        body["seed"] = a.seed
    for i in range(1, a.count + 1):
        out = numbered(a.out, i, a.count)
        if os.path.exists(out) and not a.force:
            print("skip   %s (exists)" % out)
            continue
        status, headers, payload = request("POST", "/v1/text-to-speech/%s" % a.voice, body, {"output_format": fmt}, key)
        if status != 200:
            fail(status, payload)
        write_audio(out, payload, rate)
        print("tts    %s  %d B  cost %s" % (out, len(payload), cost(headers)))


def do_voices(key, a):
    status, _, payload = request("GET", "/v2/voices", None, {"page_size": 100, "search": a.search}, key)
    if status != 200:
        fail(status, payload)
    for v in json.loads(payload).get("voices", []):
        labels = ", ".join("%s" % x for x in (v.get("labels") or {}).values())
        print("%s  %-24s %s" % (v["voice_id"], v.get("name", ""), labels))


def do_check(key, a):
    """401 missing_permissions = scope missing. Empty bodies are free (422 = allowed); tts sends 1 char."""
    probes = [
        ("models (auth)", "GET", "/v1/models", None),
        ("sound effects", "POST", "/v1/sound-generation", {}),
        ("music", "POST", "/v1/music/plan", {}),
        ("text to speech", "POST", "/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb", {"text": "a"}),  # ~1 credit if allowed
        ("voices list", "GET", "/v2/voices?page_size=1", None),
        ("account info", "GET", "/v1/user/subscription", None),
    ]
    for name, method, path, body in probes:
        status, _, payload = request(method, path, body, None, key, retries=0)
        text = payload.decode("utf-8", "replace")
        if status == 200 or (status in (400, 422) and "missing_permissions" not in text):
            verdict = "ok"
        elif "missing_permissions" in text:
            verdict = "NO  (key lacks this scope)"
        elif status == 401:
            verdict = "NO  (invalid key)"
        else:
            verdict = "?   HTTP %d %s" % (status, text[:120])
        print("%-16s %s" % (name, verdict))
        if path == "/v1/user/subscription" and status == 200:
            s = json.loads(payload)
            print("  tier %s  credits %s/%s" % (s.get("tier"), s.get("character_count"), s.get("character_limit")))


def do_batch(key, a):
    """manifest: {"defaults": {...}, "assets": [{"name", "kind": sfx|music|tts, ...}]}"""
    with open(a.manifest) as f:
        m = json.load(f)
    defaults = m.get("defaults", {})
    for item in m["assets"]:
        spec = dict(defaults)
        spec.update(item)
        kind = spec.get("kind", "sfx")
        ext = spec.get("ext", ".wav" if kind == "sfx" else ".mp3")
        ns = argparse.Namespace(
            out=os.path.join(a.out_dir, spec["name"] + ext), format=spec.get("format", "mp3_44100_128"),
            count=spec.get("count", 1), force=a.force, seed=spec.get("seed"),
        )
        if kind == "sfx":
            ns.prompt, ns.seconds, ns.loop = spec["prompt"], spec.get("seconds"), spec.get("loop", False)
            ns.influence, ns.model = spec.get("influence", 0.4), spec.get("model", "eleven_text_to_sound_v2")
            do_sfx(key, ns)
        elif kind == "music":
            ns.prompt, ns.plan, ns.ms = spec.get("prompt"), spec.get("plan"), spec.get("ms")
            ns.instrumental, ns.model = spec.get("instrumental", True), spec.get("model", "music_v1")
            do_music(key, ns)
        elif kind == "tts":
            ns.text, ns.voice, ns.model = spec["text"], spec["voice"], spec.get("model", "eleven_v3")
            ns.stability, ns.similarity, ns.style = spec.get("stability"), spec.get("similarity"), spec.get("style")
            do_tts(key, ns)
        else:
            sys.exit("unknown kind %r in %s" % (kind, spec["name"]))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("check")

    s = sub.add_parser("sfx")
    s.add_argument("--prompt", required=True)
    s.add_argument("--seconds", type=float, help="0.5-30. Omit to let the model pick.")
    s.add_argument("--influence", type=float, default=0.4, help="prompt_influence 0-1 (default 0.4).")
    s.add_argument("--loop", action="store_true", help="Seamless loop (v2 model).")
    s.add_argument("--model", default="eleven_text_to_sound_v2")

    m = sub.add_parser("music")
    m.add_argument("--prompt")
    m.add_argument("--plan", help="composition_plan JSON (from music-plan, edited).")
    m.add_argument("--ms", type=int, help="music_length_ms with --prompt (3000-600000).")
    m.add_argument("--instrumental", action="store_true")
    m.add_argument("--model", default="music_v1", help="music_v1 / music_v2 / music_v2_5 (newest).")

    mp = sub.add_parser("music-plan")
    mp.add_argument("--prompt", required=True)
    mp.add_argument("--ms", type=int)
    mp.add_argument("--instrumental", action="store_true", help="Strip lyric lines from every section.")
    mp.add_argument("--model", default="music_v1", help="music_v2_5 returns the chunks plan shape.")
    mp.add_argument("--out", required=True)

    t = sub.add_parser("tts")
    t.add_argument("--voice", required=True, help="voice_id")
    t.add_argument("--text", required=True)
    t.add_argument("--model", default="eleven_v3")
    t.add_argument("--stability", type=float)
    t.add_argument("--similarity", type=float)
    t.add_argument("--style", type=float)

    for sp in (s, m, t):
        sp.add_argument("--out", required=True, help=".wav (lossless master) or .mp3")
        sp.add_argument("--format", default="mp3_44100_128", help="ElevenLabs output_format for non-.wav outputs.")
        sp.add_argument("--count", type=int, default=1, help="Variants: name-1..name-N.")
        sp.add_argument("--force", action="store_true", help="Overwrite existing files.")
    for sp in (m, t):
        sp.add_argument("--seed", type=int)

    v = sub.add_parser("voices")
    v.add_argument("--search")

    b = sub.add_parser("batch")
    b.add_argument("manifest")
    b.add_argument("--out-dir", required=True)
    b.add_argument("--force", action="store_true")

    a = p.parse_args()
    key = find_key()
    if not key:
        sys.exit("No ElevenLabs key: set ELEVENLABS_API_KEY or put it in %s/.env" % SKILL)
    {"check": do_check, "sfx": do_sfx, "music": do_music, "music-plan": do_music_plan, "tts": do_tts,
     "voices": do_voices, "batch": do_batch}[a.cmd](key, a)


if __name__ == "__main__":
    main()
