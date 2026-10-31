#!/usr/bin/env python3
"""Seedance video through OpenRouter. Stdlib only (Python 3.9+). Guide: reference/seedance.md.

    seedance.py models                                         # Seedance models and limits (free)
    seedance.py gen --prompt "..." --seconds 5 --aspect 9:16 --out /tmp/cs/ai/storm.mp4
    seedance.py gen --prompt-file p.txt --first shot.png --last end.png --out x.mp4
    seedance.py gen --prompt "... <Image 1> ... <Video 1> ..." --ref hero.png --ref clip.mp4 --out x.mp4
    seedance.py gen ... --count 3          # 3 takes at once: x-1.mp4 x-2.mp4 x-3.mp4
    seedance.py gen ... --dry-run          # print the request and the cost guess, spend nothing
    seedance.py status <job-id>...         # check jobs sent with --no-wait
    seedance.py fetch <job-id> --out x.mp4
    seedance.py shot x.mp4 ai-storm        # into the library as shot "ai-storm" for plan cuts

--ref takes images, videos (.mp4/.mov) and audio (.mp3/.wav); local files or URLs. They are numbered per kind
in the order given: <Image 1>, <Image 2>, <Video 1>, <Audio 1>. Each take writes <out>.json with the request,
job id and real cost, so any take can be re-rolled or tweaked later.
"""
import argparse
import json
import mimetypes
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import openrouter as orr  # noqa: E402

DEFAULT_MODEL = "bytedance/seedance-2.5"
DONE = ("completed", "failed", "cancelled", "expired")


def model_caps(model_id):
    for m in orr.video_models():
        if m["id"] == model_id:
            return m
    sys.exit("No video model %s. Try: seedance.py models" % model_id)


def warn_unsupported(caps, a):
    checks = [("seconds", a.seconds, caps.get("supported_durations")),
              ("res", a.res, caps.get("supported_resolutions")),
              ("aspect", a.aspect, caps.get("supported_aspect_ratios")),
              ("size", a.size, caps.get("supported_sizes"))]
    for name, val, allowed in checks:
        if val is not None and allowed and val not in allowed:
            print("warning: --%s %s is not listed for %s (listed: %s)" % (
                name, val, caps["id"], ", ".join(map(str, allowed))), file=sys.stderr)


def ref_part(src):
    mime = mimetypes.guess_type(src.split("?")[0])[0] or ""
    kind = mime.split("/")[0]
    if kind not in ("image", "video", "audio"):
        sys.exit("--ref %s: can't tell if it is an image, video or audio (by extension)" % src)
    if kind != "image" and not src.startswith("https://"):
        sys.exit("--ref %s: OpenRouter takes video and audio refs only as https:// links" % src)
    return kind, {"type": kind + "_url", kind + "_url": {"url": orr.data_url(src)}}


def build_body(a):
    prompt = a.prompt
    if a.prompt_file:
        with open(a.prompt_file) as f:
            prompt = f.read().strip()
    if not prompt:
        sys.exit("Give --prompt or --prompt-file")
    body = {"model": a.model, "prompt": prompt}
    for field, val in (("duration", a.seconds), ("resolution", a.res), ("aspect_ratio", a.aspect),
                       ("size", a.size), ("seed", a.seed)):
        if val is not None:
            body[field] = val
    if a.no_audio:
        body["generate_audio"] = False
    frames = []
    for path, frame_type in ((a.first, "first_frame"), (a.last, "last_frame")):
        if path:
            frames.append({"type": "image_url", "image_url": {"url": orr.data_url(path)}, "frame_type": frame_type})
    if frames:
        body["frame_images"] = frames
    labels, counts, refs = [], {}, []
    for src in a.ref or []:
        kind, part = ref_part(src)
        counts[kind] = counts.get(kind, 0) + 1
        labels.append("<%s %d> = %s" % (kind.capitalize(), counts[kind], src))
        refs.append(part)
    if refs:
        body["input_references"] = refs
        if frames:
            print("note: with --first/--last set, OpenRouter treats this as image-to-video;"
                  " --ref may be ignored", file=sys.stderr)
    if a.opt:
        params = {}
        for kv in a.opt:
            k, _, v = kv.partition("=")
            params[k] = json.loads(v) if v in ("true", "false") or v.lstrip("-").isdigit() else v
        body["provider"] = {"options": {a.provider: {"parameters": params}}}
    return body, labels


