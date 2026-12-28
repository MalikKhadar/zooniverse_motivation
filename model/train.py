"""Fine-tune a Zoobot encoder on the expert's labelled galaxies.

The galaxies the expert put in a class are the gold labels, and the only ones
used for scoring. Their neighbours (similar galaxies found by embedding
distance) can be added to training with --neighbours. Each takes the class of
its closest gold galaxy, so those labels are weaker.

Cross-validate one setting (scores every labelled image exactly once, always
with a model that never saw it):

    python train.py --data second_look_data --out results/nano-top2

Train the final model on all the images, once a setting is chosen:

    python train.py --data second_look_data --out results/final --final

Needs torch, torchvision, timm, scikit-learn, pandas and matplotlib.
"""
import argparse
import json
import math
import random
from pathlib import Path

import numpy as np
import pandas as pd
import timm
import torch
from PIL import Image
from sklearn.metrics import confusion_matrix
from sklearn.model_selection import StratifiedGroupKFold
from torch import nn
from torch.utils.data import DataLoader, Dataset
from torchvision.transforms import InterpolationMode, v2

# Same keys and order as src/config.js and the Zooniverse workflow's answers.
CLASSES = ["onearm", "twoarm", "ring", "shell", "stream", "lens"]
SIZE = 224
SAME_FIELD_ARCSEC = 30


def parse_args():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data", type=Path, required=True, help="folder holding manifest.csv and the images")
    p.add_argument("--out", type=Path, required=True, help="folder for results")
    p.add_argument("--encoder", default="convnext_nano", help="convnext_nano, _tiny, _small or _base")
    p.add_argument("--input", choices=["color", "minmask"], default="color")
    p.add_argument("--neighbours", type=float, default=0, metavar="WEIGHT",
                   help="add the neighbours to training, each counting this much next to a gold image (0-1)")
    p.add_argument("--unfreeze", type=int, default=2,
                   help="how many of the encoder's 5 blocks to train, from the top; 0 trains only the new classifier")
    p.add_argument("--epochs", type=int, default=40)
    p.add_argument("--batch-size", type=int, default=32)
    p.add_argument("--lr", type=float, default=1e-3, help="learning rate of the new classifier")
    p.add_argument("--encoder-lr", type=float, default=1e-4, help="learning rate of the encoder's top block")
    p.add_argument("--layer-decay", type=float, default=0.5, help="each lower block learns this much slower")
    p.add_argument("--weight-decay", type=float, default=0.05)
    p.add_argument("--dropout", type=float, default=0.5)
    p.add_argument("--folds", type=int, default=5)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--drop", nargs="*", default=[], choices=CLASSES, help="classes to leave out")
    p.add_argument("--train-fraction", type=float, default=1.0,
                   help="share of the training images to use, for deliberately weaker models")
    p.add_argument("--final", action="store_true", help="train on every image and save the model; no scores")
    p.add_argument("--smoke", action="store_true", help="one quick epoch, to check that everything runs")
    p.add_argument("--workers", type=int, default=2)
    return p.parse_args()


def same_field_groups(df):
    """Galaxies close enough on the sky to appear in each other's images share a
    group, so they are never split between training and test."""
    ra, dec = np.radians(df.ra.to_numpy()), np.radians(df.dec.to_numpy())
    group = np.arange(len(df))
    for i in range(len(df)):
        half = np.sin((dec - dec[i]) / 2) ** 2 + np.cos(dec) * np.cos(dec[i]) * np.sin((ra - ra[i]) / 2) ** 2
        arcsec = np.degrees(2 * np.arcsin(np.sqrt(half))) * 3600
        for j in np.flatnonzero(arcsec < SAME_FIELD_ARCSEC):
            group[group == group[j]] = group[i]
    return group


class Galaxies(Dataset):
    def __init__(self, data, df, column, transform):
        self.images = [Image.open(data / path).convert("RGB") for path in df[column]]
        self.targets = df.target.tolist()
        self.weights = df.weight.tolist()
        self.transform = transform

    def __len__(self):
        return len(self.images)

    def __getitem__(self, i):
        return self.transform(self.images[i]), self.targets[i], self.weights[i]


# Zoobot was trained on plain 0-1 pixels, so there is no ImageNet normalisation.
# The whole cutout is kept, because streams and shells can reach its edges.
TO_INPUT = [v2.PILToTensor(), v2.Resize((SIZE, SIZE), antialias=True), v2.ToDtype(torch.float32, scale=True)]
EVAL = v2.Compose(TO_INPUT)
TRAIN = v2.Compose([
    v2.RandomHorizontalFlip(),
    v2.RandomAffine(degrees=180, translate=(0.05, 0.05), scale=(0.9, 1.2), interpolation=InterpolationMode.BILINEAR),
    *TO_INPUT,
    v2.ColorJitter(brightness=0.15, contrast=0.15),
])


