"""Measure local label crops against the settled screenshot."""
import json
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageStat


def measure(directory, specification):
    width, height = specification["viewport"]
    with Image.open(directory / "settled.png") as screenshot:
        settled = screenshot.convert("RGB")
    for frame in specification["frames"]:
        with Image.open(directory / frame["fileName"]) as screenshot:
            image = screenshot.convert("RGB")
        sx, sy = image.width / width, image.height / height
        if abs(sx - sy) > .01 or settled.size != (width, height):
            yield None
            continue
        reference = settled.resize(image.size, Image.Resampling.LANCZOS)
        scores = {}
        for label, (x, y, w, h) in specification["boxes"].items():
            box = (round((x+2)*sx), round((y+2)*sy),
                   round((x+w-2)*sx), round((y+h-2)*sy))
            if not (0 <= box[0] < box[2] <= image.width and
                    0 <= box[1] < box[3] <= image.height):
                continue
            difference = ImageChops.difference(image.crop(box), reference.crop(box))
            scores[label] = round(sum(ImageStat.Stat(difference).mean) / 3, 2)
        yield scores


print(json.dumps(list(measure(Path(sys.argv[1]), json.load(sys.stdin)))))
