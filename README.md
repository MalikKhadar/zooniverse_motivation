# Second Look

A Zooniverse custom front end where volunteers review an AI's classification
instead of starting from scratch. Every class is shown as a clickable
silhouette, and the AI's pick is already selected. For each subject the
volunteer can:

- **Accept** the AI's answer by submitting its preselected class (outlined green),
- **Reject** it by picking a different class (outlined red) and submitting that, or
- ask **"Why does the AI think this?"** to see an explanation first.

![Second Look with the explanation open](docs/screenshot.png)

The explanation is built for a classic image classifier and revealed step by
step, so each thing a volunteer chooses to look at is recorded:

| Part | What the volunteer sees |
|---|---|
| Saliency map | A heatmap over the image showing which areas counted towards the model's answer, with an on/off toggle. Shown when the explanation is opened. |
| Class confidence | The model's confidence in every class, the AI's pick marked. Shown when the explanation is opened. |
| Nearest training examples | Hidden until the volunteer clicks a class. For the AI's class: *"Why Ring?"*, the training galaxies most like this one that were labelled Ring (factual). For any other class: *"Why not Shell?"*, the most similar Shells (a case-based counterfactual). One class is open at a time. |

Each decision is sent to Panoptes as an ordinary classification, along with the
AI's answer. For people in the study, how they decided (whether they opened the
explanation, how long they took) goes to a separate study server.