class Classifier(nn.Module):
    def __init__(self, encoder, classes, dropout):
        super().__init__()
        self.encoder = timm.create_model(f"hf_hub:mwalmsley/zoobot-encoder-{encoder}", pretrained=True, num_classes=0)
        self.head = nn.Sequential(nn.Dropout(dropout), nn.Linear(self.encoder.num_features, classes))

    def forward(self, x):
        return self.head(self.encoder(x))


def parameter_groups(model, args):
    """The new classifier, then each trainable encoder block at a lower rate."""
    blocks = [model.encoder.stem, *model.encoder.stages]
    for parameter in model.encoder.parameters():
        parameter.requires_grad = False
    groups = [{"params": list(model.head.parameters()), "lr": args.lr}]
    for depth, block in enumerate(reversed(blocks)):
        if depth >= args.unfreeze:
            break
        parameters = list(block.parameters())
        if depth == 0:  # the normalisation after the last block
            parameters += list(model.encoder.head.parameters()) + list(model.encoder.norm_pre.parameters())
        for parameter in parameters:
            parameter.requires_grad = True
        groups.append({"params": parameters, "lr": args.encoder_lr * args.layer_decay ** depth})
    return groups


def train(df, args, device, seed):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if args.train_fraction < 1:
        df = df.groupby(["target", "survey", "tier"]).sample(frac=args.train_fraction, random_state=seed)

    model = Classifier(args.encoder, len(args.classes), args.dropout).to(device)
    loader = DataLoader(Galaxies(args.data, df, args.column, TRAIN), batch_size=args.batch_size,
                        shuffle=True, num_workers=args.workers, pin_memory=device.type == "cuda")
    # Every class counts equally in total, however many images it has.
    amount = np.bincount(df.target, weights=df.weight, minlength=len(args.classes))
    class_weights = torch.tensor(df.weight.sum() / (len(args.classes) * amount), dtype=torch.float32, device=device)
    loss_fn = nn.CrossEntropyLoss(reduction="none", label_smoothing=0.1)
    optimizer = torch.optim.AdamW(parameter_groups(model, args), weight_decay=args.weight_decay)
    steps, warmup = args.epochs * len(loader), 2 * len(loader)

    def rate(step):
        if step < warmup:
            return (step + 1) / warmup
        return 0.5 * (1 + math.cos(math.pi * (step - warmup) / max(1, steps - warmup)))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, rate)
    use_amp = device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)
    for epoch in range(args.epochs):
        model.train()
        total = 0.0
        for x, y, weight in loader:
            x, y = x.to(device), y.to(device)
            weight = weight.to(device, torch.float32) * class_weights[y]
            with torch.autocast(device.type, dtype=torch.float16, enabled=use_amp):
                loss = (loss_fn(model(x), y) * weight).sum() / weight.sum()
            optimizer.zero_grad()
            scaler.scale(loss).backward()
            scaler.step(optimizer)
            scaler.update()
            scheduler.step()
            total += loss.item() * len(y)
        if epoch == 0 or (epoch + 1) % 10 == 0:
            print(f"  epoch {epoch + 1:3d}  training loss {total / len(df):.3f}", flush=True)
    # The number of epochs is fixed. Stopping at the best test score would flatter the result.
    return model


@torch.no_grad()
def predict(model, df, args, device):
    """Class probabilities, averaged over the 8 rotations and flips."""
    model.eval()
    out = []
    for x, _, _ in DataLoader(Galaxies(args.data, df, args.column, EVAL), batch_size=args.batch_size):
        x = x.to(device)
        views = [torch.rot90(v, k, (2, 3)) for v in (x, x.flip(3)) for k in range(4)]
        out.append(torch.stack([model(v).softmax(1) for v in views]).mean(0).cpu())
    return torch.cat(out).numpy()


def balanced_accuracy(truth, guess, n):
    """Mean of the per-class accuracies, so big classes don't dominate."""
    return float(np.mean([(guess[truth == c] == c).mean() for c in range(n) if (truth == c).any()]))


def allowed_neighbours(neighbours, test):
    """Neighbours that give nothing away about the test images. One matched to a
    test image got its class from that image and looks like it, so it's left out,
    as is one close enough on the sky to share its field."""
    held_out = set(test.name)
    matched = neighbours.sources.map(lambda names: not held_out.isdisjoint(names.split(";")))
    return neighbours[~matched & ~neighbours.group.isin(test.group)]


