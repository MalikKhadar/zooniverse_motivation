"""Build the demo subjects and class silhouettes from a folder of cutouts.

Each image is named <class><number>.jpg (e.g. ring3.jpg). One clear image per
class becomes that class's silhouette in assets/classes/; the rest become
subjects, each with an invented AI prediction and saliency map, listed in
src/demo-data.js. All the images double as the "training set" the
nearest-neighbour examples are drawn from.

The predictions and saliency maps are made up. They only exist so the
interface can be tried before a real model is available. Some predictions are
deliberately wrong so that rejecting the AI is a sensible choice.

    python3 scripts/make_demo_subjects.py path/to/malik_demo
"""
import argparse
import json
import random
import re
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from silhouette import silhouette  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_IMAGES = ROOT / "demo" / "morphology"
OUT_ICONS = ROOT / "assets" / "classes"
OUT_JS = ROOT / "src" / "demo-data.js"
MODEL = "demo-tidal-cnn (fake predictions)"

# The classes in src/config.js, in the same order.
CLASSES = ["onearm", "twoarm", "ring", "shell", "stream", "lens"]

# The demo images predate the expert's decision to count long tails as streams,
# so longtail images are renumbered after the streams (longtail1 -> stream6).
MERGED_INTO = {"longtail": "stream"}

# Wrong guesses are drawn from the class the model most plausibly confuses.
CONFUSED_WITH = {
    "onearm": "stream",
    "twoarm": "onearm",
    "ring": "shell",
    "shell": "ring",
    "stream": "onearm",
}

# The clearest example of each class, masked out to make its silhouette. These
# are left out of the subjects so no subject matches its own icon, but can
# still appear as training examples. There are no demo images of lenses, so the
# lens icon (assets/classes/lens.svg) is drawn by hand.
SILHOUETTE_FROM = {
    "onearm": "onearm3",
    "twoarm": "twoarm2",
    "ring": "ring7",
    "shell": "shell4",
    "stream": "stream5",
}

# Training examples shown per class: the most similar galaxies of that class.
NEIGHBOURS_PER_CLASS = 3

# Images used only as training examples, not as subjects.
EXAMPLE_ONLY = {"stream11"}

# Which demo images get a wrong AI answer.
WRONG = {"onearm2", "ring4", "shell2", "stream2", "stream8"}

NAME = re.compile(r"^([a-z]+?)(\d+)\.jpe?g$", re.IGNORECASE)


def blur(array, radius):
    image = Image.fromarray(np.uint8(np.clip(array, 0, 1) * 255))
    return np.asarray(image.filter(ImageFilter.GaussianBlur(radius)), dtype=float) / 255


def saliency(path, focus_on_core):
    """A plausible-looking attention map: faint outer structure, or the core."""
    gray = np.asarray(Image.open(path).convert("L"), dtype=float) / 255
    h, w = gray.shape
    yy, xx = np.mgrid[0:h, 0:w]
    # Cutouts are centred on the target, so look for its core near the middle
    # rather than at a bright foreground star.
    centred = np.exp(-(np.hypot(yy - h / 2, xx - w / 2) / (0.2 * max(h, w))) ** 2)
    cy, cx = np.unravel_index(np.argmax(blur(gray, max(h, w) / 30) * centred), gray.shape)
    r = np.hypot(yy - cy, xx - cx) / max(h, w)

    if focus_on_core:
        weights = np.exp(-(r / 0.12) ** 2) * blur(gray, 2)
    else:
        stretched = np.log1p(30 * gray) / np.log1p(30)
        structure = np.clip(blur(stretched, 1.5) - blur(stretched, max(h, w) / 12), 0, None)
        weights = structure * np.clip((r - 0.08) / 0.1, 0, 1) * np.exp(-(r / 0.45) ** 2)
        weights = blur(weights / max(weights.max(), 1e-6), max(h, w) / 40)

    w_norm = np.clip(weights / max(weights.max(), 1e-6), 0, 1)
    rgba = np.stack([
        np.clip(1.5 * w_norm, 0, 1),
        np.clip(1.5 * w_norm - 0.5, 0, 1),
        np.clip(0.6 - np.abs(w_norm - 0.3) * 2, 0, 1) * 0.6,
        np.clip(w_norm * 1.1, 0, 1) ** 0.8,
    ], axis=-1)
    return Image.fromarray(np.uint8(rgba * 255), mode="RGBA")


