"""Stores Second Look's study records, assigns groups and serves the AI's answers.

A small WSGI app using only the standard library and SQLite. The web page sends
records (consent, questionnaires and behaviour) and can never read them back. To read them, run this on the server:

    python3 study_server.py export > records.jsonl

Each participant has one pseudonym, whatever device they use. It is a keyed hash
(HMAC-SHA256) of their Zooniverse account ID, so it can't be turned back into an
account without STUDY_SECRET. The account ID is looked up from the person's
Zooniverse sign-in, used once, and never stored.

Everyone who agrees to take part is put in a group, "static" or "dynamic", for
good. The page is never told the group, only which model version to load.

The AI's answers are files in the models folder, one folder per model version:

    models/versions.json                 {"static": "second-look-v2", "dynamic": "second-look-v2"}
    models/second-look-v2/SL0001.json    prediction, confidence and similar examples
    models/second-look-v2/SL0001.png     heat map

People outside the study get the static group's version.

Settings come from the environment:
    STUDY_SECRET    key for the pseudonyms, at least 32 characters. Changing it
                    gives everyone a new pseudonym, so set it once.
    STUDY_DB        path of the SQLite database (default: study.db)
    STUDY_ORIGINS   comma-separated origins allowed to send records, e.g.
                    https://malikkhadar.github.io
    STUDY_MODELS    the models folder (default: "models" next to this file)
    PANOPTES_URL    default: https://panoptes.zooniverse.org

See README.md in this folder for how to install it.
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import sys
import urllib.error
import urllib.request
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

MAX_BYTES = 64 * 1024
TYPES = {"consent", "intake", "classification", "check_in", "withdrawal"}
ID_PATTERN = re.compile(r"[A-Za-z0-9-]{8,64}")
GROUPS = ("static", "dynamic")
MODEL_FILE = re.compile(r"/models/([A-Za-z0-9][A-Za-z0-9-]*)/([A-Za-z0-9-]+\.(json|png))")

SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
    id           TEXT PRIMARY KEY,   -- made by the page, so a resend is not stored twice
    participant  TEXT NOT NULL,      -- pseudonym, never the Zooniverse account
    type         TEXT NOT NULL,
    created_at   TEXT NOT NULL,      -- the participant's clock
    received_at  TEXT NOT NULL,      -- this server's clock
    data         TEXT NOT NULL       -- JSON
)
"""
INDEX = "CREATE INDEX IF NOT EXISTS by_participant ON records (participant, type, created_at)"


GROUP_TABLE = """
CREATE TABLE IF NOT EXISTS groups (
    participant  TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    assigned_at  TEXT NOT NULL
)"""


def connect():
    db = sqlite3.connect(os.environ.get("STUDY_DB", "study.db"), timeout=10)
    db.execute(SCHEMA)
    db.execute(INDEX)
    db.execute(GROUP_TABLE)
    return db


def zooniverse_user_id(token):
    """The account a Zooniverse token belongs to, or None if it isn't valid."""
    base = os.environ.get("PANOPTES_URL", "https://panoptes.zooniverse.org")
    request = urllib.request.Request(f"{base}/api/me", headers={
        "Accept": "application/vnd.api+json; version=1",
        "Authorization": f"Bearer {token}",
        "User-Agent": "second-look-study",
    })
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return str(json.load(response)["users"][0]["id"])
    except urllib.error.HTTPError as err:
        if err.code in (401, 403):
            return None
        raise


def pseudonym(user_id):
    secret = os.environ.get("STUDY_SECRET", "")
    if len(secret) < 32:
        raise RuntimeError("STUDY_SECRET must be set to at least 32 characters")
    return hmac.new(secret.encode(), f"zooniverse:{user_id}".encode(), hashlib.sha256).hexdigest()[:32]


