"""Pose tracking for motion takes (doc 20, C5): one video in, COCO-17 keypoints per frame out.

Runs in Mosim's research venv with `-I` (rtmlib + onnxruntime + opencv, Apache-2.0 models).
Usage: python -I track.py <video> <out.json> [mode]
"""

import json
import os
import sys

NAMES = [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle",
]


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: track.py <video> <out.json> [lightweight|balanced|performance]", file=sys.stderr)
        return 2
    video, out = sys.argv[1], sys.argv[2]
    mode = sys.argv[3] if len(sys.argv) > 3 else "balanced"
    try:
        import cv2
        from rtmlib import Body
    except ImportError as e:
        print(f"missing {e.name}: pip install rtmlib onnxruntime opencv-python-headless", file=sys.stderr)
        return 3
    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        print(f"can't open {video}", file=sys.stderr)
        return 1
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    body = Body(mode=mode, backend="onnxruntime", device="cpu")
    frames = []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        keypoints, scores = body(frame)
        if len(keypoints) == 0:
            frames.append({"points": {}})
            continue

        # The biggest person is the character.
        def span(k):
            xs = [p[0] for p in keypoints[k]]
            ys = [p[1] for p in keypoints[k]]
            return (max(xs) - min(xs)) * (max(ys) - min(ys))

        best = max(range(len(keypoints)), key=span)
        points = {
            name: [float(p[0]), float(p[1]), float(s)]
            for name, p, s in zip(NAMES, keypoints[best], scores[best])
        }
        frames.append({"points": points})
    cap.release()
    with open(out, "w", encoding="utf-8") as f:
        json.dump(
            {"fps": fps, "width": width, "height": height, "frames": frames,
             "source": os.path.basename(video)},
            f,
        )
    print(json.dumps({"frames": len(frames), "fps": fps}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