def guess_cost(caps, body):
    """Seedance bills video tokens ~ w*h*24fps*seconds/1024."""
    size = body.get("size")
    if not size:
        res = body.get("resolution", "720p")
        aspect = body.get("aspect_ratio", "16:9")
        short = int(res.rstrip("pK")) if res[:-1].isdigit() else 720
        w, h = (int(x) for x in aspect.split(":")) if ":" in aspect else (16, 9)
        long_side = round(short * max(w, h) / min(w, h))
        size = "%dx%d" % ((long_side, short) if w >= h else (short, long_side))
    w, h = (int(x) for x in size.split("x"))
    secs = body.get("duration", 5)
    sku = caps.get("pricing_skus", {})
    has_video = any(r.get("type") == "video_url" for r in body.get("input_references", []))
    rate = float(sku.get("video_tokens_with_video_input" if has_video else "video_tokens", 0) or 0)
    return w * h * 24 * secs / 1024 * rate


def redact(body):
    def short(v):
        return v[:40] + "...(%d chars)" % len(v) if isinstance(v, str) and v.startswith("data:") else v

    def walk(x):
        if isinstance(x, dict):
            return {k: walk(v) for k, v in x.items()}
        if isinstance(x, list):
            return [walk(v) for v in x]
        return short(x)
    return walk(body)


def numbered(path, i, count):
    if count == 1:
        return path
    root, ext = os.path.splitext(path)
    return "%s-%d%s" % (root, i, ext)


def submit(body):
    st, d = orr.request("POST", "/api/v1/videos", body, retries=2)
    if st not in (200, 201, 202) or not isinstance(d, dict) or "id" not in d:
        sys.exit("submit failed: %s %s" % (st, json.dumps(d) if not isinstance(d, str) else d))
    return d["id"]


def poll(job_id):
    st, d = orr.request("GET", "/api/v1/videos/" + job_id)
    if st != 200:
        return {"id": job_id, "status": "error", "error": "%s %s" % (st, d)}
    return d


def download(job, out):
    url = (job.get("unsigned_urls") or ["/api/v1/videos/%s/content?index=0" % job["id"]])[0]
    st, data = orr.request("GET", url, raw=True)
    if st != 200:
        sys.exit("download %s failed: %s" % (job["id"], st))
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "wb") as f:
        f.write(data)


def wait_all(jobs, every=15):
    """jobs: {job_id: out_path}. Polls until all are done; returns {job_id: final poll}."""
    start, final = time.time(), {}
    while len(final) < len(jobs):
        time.sleep(every)
        for jid in jobs:
            if jid in final:
                continue
            d = poll(jid)
            if d.get("status") in DONE:
                final[jid] = d
                print("  %s %s after %ds" % (os.path.basename(jobs[jid]), d["status"], time.time() - start),
                      file=sys.stderr)
        if len(final) < len(jobs):
            print("  ...%ds, %d/%d done" % (time.time() - start, len(final), len(jobs)), file=sys.stderr)
    return final


def write_sidecar(out, body, labels, job):
    with open(os.path.splitext(out)[0] + ".json", "w") as f:
        json.dump({"request": redact(body), "refs": labels, "job": job}, f, indent=1)


def do_gen(a):
    caps = model_caps(a.model)
    warn_unsupported(caps, a)
    body, labels = build_body(a)
    for line in labels:
        print(line, file=sys.stderr)
    each = guess_cost(caps, body)
    print("cost guess: ~$%.2f each, ~$%.2f total" % (each, each * a.count), file=sys.stderr)
    if a.dry_run:
        print(json.dumps(redact(body), indent=1))
        return
    jobs = {}
    for i in range(1, a.count + 1):
        out = numbered(a.out, i, a.count)
        jid = submit(body)
        jobs[jid] = out
        write_sidecar(out, body, labels, {"id": jid, "status": "pending"})
        print("submitted %s -> %s" % (jid, out), file=sys.stderr)
    if a.no_wait:
        print("check later: seedance.py status %s" % " ".join(jobs))
        return
    failed, spent = 0, 0.0
    for jid, d in wait_all(jobs).items():
        out = jobs[jid]
        write_sidecar(out, body, labels, d)
        if d.get("status") == "completed":
            download(d, out)
            spent += (d.get("usage") or {}).get("cost") or 0
            print(out)
        else:
            failed += 1
            print("%s %s: %s" % (out, d.get("status"), d.get("error", "no error given")), file=sys.stderr)
    print("spent $%.2f" % spent, file=sys.stderr)
    sys.exit(1 if failed else 0)


