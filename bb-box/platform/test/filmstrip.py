"""Turns a folder that load-filmstrip.ts wrote into a contact sheet (sheet.png), a GIF (load.gif)
and a video (load.mp4): the frames that differ from the one before, each with its time since the
navigation or click. Needs Pillow and ffmpeg. Not a test.

    python3 test/filmstrip.py <folder> [--max 30] [--width 360]
"""
import json, os, subprocess, sys
from PIL import Image, ImageChops, ImageDraw, ImageStat

folder = sys.argv[1]
argv = sys.argv[2:]
def opt(name, default):
    return type(default)(argv[argv.index(name) + 1]) if name in argv else default
most = opt("--max", 30)
width = opt("--width", 360)
meta = json.load(open(os.path.join(folder, "frames.json")))
start = meta["start"]
frames = [f for f in meta["frames"] if f["at"] >= start - 50]
if not frames:
    frames = meta["frames"]
def small(f):
    return Image.open(os.path.join(folder, f["file"])).convert("L").resize((120, 75))
def lum(img):
    return ImageStat.Stat(img).mean[0]
smalls = [small(f) for f in frames]
diffs = [255.0] + [ImageStat.Stat(ImageChops.difference(a, b)).mean[0] for a, b in zip(smalls, smalls[1:])]
threshold = 0.4
while True:
    keep, last = [], None
    for i, f in enumerate(frames):
        if last is None or ImageStat.Stat(ImageChops.difference(smalls[i], smalls[last])).mean[0] > threshold:
            keep.append(i); last = i
    if len(keep) <= most:
        break
    threshold *= 1.5
if keep[-1] != len(frames) - 1:
    keep.append(len(frames) - 1)
timeline = [{"ms": frames[i]["at"] - start, "lum": round(lum(smalls[i]), 1), "diff": round(diffs[i], 1)} for i in keep]
json.dump(timeline, open(os.path.join(folder, "timeline.json"), "w"))
first = Image.open(os.path.join(folder, frames[0]["file"]))
height = round(first.height * width / first.width)
cols = 5
rows = (len(keep) + cols - 1) // cols
pad, label = 6, 18
sheet = Image.new("RGB", (cols * (width + pad) + pad, rows * (height + label + pad) + pad + 22), (128, 128, 128))
draw = ImageDraw.Draw(sheet)
title = f'{meta["scene"]} {meta["scheme"]}{" slow" if meta["slow"] else ""}: frames that changed, ms since start'
draw.text((pad, 5), title, fill=(255, 255, 255))
for n, i in enumerate(keep):
    x = pad + (n % cols) * (width + pad)
    y = 22 + pad + (n // cols) * (height + label + pad)
    img = Image.open(os.path.join(folder, frames[i]["file"])).convert("RGB").resize((width, height))
    sheet.paste(img, (x, y + label))
    draw.text((x, y + 3), f'+{frames[i]["at"] - start} ms', fill=(255, 255, 255))
sheet.save(os.path.join(folder, "sheet.png"))
# The GIF and the video: every frame, each held until the next (a slow motion GIF: 2x).
gif = [Image.open(os.path.join(folder, frames[i]["file"])).convert("RGB").resize((720, round(720 * first.height / first.width))) for i in keep]
durations = [max(20, (frames[keep[k + 1]]["at"] - frames[i]["at"]) * 2) if k + 1 < len(keep) else 1500 for k, i in enumerate(keep)]
gif[0].save(os.path.join(folder, "load.gif"), save_all=True, append_images=gif[1:], duration=durations, loop=0)
with open(os.path.join(folder, "concat.txt"), "w") as out:
    for k, f in enumerate(frames):
        nxt = frames[k + 1]["at"] if k + 1 < len(frames) else f["at"] + 500
        out.write(f"file '{f['file']}'\nduration {max(0.001, (nxt - f['at']) / 1000):.3f}\n")
    out.write(f"file '{frames[-1]['file']}'\n")
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-i", "concat.txt", "-vf", "scale=1440:-2,format=yuv420p", "-r", "60", "load.mp4"], cwd=folder, check=False)
print(meta["scene"], meta["scheme"], " ".join(f'{t["ms"]}:{t["lum"]}' for t in timeline))
