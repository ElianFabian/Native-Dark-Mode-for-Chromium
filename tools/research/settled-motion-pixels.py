"""Locate the marker and read the nearby test paint in local filmstrips."""
import json
import sys
from pathlib import Path

from PIL import Image


data = json.load(sys.stdin)
probe = data["probe"]
for frame in data["frames"]:
    with Image.open(Path(sys.argv[1]) / frame["file"]) as source:
        image = source.convert("RGB")
    sx, sy = image.width / probe["viewport"][0], image.height / probe["viewport"][1]
    points = []
    if probe["axis"] == "y":
        x = round((probe["locator"][0] + 12) * sx)
        line = ((x, y) for y in range(image.height))
    else:
        y = round((probe["locator"][1] + 12) * sy)
        line = ((x, y) for x in range(image.width))
    for x, y in line:
        r, g, b = image.getpixel((x, y))
        if r > 165 and g < 95 and b > 165:
            points.append((x, y))
    axis = 0 if probe["axis"] == "x" else 1
    scale = sx if axis == 0 else sy
    if len(points) < 3 or len(points) > round(24 * scale) + 3:
        continue
    center = sum(point[axis] for point in points) / len(points)
    delta = center / scale - (probe["locator"][axis] + 11.5)
    frame["delta"] = round(delta, 2)
    x, y = probe["sample"]
    x = round((x + (delta if axis == 0 else 0)) * sx)
    y = round((y + (delta if axis == 1 else 0)) * sy)
    if 0 <= x < image.width and 0 <= y < image.height:
        frame["pixel"] = list(image.getpixel((x, y)))
print(json.dumps(data["frames"]))