def do_status(a):
    for jid in a.ids:
        d = poll(jid)
        print("%s %s %s" % (jid, d.get("status"), d.get("error") or (d.get("usage") or {}).get("cost") or ""))


def do_fetch(a):
    d = poll(a.id)
    if d.get("status") != "completed":
        sys.exit("%s is %s" % (a.id, d.get("status")))
    download(d, a.out)
    print(a.out)


def do_shot(a):
    """An AI clip as a library shot (1080x1920 60 fps clip.mp4 + timeline.json), so plan cuts can use it."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'core'))
    import lib
    out_dir = lib.shot_dir(a.id)
    os.makedirs(out_dir, exist_ok=True)
    fit = "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,fps=60,setsar=1"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", a.mp4, "-vf", fit, "-an", "-c:v", "libx264",
                    "-crf", "16", "-pix_fmt", "yuv420p", lib.clip(a.id)], check=True)
    n = int(round(lib.duration(lib.clip(a.id)) * 60))
    t0 = time.time()
    with open(os.path.join(out_dir, "timeline.json"), "w") as f:
        json.dump({"shot": {"id": a.id, "source": os.path.abspath(a.mp4), "ai": True, "label": "AI clip"}, "startedAt": t0,
                   "frames": [["%05d.jpg" % i, t0 + i / 60] for i in range(n)], "events": []}, f)
    sfx = os.path.join(lib.LIB, "sfx", "ai", a.id + ".wav")
    os.makedirs(os.path.dirname(sfx), exist_ok=True)
    has_audio = subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", a.mp4, "-vn", "-ar", "48000", sfx]).returncode == 0
    print("shot %s: %d frames at 60 fps -> %s" % (a.id, n, lib.clip(a.id)))
    if has_audio:
        print('its sound: "sfx": "ai/%s"' % a.id)


def do_models(_):
    for m in orr.video_models():
        if "seedance" not in m["id"]:
            continue
        d = m.get("supported_durations") or [0]
        print("%s\n  %s-%ss  res %s  aspect %s  frames %s  audio %s  passthrough %s  $/token %s" % (
            m["id"], min(d), max(d), ",".join(m.get("supported_resolutions") or []),
            ",".join(m.get("supported_aspect_ratios") or []), ",".join(m.get("supported_frame_images") or []),
            m.get("generate_audio"), ",".join(m.get("allowed_passthrough_parameters") or []),
            (m.get("pricing_skus") or {}).get("video_tokens")))
    print("credits: $%.2f left" % orr.credits())


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("models")
    g = sub.add_parser("gen")
    g.add_argument("--prompt")
    g.add_argument("--prompt-file")
    g.add_argument("--out", required=True)
    g.add_argument("--model", default=DEFAULT_MODEL)
    g.add_argument("--seconds", type=int)
    g.add_argument("--res", help="480p, 720p, ...")
    g.add_argument("--aspect", help="9:16, 16:9, 1:1, 3:4, 4:3, 21:9")
    g.add_argument("--size", help="WxH, instead of --res + --aspect")
    g.add_argument("--seed", type=int)
    g.add_argument("--no-audio", action="store_true", help="silent video (Seedance makes sound by default)")
    g.add_argument("--first", help="image used as the exact first frame")
    g.add_argument("--last", help="image used as the exact last frame")
    g.add_argument("--ref", action="append", help="reference image/video/audio, repeatable")
    g.add_argument("--opt", action="append", help="provider passthrough key=value, e.g. watermark=false")
    g.add_argument("--provider", default="seed", help="provider slug for --opt")
    g.add_argument("--count", type=int, default=1)
    g.add_argument("--no-wait", action="store_true")
    g.add_argument("--dry-run", action="store_true")
    s = sub.add_parser("status")
    s.add_argument("ids", nargs="+")
    f = sub.add_parser("fetch")
    f.add_argument("id")
    f.add_argument("--out", required=True)
    sh = sub.add_parser("shot")
    sh.add_argument("mp4")
    sh.add_argument("id")
    a = p.parse_args()
    {"models": do_models, "gen": do_gen, "status": do_status, "fetch": do_fetch, "shot": do_shot}[a.cmd](a)


if __name__ == "__main__":
    main()
