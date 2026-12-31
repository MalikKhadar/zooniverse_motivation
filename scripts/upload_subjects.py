"""Upload the galaxies to Zooniverse, and make the AI's answers ready for the study server.

    python3 scripts/upload_subjects.py FOLDER                 # only checks the folder
    python3 scripts/upload_subjects.py FOLDER --project 123 --workflow 456 --gold-workflow 789

FOLDER is made by model/explain_colab.ipynb. It holds the images and two manifests.
Image columns are paths inside it.

Zooniverse gets only the galaxies. The AI's answers go in FOLDER/answers/MODEL, one
JSON file and one heat map per galaxy, to be copied to the study server (see
server/README.md). For a new model version, run this again: the galaxies are
already there, so it only makes the answers.

manifest.csv: the galaxies shown with the AI, one per row
    id, name, ra, dec
    base_image, minmask_image, heatmap_image
    model                  which model made the prediction
    prediction             the class it chose
    confidence_<class>     its confidence in each class, 0 to 1
    factuals               JSON list: IDs of the most similar galaxies of the predicted class
    counterfactuals        JSON object: the same for every other class, {"ring": [IDs], ...}

gold_manifest.csv: the expert-labelled galaxies
    id, name, base_image, minmask_image, ra, dec
    They have no expert label here, because anyone can read what is on Zooniverse.
    The AI's similar examples are shown from their images on Zooniverse.

Nothing here can make a workflow active, and it stops if one already is.
If it is interrupted, run it again: galaxies that are already there are skipped.

Sign-in comes from PANOPTES_USERNAME / PANOPTES_PASSWORD, or a prompt.
Needs: pip install -r scripts/requirements.txt
"""
import argparse
import csv
import getpass
import json
import os
import re
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

GOLD_SET = "Second Look gold galaxies"
AI_SET = "Second Look galaxies"
BATCH = 50
CONFIDENCE = "confidence_"
IMAGES = ("base_image", "minmask_image")  # what Zooniverse gets, in this order
GOLD_COLUMNS = ("id", "name", "base_image", "minmask_image", "ra", "dec")
COLUMNS = GOLD_COLUMNS + ("heatmap_image", "model", "prediction", "factuals", "counterfactuals")


