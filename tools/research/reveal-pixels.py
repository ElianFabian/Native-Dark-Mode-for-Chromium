"""Read tile pixels at the independently located row of a Chromium filmstrip."""
import json
import re
import statistics
import sys
from pathlib import Path

from PIL import Image


def rgb(css):
    return tuple(map(int, re.fullmatch(r"rgb\((\d+), (\d+), (\d+)\)", css).groups()))


def near(a, b):
    return max(abs(x-y) for x, y in zip(a, b)) <= 12


def measure(image, target, original, settled):
    sx = image.width / target["viewport"][0]
    sy = image.height / target["viewport"][1]
    if abs(sx-sy) > .01:
        raise ValueError("Unexpected filmstrip aspect ratio")
    locator = round(14*sx)
    ys = []
    for y in range(image.height):
        r, g, b = image.getpixel((locator, y))
        if r > 175 and g < 95 and b > 175:
            ys.append(y)
    if len(ys) < 3:
        return {"state":"unlocated"}
    if ys[-1]-ys[0]+1 > round(target["height"]*sy)+3 or len(ys) < ys[-1]-ys[0]-1:
        raise ValueError("Ambiguous tile locator")
    # Sample well inside the tile at three distinct horizontal points and rows.
    xs = [round((target["x"]+target["width"]*f)*sx) for f in (.25,.5,.75)]
    rows = [ys[round((len(ys)-1)*f)] for f in (.3,.5,.7)]
    samples = [image.getpixel((x,y)) for x in xs for y in rows]
    color = tuple(int(statistics.median(c)) for c in zip(*samples))
    if not all(near(c,color) for c in samples):
        state = "mixed"
    elif near(color,settled):
        state = "settled"
    elif near(color,original):
        state = "previous"
    else:
        state = "other"
    return {"state":state,"rgb":color,"locatorRows":[ys[0],ys[-1]],"size":image.size}


if __name__ == "__main__":
    data = json.load(sys.stdin)
    for frame in data["frames"]:
        with Image.open(Path(sys.argv[1])/frame["file"]) as screenshot:
            frame.update(measure(screenshot.convert("RGB"),data["target"],rgb(data["original"]),rgb(data["settled"])))
    print(json.dumps(data["frames"]))