Volunteers can join a research study, which adds questionnaires. Everyone else
classifies without them. See [The study](#the-study).

Like [cosmic-canvas](https://github.com/astrohayley/cosmic-canvas), it has no
build step: static HTML, CSS and ES modules that you can host on GitHub Pages.

## Try it

```bash
npm start            # or: python3 -m http.server 8080
```

Open <http://localhost:8080/>. With no project configured it runs in **demo
mode** with 22 example galaxies and six classes (one arm, two arms, ring, shell,
stream, lens). Long tails count as streams. There are no example lenses yet, so
Lens can be picked but has no training examples to show. The AI predictions and attention maps are
made up, and 5 of the 22 are deliberately wrong. Nothing is sent to Zooniverse, and the payload that
would have been sent appears under "Last classification payload".

**Done & Talk** submits the answer, then opens the galaxy's page on the
project's Talk forum, as on zooniverse.org. It appears only for a real project, not in demo mode.

Keyboard: <kbd>1</kbd>–<kbd>6</kbd> pick a class · <kbd>Enter</kbd> submit · <kbd>E</kbd> show/hide the explanation.

## Connecting it to a Zooniverse project

### 1. Create the workflow

In the [Project Builder](https://www.zooniverse.org/lab), create a workflow
with one **Question** task (key `T0`, single answer) with one answer per class,
in the same order as `CONFIG.classes` in [`src/config.js`](src/config.js).

The annotation value is the index of the class the volunteer submitted, so the
standard Zooniverse export reads like any classification workflow. Whether
that was an accept or a reject is recorded in the metadata (see
[What gets recorded](#what-gets-recorded)). If you use a different task key,
change `CONFIG.task`. The page shows a warning if the workflow doesn't have the
expected task or the number of answers doesn't match the classes.

### 2. Upload the galaxies, and put the AI's answers on the study server

Zooniverse has the galaxies. The study server has the AI's answers and
explanations, for every model version, so a new version never changes anything on
Zooniverse. [`model/explain_colab.ipynb`](model/explain_colab.ipynb) makes a folder of
images with two manifests: `manifest.csv` (galaxies with predictions) and
`gold_manifest.csv` (expert-labelled galaxies, without their labels). Its last
step runs [`scripts/upload_subjects.py`](scripts/upload_subjects.py),
which lists the manifest columns and uses the
[panoptes-python-client](https://github.com/zooniverse/panoptes-python-client).
It also runs on its own:

```bash
pip install -r scripts/requirements.txt
python3 scripts/upload_subjects.py FOLDER   # only checks the folder
python3 scripts/upload_subjects.py FOLDER --project 12345 --workflow 67890 --gold-workflow 54321
```

It uploads the galaxies that aren't there yet, then writes the AI's answers to
`FOLDER/answers/MODEL`. [`server/README.md`](server/README.md#model-versions) says how
to put those on the server. The script never makes a workflow active, and stops if
one already is.

The page matches a galaxy to its answer by the `id` in its Zooniverse metadata
(`SL0001`…). An answer is a JSON file with these fields. Only `#ai_label` is
required, and galaxies without an answer are skipped. The demo subjects have the same
fields in their metadata.

| Field | Example | Notes |
|---|---|---|
| `#ai_label` | `ring` | The model's predicted class |
| `#ai_confidence` | `0.91` | Falls back to the label's entry in `#ai_probabilities` |
| `#ai_probabilities` | `{"ring":0.91,"shell":0.09}` | Confidence in every class |
| `#ai_saliency` | `SL0001.png` | The heat map, a file next to this one: a transparent PNG the same size as the image |
| `#ai_examples` | `[{"url":"…","label":"ring"},{"url":"…","label":"shell"}]` | For each class, the training galaxies nearest this one in the model's feature space. A class without examples can't be drilled into |
| `#ai_model` | `second-look-v2` | Stored with each classification. Never shown, so nobody can tell that their model was updated |

List the model's classes in `CONFIG.classes`, keyed by the raw label in
`#ai_label`, with a display name and a silhouette. Subjects whose AI label is
not one of these classes are skipped. A silhouette can be any single-colour SVG
or transparent PNG; the page tints it to match the theme. The silhouettes in
`assets/classes/` were made by masking out one clear example of each class,
in the style of the Tidal Tales icons, except the lens, which is drawn by hand
(`lens.svg`). `scripts/silhouette.py` does the
masking; choose the source images in `SILHOUETTE_FROM` in
`scripts/make_demo_subjects.py`.

### 3. Point the page at the project

Set `projectId` and `workflowId` in [`src/config.js`](src/config.js), or use
URL parameters:

| Parameter | Effect |
|---|---|
| `?project=12345` | Project ID (without one, the page runs in demo mode) |
| `?workflow=67890` | Workflow ID. Needed with a project; the page never picks one itself |
| `?gold=54321` | Workflow of expert-labelled galaxies, used for the first classification of each session |
| `?env=staging` | Use the Panoptes staging API |
| `?xai=on-request` \| `always` \| `never` | How explanations are offered (see below) |
| `?demo` | Force demo mode |
| `?debug` | Show the classification payload in live mode too |
| `?reset` | Forget this browser's participant ID, answers and classification count |

### 4. Set up sign-in

People can classify without signing in, but only signed-in people can be in the
study. Register an [OAuth application on Panoptes](https://panoptes.zooniverse.org/oauth/applications)
and add this page's exact URL, without parameters, as its redirect URI. The page
puts `?project=…&workflow=…` back after sign-in. Signed-in classifications carry
the volunteer's Zooniverse username in the project's exports. Then put the client ID in `CONFIG.oauthClientId`. The page uses the
implicit grant, which works from a static site without a client secret.

### 5. Deploy

Push to GitHub and enable **Settings → Pages → Deploy from a branch** (root of
the branch). `.nojekyll` is already in place.

## What gets recorded

**Zooniverse** gets the classification and nothing about the study, not even
whether the person is taking part:

```jsonc
{
  "annotations": [{ "task": "T0", "value": 3 }],      // index of the submitted class
  "metadata": {
    "workflow_version": "7.2", "started_at": "…", "finished_at": "…",
    "user_agent": "…", "user_language": "en-GB", "utc_offset": "0",
    "viewport": { "width": 1280, "height": 900 },
    "source": "second-look",
    "ai_review": {
      "decision": "reject",                   // "accept" if the AI's class was submitted
      "chosen_label": "ring",
      "ai_label": "shell", "ai_confidence": 0.58, "ai_model": "tidal-cnn-v1"
    },
    "context": {
      "unassisted": false,                    // true: classified without the AI ("decision": "unassisted")
      "gold": false,                          // true: an expert-labelled galaxy
      "assigned_workflow": "456"              // the volunteer's workflow, even when the galaxy came from the gold one
    }
  },
  "links": { "project": "123", "workflow": "456", "subjects": ["901"] },
  "completed": true
}
```

**The study server** ([`server/`](server/README.md)) gets this for each classification by
someone in the study, plus separate `consent`, `intake`, `check_in` and `withdrawal`
records:

```jsonc
{
  "id": "…", "type": "classification", "created_at": "…",
  "participant": "9f2c…",                     // pseudonym: the same for one person throughout, on any device
  "data": {
    "classification_id": "123456",            // joins this to the Zooniverse export
    "project": "123", "workflow": "456", "subjects": ["901"],
    "classification_number": 5,
    "session": { "number": 2, "position": 3, "started_at": "…",   // when its first galaxy came on screen
                 "model": "second-look-v2" },                      // the version for the whole session
    "unassisted": false, "gold": false, "assigned_workflow": "456",
    "started_at": "…", "finished_at": "…",
    "review": {                               // everything in ai_review, and:
      "explanation_mode": "on-request",
      "explanation_available": true,
      "explanation_parts": ["saliency", "probabilities", "examples"],
      "explanation_viewed": true,
      "decision_path": "after_explanation",   // or "direct"
      "time_to_decision_ms": 8421,
      "time_to_explanation_ms": 2210,         // null if never opened
      "explanation_dwell_ms": 5873,           // total time the explanation was open
      "selection_changes": 1,                 // times the volunteer picked a class
      "examples_viewed": ["shell", "ring"],   // classes drilled into, in order
      "counterfactual_viewed": true,          // opened any class other than the AI's
      "events": [                             // up to 100 interactions
        { "type": "explanation_open", "t_ms": 2210 },
        { "type": "examples_open", "t_ms": 5120, "detail": { "label": "shell", "kind": "counterfactual" } },
        { "type": "select", "t_ms": 7950, "detail": "ring" }
      ]
    },
    "questionnaires": {
      "explanation_influence": { … }          // only when an explanation was viewed
    }
  }
}
```

Each Zooniverse account has one **pseudonym**, made by the study server with a
secret key. To get it, the page passes the person's Zooniverse sign-in to the study
server, which checks it with Zooniverse and doesn't store it or the account. How it
works is in [`server/README.md`](server/README.md#pseudonyms).

Records wait in the browser until the server confirms them, so an outage delays
data instead of losing it, unless the person never comes back.

The AI's label and confidence are copied into each classification. If you
re-upload subjects with a newer model, each classification still shows which
prediction the volunteer was judging.

## The study

1. **Information sheet** ([`information-sheet.html`](information-sheet.html), the
   IRB text word for word), then two eligibility questions: living in the US, and
   aged 18 or over. Only whether both were "yes" is kept.
2. **Sign-in** with Zooniverse. Anyone not signed in only classifies. A participant
   who comes back signed out (a sign-in lasts about two hours) chooses between
   signing in and continuing without the study.
3. **Intake**, once: the AIAS-4 and familiarity with each kind of explanation.
4. **Classifying.** A session is a run of classifications with no more than 60
   minutes between one and the next. In each session:
   - the first galaxy comes from the gold workflow and is classified without the
     AI. If someone returns after a longer gap, the galaxy on screen is swapped
     for one of these;
   - after the 3rd classification come the needs check-in and the SIMS. Each is a
     `check_in` record of its own, saved once answered. Reloading the page asks
     whichever is left, unless the session has lapsed.
5. **After any classification where explanations were viewed**, one question per
   kind viewed: "To what extent did this explanation inform your classification?"

People who aren't signed in, decline, aren't eligible or leave the study still classify, including
the unassisted first galaxy and the AI afterwards. They get no questionnaires, and
no behaviour (timings, clicks, explanation use) is recorded for them. **Leave the
study** is in the header at all times, also during a questionnaire.

| Questionnaire | Scale | Source |
|---|---|---|
| AIAS-4, 4 items | 1–10 | Grassini (2023), published wording |
| Explanation familiarity, 3 items | 1–5 | Written for this study |
| Explanation influence, 1–3 items | 1–5 | Written for this study |
| Needs (autonomy, competence, relatedness), 3 items | 1–7 | Single-item needs measures, reworded in the past tense |
| SIMS, 16 items | 1–7 | Guay, Vallerand & Blanchard (2000), as reprinted in Standage et al. (2003) |

The questionnaires are in [`src/surveys.js`](src/surveys.js), and the timing is in
`CONFIG.study`. Only the raw answers are saved, so
scoring is part of the analysis. `subscale` in that file says which items belong
together. For SIMS: intrinsic is items 1, 5, 9, 13; identified 2, 6, 10, 14;
external 3, 7, 11, 15; amotivation 4, 8, 12, 16. No item is reverse-keyed.

**The gold workflow** (`CONFIG.goldWorkflowId` or `?gold=`) holds the
expert-labelled galaxies and needs the same question task. Never put the expert's
labels in its metadata, which is public. Match them by subject ID in the analysis.
Without this workflow, the first galaxy is an ordinary one with its prediction hidden.

**The study server** is set in `CONFIG.study.serverUrl`. It has the AI's answers, so
only the demo works without it. If it can't be reached, the page says so and never
shows a galaxy without its AI answer instead. Without sign-in set up, nobody is
asked to join the study and everyone only classifies.

**Groups and model versions.** The study server puts each person who joins in the
static or dynamic group, at random but keeping the groups level, for good. The page
is only told which model version to load, not the group. A session keeps the
version it started with. People outside the study get the static group's version.
The server's export has the group of every record.

**Several devices.** In a new browser, a participant signs in from the information
sheet and carries on: no repeated intake, the same session, and leaving the study
holds everywhere. For people not in the study, only the browser remembers their
choice (in `localStorage`, per account), so a new browser shows the sheet again.
For people in the study, the server knows everything the browser remembers, except
records it hasn't received yet: group, consent, questionnaires answered or still
to answer, session and model version.

## Explanation modes

`CONFIG.explanationMode` or `?xai=` sets how explanations are offered:

- `on-request` (default): a "Why?" button. Use it to measure who asks for an explanation and when.
- `always`: the explanation is open from the start.
- `never`: no explanation, only the class choice (a control condition).

Every classification records its mode. You can run a between-subjects
comparison by giving different groups different links.

## Development

```bash
npm install
npx playwright install chromium   # or set CHROMIUM_PATH to an existing Chromium
npm test                          # unit + browser tests (Panoptes is mocked)
python3 -m unittest discover tests
python3 scripts/make_demo_subjects.py path/to/images   # rebuild the demo from <class><number>.jpg files
```

| Path | Purpose |
|---|---|
| `index.html`, `styles.css` | Page shell and styling |
| `src/config.js` | Everything a project is expected to change |
| `src/app.js` | UI, subject queue and submission flow |
| `src/ai-server.js`, `src/ai.js` | Gets the AI's answers from the study server, and parses them |
| `src/classification.js` | Decision/explanation timing and the Panoptes payload |
| `src/panoptes.js` | Panoptes API client and OAuth sign-in |
| `src/surveys.js`, `src/survey-view.js` | Questionnaire items, scoring and form |
| `src/study-view.js`, `information-sheet.html` | Information sheet, eligibility and sign-in screens |
| `src/study-log.js` | Sends study records to the study server |
| `server/` | The study server, and how to install it |
| `src/participant.js` | Enrolment, intake answers and sessions, per account |
| `src/demo.js`, `src/demo-data.js`, `demo/morphology/` | Offline demo subjects (images and made-up predictions) |
| `assets/classes/` | Class silhouettes (made by `scripts/silhouette.py`) |
| `scripts/` | Subject upload (panoptes-client) and demo generation |
| `tests/` | `node:test` unit and Playwright browser tests, plus Python tests for the upload script |

## Related

- [cosmic-canvas](https://github.com/astrohayley/cosmic-canvas): no-build brush-tool custom front end (this repo follows its Panoptes/OAuth approach)
- [SJH_IFE_time-distance](https://github.com/somusset/SJH_IFE_time-distance): Streamlit custom front end
- [panoptes-python-client](https://github.com/zooniverse/panoptes-python-client)