def score(df, args):
    n, truth, guess = len(args.classes), df.target.to_numpy(), df.guess.to_numpy()
    rng = np.random.default_rng(0)
    resampled = []
    for _ in range(2000):
        pick = rng.integers(0, len(df), len(df))
        resampled.append(balanced_accuracy(truth[pick], guess[pick], n))
    result = {
        "images": len(df),
        "balanced_accuracy": balanced_accuracy(truth, guess, n),
        "balanced_accuracy_95ci": [float(q) for q in np.percentile(resampled, [2.5, 97.5])],
        "chance": 1 / n,
        "accuracy": float((truth == guess).mean()),
        "per_class": {
            name: {"images": int((truth == c).sum()),
                   "found": float((guess[truth == c] == c).mean()),
                   "right_when_predicted": float((truth[guess == c] == c).mean()) if (guess == c).any() else None}
            for c, name in enumerate(args.classes)
        },
        "per_survey": {survey: {"images": len(part), "balanced_accuracy":
                                balanced_accuracy(part.target.to_numpy(), part.guess.to_numpy(), n)}
                       for survey, part in df.groupby("survey")},
        "confusion": confusion_matrix(truth, guess, labels=range(n)).tolist(),
    }
    if "lens" in args.classes:
        # Every lens is from Euclid, so "lens" on a DESI image is always wrong here.
        result["desi_called_lens"] = int(((df.survey == "desi") & (guess == args.classes.index("lens"))).sum())
    return result


def plot_confusion(result, args):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    counts = np.array(result["confusion"])
    share = counts / counts.sum(1, keepdims=True)
    fig, ax = plt.subplots(figsize=(6, 5.5))
    ax.imshow(share, cmap="Blues", vmin=0, vmax=1)
    for i, j in np.ndindex(*counts.shape):
        ax.text(j, i, counts[i, j], ha="center", va="center", color="white" if share[i, j] > 0.5 else "black")
    ax.set_xticks(range(len(args.classes)), args.classes)
    ax.set_yticks(range(len(args.classes)), args.classes)
    ax.set_xlabel("Model's class")
    ax.set_ylabel("Expert's class")
    ax.set_title(f"Balanced accuracy {result['balanced_accuracy']:.0%} (chance {result['chance']:.0%})")
    fig.tight_layout()
    fig.savefig(args.out / "confusion.png", dpi=150)


def main():
    args = parse_args()
    if args.smoke:
        args.epochs, args.folds = 1, 2
    args.classes = [c for c in CLASSES if c not in args.drop]
    args.column = {"color": "image", "minmask": "minmask"}[args.input]
    args.out.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print("device:", torch.cuda.get_device_name() if device.type == "cuda" else "CPU (slow)")

    df = pd.read_csv(args.data / "manifest.csv")
    df = df[df.label.isin(args.classes)].reset_index(drop=True)
    df["target"] = df.label.map(args.classes.index)
    df["group"] = same_field_groups(df)
    df["weight"] = np.where(df.tier == "gold", 1.0, args.neighbours)
    neighbours = df[(df.tier == "neighbour") & (df.weight > 0)]
    df = df[df.tier == "gold"].reset_index(drop=True)
    settings = {k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()}
    (args.out / "settings.json").write_text(json.dumps(settings, indent=2))

    if args.final:
        model = train(pd.concat([df, neighbours]), args, device, args.seed)
        torch.save({"model": model.state_dict(), "settings": settings}, args.out / "model.pt")
        print("saved", args.out / "model.pt")
        return

    folds = StratifiedGroupKFold(args.folds, shuffle=True, random_state=args.seed)
    probabilities = np.zeros((len(df), len(args.classes)))
    df["fold"] = -1
    for fold, (fit, test) in enumerate(folds.split(df, df.label + df.survey, df.group)):
        extra = allowed_neighbours(neighbours, df.iloc[test])
        print(f"fold {fold + 1}/{args.folds}: {len(fit)} gold and {len(extra)} neighbours for training, {len(test)} gold for testing")
        model = train(pd.concat([df.iloc[fit], extra]), args, device, args.seed + fold)
        probabilities[test] = predict(model, df.iloc[test], args, device)
        df.loc[test, "fold"] = fold

    df["guess"] = probabilities.argmax(1)
    result = score(df, args)
    df["ai_label"] = [args.classes[g] for g in df.guess]
    for c, name in enumerate(args.classes):
        df[f"p_{name}"] = probabilities[:, c].round(4)
    df.drop(columns=["target", "guess", "group", "weight", "tier", "sources", "distance"]).to_csv(args.out / "predictions.csv", index=False)
    (args.out / "metrics.json").write_text(json.dumps(result, indent=2))
    plot_confusion(result, args)

    low, high = result["balanced_accuracy_95ci"]
    print(f"\nbalanced accuracy {result['balanced_accuracy']:.1%} (95% CI {low:.1%}-{high:.1%}, chance {result['chance']:.1%})")
    for name, row in result["per_class"].items():
        print(f"  {name:8s} found {row['found']:.0%} of {row['images']}")
    for survey, row in result["per_survey"].items():
        print(f"  {survey:8s} balanced accuracy {row['balanced_accuracy']:.1%}")


if __name__ == "__main__":
    main()