def group_of(participant):
    """The person's group. The first time, the smaller group, or a random one if they are level."""
    with closing(connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")  # so two people joining at once can't both see the same sizes
        row = db.execute("SELECT name FROM groups WHERE participant = ?", (participant,)).fetchone()
        if row:
            return row[0]
        sizes = {g: db.execute("SELECT COUNT(*) FROM groups WHERE name = ?", (g,)).fetchone()[0] for g in GROUPS}
        group = secrets.choice([g for g in GROUPS if sizes[g] == min(sizes.values())])
        db.execute("INSERT INTO groups VALUES (?, ?, ?)",
                   (participant, group, datetime.now(timezone.utc).isoformat(timespec="seconds")))
        return group


def models_folder():
    return Path(os.environ.get("STUDY_MODELS") or Path(__file__).resolve().parent / "models")


def current_model(group):
    """The model version a group gets now, or None if none is set."""
    try:
        return json.loads((models_folder() / "versions.json").read_text(encoding="utf-8")).get(group)
    except (OSError, ValueError, AttributeError):
        return None


def study_state(participant):
    """What the page needs to carry on where this person left off on any device."""
    with closing(connect()) as db:
        def latest(kind):
            row = db.execute("SELECT data, created_at FROM records WHERE participant = ? AND type = ? "
                             "ORDER BY created_at DESC LIMIT 1", (participant, kind)).fetchone()
            return row and (json.loads(row[0]), row[1])

        consent, withdrawal, last = latest("consent"), latest("withdrawal"), latest("classification")
        intake = [json.loads(data).get("survey") for (data,) in db.execute(
            "SELECT data FROM records WHERE participant = ? AND type = 'intake'", (participant,))]
        check_in = [json.loads(data) for (data,) in db.execute(
            "SELECT data FROM records WHERE participant = ? AND type = 'check_in'", (participant,))]
    status = "withdrawn" if withdrawal else "enrolled" if consent else None
    return {
        "participant": participant,
        "status": status,
        "model": current_model(group_of(participant)) if status == "enrolled" else None,
        "consent": consent and consent[0],
        "intake": intake,
        "last": last and {
            "at": last[1],
            "classification_id": last[0].get("classification_id"),
            "classification_number": last[0].get("classification_number"),
            "session": last[0].get("session"),
            # Which check-in questionnaires were answered after it.
            "check_in": [c.get("survey") for c in check_in if c.get("classification_id") == last[0].get("classification_id")],
        },
    }


def parse_record(body):
    """Return the record as a row, or raise ValueError."""
    record = json.loads(body.decode("utf-8"))
    if not isinstance(record, dict):
        raise ValueError("expected an object")
    for key in ("id", "participant"):
        if not isinstance(record.get(key), str) or not ID_PATTERN.fullmatch(record[key]):
            raise ValueError(f"invalid {key}")
    if record.get("type") not in TYPES:
        raise ValueError("invalid type")
    if not isinstance(record.get("created_at"), str) or len(record["created_at"]) > 40:
        raise ValueError("invalid created_at")
    if not isinstance(record.get("data"), dict):
        raise ValueError("invalid data")
    return (
        record["id"],
        record["participant"],
        record["type"],
        record["created_at"],
        datetime.now(timezone.utc).isoformat(timespec="seconds"),
        json.dumps(record["data"], ensure_ascii=False),
    )


def store(row):
    with closing(connect()) as db, db:
        db.execute("INSERT OR IGNORE INTO records VALUES (?, ?, ?, ?, ?, ?)", row)


def application(environ, start_response):
    allowed = [o.strip() for o in os.environ.get("STUDY_ORIGINS", "").split(",") if o.strip()]
    origin = environ.get("HTTP_ORIGIN", "")
    headers = [("Content-Type", "application/json"), ("Vary", "Origin")]
    if origin in allowed:
        headers += [
            ("Access-Control-Allow-Origin", origin),
            ("Access-Control-Allow-Methods", "GET, POST"),
            ("Access-Control-Allow-Headers", "Content-Type, Authorization"),
            ("Access-Control-Max-Age", "86400"),
        ]

    def reply(status, /, **body):
        start_response(status, headers)
        return [json.dumps(body).encode()]

    method = environ["REQUEST_METHOD"]
    path = environ.get("PATH_INFO", "").rstrip("/")
    if path.startswith("/models/"):  # the AI's answers, which aren't private
        if method != "GET":
            return reply("405 Method Not Allowed", error="only GET is supported")
        if path == "/models/current":
            headers.append(("Cache-Control", "no-store"))
            model = current_model("static")
            return reply("200 OK", model=model) if model else reply("503 Service Unavailable", error="no model is set")
        match = MODEL_FILE.fullmatch(path)
        try:
            body = (models_folder() / match[1] / match[2]).read_bytes() if match else None
        except FileNotFoundError:
            body = None
        if body is None:
            return reply("404 Not Found", error="not found")
        headers[0] = ("Content-Type", "image/png" if match[3] == "png" else "application/json")
        headers.append(("Cache-Control", "public, max-age=3600"))
        start_response("200 OK", headers)
        return [body]
    if path not in ("/records", "/me"):
        return reply("404 Not Found", error="not found")
    if method == "OPTIONS":
        return reply("200 OK")
    if method != "POST":
        return reply("405 Method Not Allowed", error="only POST is supported")
    if origin not in allowed:
        return reply("403 Forbidden", error="origin not allowed")
    if path == "/me":
        scheme, _, token = environ.get("HTTP_AUTHORIZATION", "").partition(" ")
        if scheme != "Bearer" or not re.fullmatch(r"[\w.~+/=-]+", token):
            return reply("401 Unauthorized", error="sign in first")
        try:
            user_id = zooniverse_user_id(token)
        except (OSError, ValueError, LookupError):
            return reply("502 Bad Gateway", error="could not check the sign-in with Zooniverse")
        if user_id is None:
            return reply("401 Unauthorized", error="sign-in not accepted by Zooniverse")
        return reply("200 OK", **study_state(pseudonym(user_id)))
    try:
        length = int(environ.get("CONTENT_LENGTH") or 0)
    except ValueError:
        length = 0
    if length > MAX_BYTES:
        return reply("413 Content Too Large", error="record too large")
    try:
        row = parse_record(environ["wsgi.input"].read(length))
    except ValueError as err:  # includes malformed JSON and UTF-8
        return reply("400 Bad Request", error=str(err))
    store(row)
    return reply("201 Created", ok=True)


def export(out):
    """One JSON object per line, in the order received, with the person's group."""
    columns = ("id", "participant", "group", "type", "created_at", "received_at", "data")
    with closing(connect()) as db:
        for row in db.execute("SELECT id, participant, name, type, created_at, received_at, data "
                              "FROM records LEFT JOIN groups USING (participant) ORDER BY records.rowid"):
            record = dict(zip(columns, row))
            record["data"] = json.loads(record["data"])
            out.write(json.dumps(record, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    if sys.argv[1:] != ["export"]:
        raise SystemExit("usage: python3 study_server.py export > records.jsonl")
    sys.stdout.reconfigure(encoding="utf-8")
    export(sys.stdout)