def appearance(path):
    """A crude stand-in for a model's feature vector: the image shrunk to
    32x32, brightness-stretched and normalised, in all 8 rotations and flips
    so similarity doesn't depend on orientation."""
    gray = np.asarray(Image.open(path).convert("L").resize((32, 32), Image.LANCZOS), dtype=float) / 255
    gray = np.log1p(30 * gray)
    variants = []
    for k in range(4):
        for flip in (False, True):
            v = np.rot90(gray, k)
            v = np.fliplr(v) if flip else v
            v = v.ravel() - v.mean()
            variants.append(v / (np.linalg.norm(v) or 1))
    return np.array(variants)


def similarity(a, b):
    """Best match over orientations (cosine similarity)."""
    return float((a @ b[0]).max())


def probabilities(label, runner_up, confidence, rng):
    rest = [c for c in CLASSES if c not in (label, runner_up)]
    second = round((1 - confidence) * rng.uniform(0.55, 0.8), 2)
    remaining = 1 - confidence - second
    shares = np.array([rng.random() for _ in rest])
    shares = shares / shares.sum() * remaining
    probs = {label: confidence, runner_up: second}
    probs.update({c: round(float(s), 2) for c, s in zip(rest, shares)})
    return dict(sorted(probs.items(), key=lambda kv: -kv[1]))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="folder of <class><number>.jpg images")
    args = parser.parse_args(argv)

    images = {}
    for path in sorted(args.source.iterdir()):
        match = NAME.match(path.name)
        if match and match.group(1).lower() in CLASSES:
            images[path.stem.lower()] = (path, match.group(1).lower())
    for old, new in MERGED_INTO.items():
        number = sum(cls == new for _, cls in images.values())
        for path in sorted(args.source.glob(f"{old}*.jp*g")):
            number += 1
            images[f"{new}{number}"] = (path, new)

    if OUT_IMAGES.exists():
        shutil.rmtree(OUT_IMAGES)
    OUT_IMAGES.mkdir(parents=True)
    for stem, (path, _) in images.items():
        shutil.copyfile(path, OUT_IMAGES / f"{stem}.jpg")
    training = {c: [stem for stem, (_, cls) in images.items() if cls == c] for c in CLASSES}
    looks = {stem: appearance(path) for stem, (path, _) in images.items()}

    OUT_ICONS.mkdir(parents=True, exist_ok=True)
    for cls, stem in SILHOUETTE_FROM.items():
        silhouette(images.pop(stem)[0]).save(OUT_ICONS / f"{cls}.png", optimize=True)
    for stem in EXAMPLE_ONLY:
        images.pop(stem, None)

    rng = random.Random(7)
    subjects = []
    for stem, (path, true_class) in images.items():
        wrong = stem in WRONG
        label = CONFUSED_WITH[true_class] if wrong else true_class
        runner_up = true_class if wrong else CONFUSED_WITH[true_class]
        confidence = round(rng.uniform(0.42, 0.6) if wrong else rng.uniform(0.62, 0.94), 2)

        saliency(path, focus_on_core=wrong).save(OUT_IMAGES / f"{stem}-saliency.png", optimize=True)

        # A real model would return the training galaxies nearest this one in
        # its feature space; here "nearest" is by crude image similarity.
        examples = []
        for cls in CLASSES:
            pool = [s for s in training[cls] if s != stem]
            pool.sort(key=lambda s: similarity(looks[stem], looks[s]), reverse=True)
            for s in pool[:NEIGHBOURS_PER_CLASS]:
                examples.append({"url": f"demo/morphology/{s}.jpg", "label": cls})

        subjects.append({
            "id": f"demo-{stem}",
            "locations": [
                {"image/jpeg": f"demo/morphology/{stem}.jpg"},
                {"image/png": f"demo/morphology/{stem}-saliency.png"},
            ],
            "metadata": {
                "#ai_label": label,
                "#ai_confidence": str(confidence),
                "#ai_probabilities": json.dumps(probabilities(label, runner_up, confidence, rng)),
                "#ai_saliency": "1",
                "#ai_examples": json.dumps(examples),
                "#ai_model": MODEL,
                "#demo_true_label": true_class,
            },
        })

    rng.shuffle(subjects)
    OUT_JS.write_text(
        "// Generated by scripts/make_demo_subjects.py. Do not edit by hand.\n"
        "// The AI predictions are made up for the demo.\n"
        f"export const DEMO_SUBJECTS = {json.dumps(subjects, indent=2)};\n",
        encoding="utf-8",
    )
    wrong_count = sum(s["id"].removeprefix("demo-") in WRONG for s in subjects)
    print(f"{len(subjects)} subjects ({wrong_count} with a wrong AI answer) -> {OUT_JS.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
