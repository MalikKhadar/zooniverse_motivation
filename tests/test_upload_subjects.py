"""python3 -m unittest discover tests"""
import csv
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import upload_subjects  # noqa: E402

GOLD = [{"id": f"SL000{n}", "name": f"G{n}", "base_image": f"color/g{n}.jpg", "minmask_image": f"minmask/g{n}.jpg",
         "ra": "10.5", "dec": "-3.2"} for n in (1, 2)]
GALAXY = {"id": "SL0003", "name": "N3", "base_image": "color/n3.jpg", "minmask_image": "minmask/n3.jpg",
          "heatmap_image": "heatmaps/SL0003.png", "ra": "359.9", "dec": "20", "model": "v1", "prediction": "ring",
          "confidence_ring": "0.7", "confidence_shell": "0.3",
          "factuals": '["SL0001"]', "counterfactuals": '{"shell": ["SL0002"]}'}


class FakeZooniverse:
    """Just enough of panoptes_client to upload to."""

    def __init__(self, active=False, project="1"):
        self.sets, self.linked = [], {}
        zoo = self

        class Subject:
            async_save_result = True

            def __init__(self):
                self.links, self.metadata, self.locations = Obj(), {}, []

            def add_location(self, path):
                self.locations.append({"image/jpeg": "https://zoo.example/" + Path(path).name})

            def save(self):
                pass

            @staticmethod
            def async_saves():
                return mock.MagicMock()

            @staticmethod
            def where(subject_set_id, page_size):
                return list(zoo.sets[subject_set_id].subjects)

        class SubjectSet:
            def __init__(self):
                self.links, self.subjects = Obj(), []

            def save(self):
                self.id = len(zoo.sets)
                zoo.sets.append(self)

            def add(self, subjects):
                self.subjects += subjects

            @staticmethod
            def where(project_id):
                return list(zoo.sets)

        class Workflow:
            def __init__(self, id):
                self.id, self.active, self.links = id, active, Obj(project=Obj(id=project))

            def reload(self):
                pass

            def add_subject_sets(self, sets):
                zoo.linked[self.id] = [s.display_name for s in sets]

            @staticmethod
            def find(id):
                return Workflow(id)

        self.Subject, self.SubjectSet, self.Workflow = Subject, SubjectSet, Workflow
        self.Project = Obj(find=lambda id: Obj(id=id))


class UploadTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        for row in [*GOLD, GALAXY]:
            for column in (*upload_subjects.IMAGES, "heatmap_image"):
                if column in row:
                    path = self.folder / row[column]
                    path.parent.mkdir(exist_ok=True)
                    path.write_bytes(b"image")
        patcher = mock.patch.object(upload_subjects, "image_works", return_value=True)
        self.image_works = patcher.start()
        self.addCleanup(patcher.stop)

    def run_upload(self, zoo, gold_workflow="8"):
        args = Obj(project="1", workflow="7", gold_workflow=gold_workflow)
        with redirect_stdout(io.StringIO()):
            upload_subjects.upload(zoo, self.folder, [GALAXY], GOLD, args)

    def test_uploads_both_sets_and_links_them(self):
        zoo = FakeZooniverse()
        self.run_upload(zoo)
        self.assertEqual(zoo.linked, {"7": [upload_subjects.AI_SET], "8": [upload_subjects.GOLD_SET]})
        gold, ai = zoo.sets
        self.assertEqual(gold.subjects[0].metadata, {"id": "SL0001", "name": "G1", "ra": "10.5", "dec": "-3.2"})
        subject = ai.subjects[0]
        self.assertEqual([next(iter(x.values())).split("/")[-1] for x in subject.locations],
                         ["n3.jpg", "n3.jpg"])
        self.assertEqual(set(subject.metadata), {"id", "name", "ra", "dec"}, "nothing from the AI goes to Zooniverse")

    def test_makes_the_answers_for_the_study_server(self):
        self.run_upload(FakeZooniverse())
        out = self.folder / "answers" / "v1"
        self.assertEqual(sorted(p.name for p in out.iterdir()), ["SL0003.json", "SL0003.png"])
        self.assertEqual(json.loads((out / "SL0003.json").read_text()), {
            "#ai_label": "ring", "#ai_confidence": 0.7, "#ai_probabilities": {"ring": 0.7, "shell": 0.3},
            "#ai_saliency": "SL0003.png", "#ai_model": "v1", "#ai_examples": [
                {"url": "https://zoo.example/g1.jpg", "label": "ring", "id": "SL0001"},
                {"url": "https://zoo.example/g2.jpg", "label": "shell", "id": "SL0002"},
            ]})

    def test_running_again_uploads_nothing_twice(self):
        zoo = FakeZooniverse()
        self.run_upload(zoo)
        self.run_upload(zoo)
        self.assertEqual([len(s.subjects) for s in zoo.sets], [2, 1])

    def test_stops_at_an_active_workflow_before_uploading(self):
        for zoo in (FakeZooniverse(active=True), FakeZooniverse(active=None), FakeZooniverse(project="2")):
            with self.assertRaises(SystemExit):
                self.run_upload(zoo)
            self.assertEqual((zoo.sets, zoo.linked), ([], {}))

    def test_missing_images_stop_it_before_linking(self):
        self.image_works.return_value = False
        zoo = FakeZooniverse()
        with self.assertRaisesRegex(SystemExit, "SL0001, SL0002"):
            self.run_upload(zoo)
        self.assertEqual(zoo.linked, {})

    def test_never_changes_whether_a_workflow_is_active(self):
        source = Path(upload_subjects.__file__).read_text(encoding="utf-8")
        self.assertNotRegex(source, r"active\s*=[^=]|modified_attributes")

    def test_finds_problems(self):
        check = lambda **change: upload_subjects.problems(self.folder, [{**GALAXY, **change}], GOLD)
        self.assertEqual(check(), [])
        for change, message in [
            ({"id": "SL0001"}, "used twice"),
            ({"ra": ""}, "no ra"),
            ({"dec": "95"}, "out of range"),
            ({"minmask_image": "minmask/gone.jpg"}, "not found"),
            ({"prediction": "shell"}, "highest confidence"),
            ({"confidence_ring": "0.9"}, "add up to 1"),
            ({"factuals": '["SL0009"]'}, "SL0009"),
            ({"factuals": "[oops"}, "unreadable"),
            ({"counterfactuals": '{"ring": ["SL0002"]}'}, "listed as a counterfactual"),
        ]:
            with self.subTest(message):
                self.assertRegex("\n".join(check(**change)), message)

    def test_checks_a_folder_without_signing_in(self):
        for name, rows in (("manifest.csv", [GALAXY]), ("gold_manifest.csv", GOLD)):
            with open(self.folder / name, "w", newline="", encoding="utf-8") as handle:
                writer = csv.DictWriter(handle, rows[0])
                writer.writeheader()
                writer.writerows(rows)
        out = io.StringIO()
        with redirect_stdout(out):
            upload_subjects.main([str(self.folder)])
        self.assertIn("1 galaxies with predictions, 2 gold", out.getvalue())


if __name__ == "__main__":
    unittest.main()