def read_manifest(path, required):
    with open(path, newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    if not rows:
        raise SystemExit(f"{path.name} is empty")
    missing = [c for c in required if c not in rows[0]]
    if missing:
        raise SystemExit(f"{path.name} has no column {', '.join(missing)}")
    return rows


def confidences(row):
    return {c[len(CONFIDENCE):]: float(v) for c, v in row.items() if c.startswith(CONFIDENCE)}


def examples(row):
    """(class, gold galaxy ID) for each example, the AI's own class first."""
    pairs = [(row["prediction"], i) for i in json.loads(row["factuals"])]
    return pairs + [(label, i) for label, ids in json.loads(row["counterfactuals"]).items() for i in ids]


def problems(folder, rows, gold):
    """Everything wrong with the two manifests, as a list of messages."""
    found = []
    gold_ids = {row["id"] for row in gold}
    seen = set()
    for row in gold + rows:
        def bad(message):
            found.append(f"{row['id'] or row['name'] or '(no id)'}: {message}")

        found_blank = [c for c in (COLUMNS if "prediction" in row else GOLD_COLUMNS) if not (row[c] or "").strip()]
        if found_blank:
            bad(f"no {', '.join(found_blank)}")
            continue
        if row["id"] in seen:
            bad("this ID is used twice")
        seen.add(row["id"])
        for column in (*IMAGES, "heatmap_image"):
            if row.get(column) and not (folder / row[column]).is_file():
                bad(f"{column} not found: {row[column]}")
        try:
            if not (0 <= float(row["ra"]) < 360 and -90 <= float(row["dec"]) <= 90):
                bad("ra or dec is out of range")
            if "prediction" not in row:
                continue
            values = confidences(row)
            if row["prediction"] not in values or values[row["prediction"]] < max(values.values()):
                bad("the prediction is not the class with the highest confidence")
            if abs(sum(values.values()) - 1) > 0.01:
                bad("the confidences do not add up to 1")
            unknown = [i for _, i in examples(row) if i not in gold_ids]
            if unknown:
                bad(f"examples not in gold_manifest.csv: {', '.join(unknown)}")
            if row["prediction"] in json.loads(row["counterfactuals"]):
                bad("the predicted class is listed as a counterfactual")
        except (ValueError, TypeError, AttributeError) as err:
            bad(f"unreadable value ({err})")
    return found


def metadata(row):
    return {k: row[k] for k in ("id", "name", "ra", "dec")}


def answer(row, gold_urls):
    """The AI's answer for one galaxy, in the form src/ai.js reads."""
    values = confidences(row)
    return {
        "#ai_label": row["prediction"],
        "#ai_confidence": values[row["prediction"]],
        "#ai_probabilities": values,
        "#ai_saliency": f"{row['id']}.png",
        "#ai_examples": [{"url": gold_urls[i], "label": label, "id": i} for label, i in examples(row)],
        "#ai_model": row["model"],
    }


def write_answers(folder, rows, gold_urls):
    """One JSON file and one heat map per galaxy, in a folder named after the model."""
    out = folder / "answers" / rows[0]["model"]
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    for row in rows:
        (out / f"{row['id']}.json").write_text(json.dumps(answer(row, gold_urls)), encoding="utf-8")
        shutil.copyfile(folder / row["heatmap_image"], out / f"{row['id']}.png")
    print(f"The AI's answers for {len(rows)} galaxies are in {out}")


def check_workflow(workflow, project_id):
    if str(workflow.links.project.id) != str(project_id):
        raise SystemExit(f"Workflow {workflow.id} is not in project {project_id}. Nothing was uploaded.")
    if workflow.active is not False:
        raise SystemExit(f"Workflow {workflow.id} is ACTIVE, so volunteers could see it. Stopped.")


def uploaded(client, subject_set):
    """The galaxies already in the set: their ID and the web address of their image."""
    found = {}
    for subject in client.Subject.where(subject_set_id=subject_set.id, page_size=100):
        found[subject.metadata["id"]] = next(iter(subject.locations[0].values()))
    return found


def image_works(url):
    import requests  # comes with panoptes-client
    try:
        return requests.head(url, timeout=30, allow_redirects=True).ok
    except requests.RequestException:
        return False


def check_images(client, subject_set):
    """The client doesn't say when an image fails to upload, so look for each one."""
    images = [(subject.metadata["id"], url)
              for subject in client.Subject.where(subject_set_id=subject_set.id, page_size=100)
              for location in subject.locations for url in location.values()]
    with ThreadPoolExecutor(8) as pool:
        works = list(pool.map(image_works, [url for _, url in images]))
    broken = sorted({i for (i, _), ok in zip(images, works) if not ok})
    if broken:
        raise SystemExit(f"Images missing on Zooniverse for {', '.join(broken)}. "
                         f"Remove these subjects from subject set {subject_set.id}, then run this again.")
    print(f"  all {len(images)} images are there")


def upload_set(client, folder, project, name, rows):
    existing = [s for s in client.SubjectSet.where(project_id=project.id) if s.display_name == name]
    if existing:
        subject_set = existing[0]
    else:
        subject_set = client.SubjectSet()
        subject_set.links.project = project
        subject_set.display_name = name
        subject_set.save()
    done = uploaded(client, subject_set)
    rows_left = [row for row in rows if row["id"] not in done]
    print(f"{name} (subject set {subject_set.id}): {len(rows) - len(rows_left)} already there, {len(rows_left)} to upload")
    for start in range(0, len(rows_left), BATCH):
        subjects = []
        with client.Subject.async_saves():
            for row in rows_left[start:start + BATCH]:
                subject = client.Subject()
                subject.links.project = project
                for column in IMAGES:
                    subject.add_location(str(folder / row[column]))
                subject.metadata.update(metadata(row))
                subject.save()
                subjects.append(subject)
        for subject in subjects:
            subject.async_save_result  # raises if the upload failed
        subject_set.add(subjects)
        print(f"  {min(start + BATCH, len(rows_left))}/{len(rows_left)}")
    check_images(client, subject_set)
    return subject_set


def upload(client, folder, rows, gold, args):
    project = client.Project.find(args.project)
    targets = {n: client.Workflow.find(i) for n, i in (("ai", args.workflow), ("gold", args.gold_workflow)) if i}
    for workflow in targets.values():
        check_workflow(workflow, args.project)

    gold_set = upload_set(client, folder, project, GOLD_SET, gold)
    ai_set = upload_set(client, folder, project, AI_SET, rows)
    write_answers(folder, rows, uploaded(client, gold_set))

    for kind, subject_set in (("ai", ai_set), ("gold", gold_set)):
        if kind in targets:
            targets[kind].reload()
            check_workflow(targets[kind], args.project)
            targets[kind].add_subject_sets([subject_set])
            print(f"Linked '{subject_set.display_name}' to workflow {targets[kind].id}, which is still inactive")
        else:
            print(f"'{subject_set.display_name}' is not linked to a workflow yet")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--project", help="project ID; without it, the folder is only checked")
    parser.add_argument("--workflow", help="workflow for the galaxies shown with the AI")
    parser.add_argument("--gold-workflow", help="workflow for the expert-labelled galaxies")
    args = parser.parse_args(argv)
    if args.workflow and args.workflow == args.gold_workflow:
        parser.error("the two workflows must be different")

    rows = read_manifest(args.folder / "manifest.csv", COLUMNS)
    gold = read_manifest(args.folder / "gold_manifest.csv", GOLD_COLUMNS)
    found = problems(args.folder, rows, gold)
    if len({row["model"] for row in rows}) > 1:
        found.append("manifest.csv mixes predictions from different models")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*", rows[0]["model"]):
        found.append("the model name can only have letters, numbers and hyphens")
    if found:
        raise SystemExit("\n".join(found[:20] + [f"{len(found)} problems. Nothing was uploaded."]))
    print(f"The folder is ready: {len(rows)} galaxies with predictions, {len(gold)} gold galaxies")
    if not args.project:
        return

    import panoptes_client
    panoptes_client.Panoptes.connect(
        username=os.environ.get("PANOPTES_USERNAME") or input("Zooniverse username: "),
        password=os.environ.get("PANOPTES_PASSWORD") or getpass.getpass("Zooniverse password: "),
    )
    upload(panoptes_client, args.folder, rows, gold, args)


if __name__ == "__main__":
    main()
