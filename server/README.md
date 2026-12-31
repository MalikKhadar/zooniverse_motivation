# Study server

Receives the study data from Second Look and keeps it on the UMN VM. Zooniverse
only gets the classifications.

`study_server.py` accepts records at `/study/records` and stores them in SQLite.
Nobody can read the records over the web.

## Pseudonyms

Each participant has one pseudonym for the whole study, on any device, so their
records can be followed over time. After sign-in, the page passes the person's
Zooniverse sign-in to `/study/me`. The server asks Zooniverse whose it is, turns
the account ID into a pseudonym with a secret key, and forgets the ID and the
sign-in. It answers with the pseudonym and how far that person has got: joined or
left, questionnaires done, and current session. Looking someone up stores nothing.

**Keep the key** (`STUDY_SECRET`). If it changes or is lost, everyone gets a new
pseudonym and later records no longer connect to earlier ones. Keep a copy apart
from the database backups: whoever has both could work out who is who.

## Install on the VM (RHEL 9)

The site must already have HTTPS (Certbot), because the page is on HTTPS and
browsers block it from sending to plain HTTP. Port 443 must be open to everyone,
not only to campus.

```bash
sudo mkdir -p /opt/second-look
sudo cp study_server.py /opt/second-look/
sudo python3 -m venv /opt/second-look/venv
sudo /opt/second-look/venv/bin/pip install gunicorn
sudo restorecon -R /opt/second-look

# Make the pseudonym key. Do this once, and never again during the study.
sudo sh -c 'umask 077; set -C; echo "STUDY_SECRET=$(openssl rand -hex 32)" > /etc/second-look-study.env'

sudo cp second-look-study.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now second-look-study
sudo setsebool -P httpd_can_network_connect 1
```

Add this inside the HTTPS `server { }` block in nginx, then run
`sudo nginx -t && sudo systemctl reload nginx`:

```nginx
location /study/ {
    access_log off;                       # don't keep participants' IP addresses
    client_max_body_size 64k;
    proxy_pass http://127.0.0.1:8001/;    # the final slash drops /study
}
```

To update the server later, copy the new `study_server.py` over the old one and
restart it. The records and the key stay as they are:

```bash
sudo cp study_server.py /opt/second-look/ && sudo systemctl restart second-look-study
```

Then set `CONFIG.study.serverUrl` in `src/config.js` to `https://YOUR-HOST/study`.

**Check it from off campus** (a phone on mobile data works). Opening
`https://YOUR-HOST/study/records` in a browser should show `only POST is supported`.

If the page moves, change `STUDY_ORIGINS` in the service file to its new origin.

## Get the data

```bash
sudo STUDY_DB=/var/lib/second-look/study.db python3 /opt/second-look/study_server.py export > records.jsonl
```

Each line is one record. Group by `participant` (the pseudonym) and sort by
`created_at` to follow one person over time:

| `type` | `data` |
|---|---|
| `consent` | Information sheet version and time of agreement |
| `intake` | One questionnaire: AIAS-4 or explanation familiarity |
| `classification` | Session, decision, timings, clicks and the questions about explanations, with the Zooniverse `classification_id` |
| `check_in` | One questionnaire: needs or SIMS (`survey`), with the session and the `classification_id` it came after |
| `withdrawal` | Empty: the person left the study |

Join `classification_id` to the Zooniverse export to connect the two. That export
has usernames, so the joined file identifies people. Keep it as private as the database.

The sending address is public, so anyone could post made-up records. Drop any
whose `classification_id` isn't in the Zooniverse export.

## Back it up

The database is the only copy of the study data. Take a daily copy to storage
approved for the study, for example with
`sqlite3 /var/lib/second-look/study.db ".backup FILE"`.
