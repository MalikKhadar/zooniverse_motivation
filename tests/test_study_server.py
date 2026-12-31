import importlib.util
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SPEC = importlib.util.spec_from_file_location(
    "study_server", Path(__file__).resolve().parent.parent / "server" / "study_server.py")
study_server = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(study_server)

ORIGIN = "https://page.test"


def record(**changes):
    return {"id": "record-0001", "participant": "person-0001", "type": "intake",
            "created_at": "2026-12-25T10:00:00.000Z", "data": {"note": "é"}, **changes}


class StudyServerTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        os.environ["STUDY_DB"] = str(Path(self.folder.name) / "study.db")
        os.environ["STUDY_SECRET"] = "s" * 32
        os.environ["STUDY_ORIGINS"] = f"{ORIGIN}, https://other.test"
        self.models = Path(self.folder.name) / "models"
        (self.models / "v2").mkdir(parents=True)
        (self.models / "versions.json").write_text('{"static": "v2", "dynamic": "v3"}')
        os.environ["STUDY_MODELS"] = str(self.models)

    def request(self, body=b"", method="POST", path="/records", origin=ORIGIN, token=None):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        seen = {}

        def start_response(status, headers):
            seen.update(status=int(status.split()[0]), headers=dict(headers))

        chunks = study_server.application({
            "HTTP_AUTHORIZATION": f"Bearer {token}" if token else "",
            "REQUEST_METHOD": method, "PATH_INFO": path, "HTTP_ORIGIN": origin,
            "CONTENT_LENGTH": str(len(body)), "wsgi.input": io.BytesIO(body),
        }, start_response)
        self.body = b"".join(chunks)
        self.reply = json.loads(self.body) if seen["headers"]["Content-Type"] == "application/json" else None
        return seen["status"], seen["headers"]

    def exported(self):
        out = io.StringIO()
        study_server.export(out)
        return [json.loads(line) for line in out.getvalue().splitlines()]

    def test_stores_a_record_once(self):
        self.assertEqual(self.request(record())[0], 201)
        self.assertEqual(self.request(record())[0], 201)
        rows = self.exported()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["data"], {"note": "é"})
        self.assertTrue(rows[0]["received_at"])

    def test_rejects_bad_records(self):
        bad = [b"", b"{", b"\xff", [], record(id="x"), record(participant=None), record(type="other"),
               record(data="text"), record(created_at=5)]
        for body in bad:
            self.assertEqual(self.request(body)[0], 400, body)
        self.assertEqual(self.request(b"x" * (study_server.MAX_BYTES + 1))[0], 413)
        self.assertEqual(self.exported(), [])

    def test_only_allowed_origins(self):
        status, headers = self.request(method="OPTIONS")
        self.assertEqual((status, headers["Access-Control-Allow-Origin"]), (200, ORIGIN))
        status, headers = self.request(record(), origin="https://evil.test")
        self.assertEqual(status, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def me(self, user_id):
        with mock.patch.object(study_server, "zooniverse_user_id", return_value=user_id):
            return self.request(path="/me", token="tok")[0], self.reply

    def test_pseudonym_is_stable_and_hides_the_account(self):
        first = self.me("77")[1]
        self.assertEqual(first, {"participant": first["participant"], "status": None, "model": None,
                                 "consent": None, "intake": [], "last": None})
        self.assertRegex(first["participant"], r"^[0-9a-f]{32}$")
        self.assertEqual(self.me("77")[1]["participant"], first["participant"])
        self.assertNotEqual(self.me("78")[1]["participant"], first["participant"])
        self.assertEqual(self.exported(), [], "looking someone up stores nothing")
        os.environ["STUDY_SECRET"] = "t" * 32
        self.assertNotEqual(self.me("77")[1]["participant"], first["participant"])
        os.environ["STUDY_SECRET"] = "short"
        self.assertRaises(RuntimeError, self.me, "77")

    def test_state_follows_the_person(self):
        who = self.me("77")[1]["participant"]
        session = {"number": 2, "position": 3, "started_at": "2026-12-25T10:00:00.000Z"}
        self.request(record(id="record-0001", participant=who, type="consent", data={"info_sheet_version": "1"}))
        self.request(record(id="record-0002", participant=who, data={"survey": "aias4"}))
        # The later one arrives first, as after an outage.
        self.request(record(id="record-0003", participant=who, type="classification", created_at="2026-12-25T11:00:00.000Z",
                            data={"classification_id": "70", "classification_number": 9, "session": session}))
        self.request(record(id="record-0004", participant=who, type="classification", created_at="2026-12-25T10:30:00.000Z",
                            data={"classification_number": 8, "session": {}}))
        state = self.me("77")[1]
        self.assertEqual((state["status"], state["intake"]), ("enrolled", ["aias4"]))
        self.assertEqual(state["consent"], {"info_sheet_version": "1"})
        self.assertEqual(state["last"], {"at": "2026-12-25T11:00:00.000Z", "classification_id": "70",
                                         "classification_number": 9, "session": session, "check_in": []})
        self.assertIsNone(self.me("78")[1]["status"])

        self.assertEqual(self.request(record(id="record-0006", participant=who, type="check_in",
                                             data={"survey": "needs", "classification_id": "70"}))[0], 201)
        self.request(record(id="record-0007", participant=who, type="check_in", data={"survey": "sims", "classification_id": "60"}))
        state["last"]["check_in"] = ["needs"]
        self.assertEqual(self.me("77")[1], state, "only the check-in after the last classification")

        self.request(record(id="record-0005", participant=who, type="withdrawal", data={}))
        self.assertEqual(self.me("77")[1]["status"], "withdrawn")

    def join(self, user_id):
        who = self.me(user_id)[1]["participant"]
        self.request(record(id=f"consent-{user_id}", participant=who, type="consent", data={}))
        return self.me(user_id)[1]

    def test_groups_are_kept_and_stay_level(self):
        models = [self.join(str(n))["model"] for n in range(100, 120)]
        for pair in range(0, 20, 2):
            self.assertEqual(set(models[pair:pair + 2]), {"v2", "v3"})
        self.assertEqual([self.me(str(n))[1]["model"] for n in range(100, 120)], models)
        groups = [row["group"] for row in self.exported()]
        self.assertEqual(groups, [{"v2": "static", "v3": "dynamic"}[m] for m in models])
        self.assertNotIn("group", self.reply, "the page isn't told")

    def test_groups_are_random(self):
        with mock.patch.object(study_server.secrets, "choice", side_effect=lambda options: options[-1]) as choice:
            self.join("100")
            self.assertEqual(choice.call_args.args[0], ["static", "dynamic"])
            self.join("101")
            self.assertEqual(choice.call_args.args[0], ["static"])

    def test_only_people_who_agreed_get_a_group(self):
        self.me("77")
        self.request(record())
        self.assertIsNone(self.exported()[0]["group"])

    def test_serves_the_ai_answers(self):
        (self.models / "v2/SL0001.json").write_text('{"#ai_label": "ring"}')
        (self.models / "v2/SL0001.png").write_bytes(b"png")
        get = lambda path, **more: self.request(method="GET", path=path, **more)
        self.assertEqual((get("/models/current")[0], self.reply), (200, {"model": "v2"}))
        status, headers = get("/models/v2/SL0001.json")
        self.assertEqual((status, self.reply, headers["Access-Control-Allow-Origin"]), (200, {"#ai_label": "ring"}, ORIGIN))
        status, headers = get("/models/v2/SL0001.png", origin="")  # as an <img> asks for it
        self.assertEqual((status, headers["Content-Type"], self.body), (200, "image/png", b"png"))
        for path in ("/models/v2/SL0002.json", "/models/v9/SL0001.json", "/models/versions.json", "/models/v2/../versions.json",
                     "/models/../study.db", "/models/v2/study.db"):
            self.assertEqual(get(path)[0], 404, path)
        self.assertEqual(self.request(path="/models/current")[0], 405)
        (self.models / "versions.json").unlink()
        self.assertEqual(get("/models/current")[0], 503)

    def test_state_needs_a_valid_sign_in(self):
        self.assertEqual(self.request(path="/me")[0], 401)
        self.assertEqual(self.request(path="/me", token="bad token")[0], 401)
        self.assertEqual(self.me(None)[0], 401)
        self.assertEqual(self.request(path="/me", token="tok", origin="https://evil.test")[0], 403)
        with mock.patch.object(study_server, "zooniverse_user_id", side_effect=OSError):
            self.assertEqual(self.request(path="/me", token="tok")[0], 502)

    def test_records_cannot_be_read(self):
        self.request(record())
        self.assertEqual(self.request(method="GET")[0], 405)
        self.assertEqual(self.request(path="/other")[0], 404)


if __name__ == "__main__":
    unittest.main()
