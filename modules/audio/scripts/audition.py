#!/usr/bin/env python3
"""Build an audition page for a folder of takes, so a human picks by ear (the agent can't listen).

    audition.py /tmp/sfx-work                 # writes /tmp/sfx-work/audition.html, prints the path
    open /tmp/sfx-work/audition.html          # tick takes, "Copy picks" -> JSON on the clipboard

Takes group by name: coin-1.wav, coin-2.wav -> "coin". WAV takes show peak/RMS/warnings.
"""
import html
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import process  # noqa: E402

AUDIO = (".wav", ".mp3", ".ogg", ".m4a")


def stats(path):
    if not path.endswith(".wav"):
        return ""
    try:
        chans, rate = process.load(path)
    except Exception as e:  # odd WAVs still get a player
        return "unreadable: %s" % e
    p = process.peak(chans)
    clipped = sum(1 for x in process.envelope(chans) if x >= 32700)
    note = "%.2fs · peak %.1f · rms %.1f dBFS" % (len(chans[0]) / rate, process.db(p), process.db(process.rms(chans)))
    if process.db(p) < -30:
        note += " · NEAR-SILENT"
    if clipped:
        note += " · CLIPPED"
    return note


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = sys.argv[1]
    groups = {}
    for name in sorted(os.listdir(root)):
        if name.endswith(AUDIO) and ".final." not in name:
            base = re.sub(r"-\d+$", "", os.path.splitext(name)[0])
            groups.setdefault(base, []).append(name)
    rows = []
    for base, files in groups.items():
        cells = "".join(
            '<label><input type="checkbox" data-group="%s" value="%s"> %s <small>%s</small><br>'
            '<audio controls preload="none" src="%s"></audio></label>'
            % (html.escape(base), html.escape(f), html.escape(f), html.escape(stats(os.path.join(root, f))), html.escape(f))
            for f in files)
        rows.append("<section><h3>%s</h3>%s</section>" % (html.escape(base), cells))
    page = """<!doctype html><meta charset="utf-8"><title>Audition</title>
<style>body{font:14px system-ui;margin:24px;max-width:900px}section{border-bottom:1px solid #ddd;padding:8px 0}
label{display:inline-block;margin:6px 16px 6px 0}audio{height:32px;width:260px}small{color:#777}
button{position:sticky;top:8px;font-size:15px;padding:8px 14px}</style>
<button onclick="copyPicks()">Copy picks</button> <span id="msg"></span>
%s
<script>
function copyPicks(){const p={};document.querySelectorAll('input:checked').forEach(i=>(p[i.dataset.group]??=[]).push(i.value));
const t=JSON.stringify(p,null,2);navigator.clipboard.writeText(t).then(()=>msg.textContent='copied',()=>{msg.textContent='';prompt('Picks',t)});}
</script>""" % "\n".join(rows)
    out = os.path.join(root, "audition.html")
    with open(out, "w") as f:
        f.write(page)
    print(out)
    print(json.dumps({k: len(v) for k, v in groups.items()}))


if __name__ == "__main__":
    main()
