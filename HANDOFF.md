# Handoff: Second Look

Where this project stands, and what to do next. Written for whoever picks it
up next, including a fresh Claude Code session that has none of the earlier
conversation. Read this first, then `README.md` for how the app works.

Last updated: 27 December 2026.

## 1. What this is

**Second Look** is a custom Zooniverse front end for a research study on AI
oversight and motivation. A volunteer sees a galaxy image and the class an AI
gave it. They either keep the AI's choice or pick another class. If they want,
they can open an explanation:

- **Heat map:** which areas counted towards the AI's answer. Don't say "where the
  AI looked" (Malik, 29 December 2026).
- **Confidence:** the AI's confidence in each class.
- **Nearest examples:** for any class, the training galaxies most like this
  one. "Why Ring?" for the AI's pick, "Why not Shell?" for other classes.

Every interaction is logged, and the record goes to Zooniverse as part of the
classification.

The six classes were set by the subject matter expert:
**One arm, Two arms, Ring, Shell, Stream, Lens**. The expert merged the earlier
"Long tail" class into Stream and added Lens. They are configured in
`src/config.js`, in that order, which must match the workflow's answers.

## 2. The study

- **Who:** Zooniverse volunteers and Prolific crowdworkers. Prolific workers
  have a daily quota they must reach to be paid, and can keep classifying after
  it. The quota resets each day; there is no carry-over. The quota number isn't
  fixed yet, because it depends on Zooniverse data.
- **Design:** two conditions, **static** and **dynamic** model performance,
  over about **two weeks**. In the static condition the model stays the same;
  in the dynamic condition it is periodically fine-tuned on the labels
  participants submit. Participants contribute as many sessions and classifications as
  they like.
- **Analysis plan:** a three-level linear mixed model, with classifications
  within days within participants, keeping classification-level data rather
  than averaging it. Most oversight outcomes are yes/no (for example, accepted
  a wrong AI answer), so a logistic mixed model (`glmer`) is likely needed.
  Power analysis was discussed: G*Power can only approximate this design, and a
  simulation with `simr` in R is recommended. Condition is assigned per person,
  so power depends mainly on the number of participants.
- **Study flow (Malik, 25 December 2026; built).** Information sheet, eligibility
  (US resident, 18+), sign-in, then AIAS-4 and explanation familiarity. In each
  session (gaps of up to 60 minutes): the first galaxy is gold-labelled and
  unassisted, and the needs items and SIMS follow the 3rd classification. Those two
  are records of their own, not part of the classification (30 December 2026), and
  only raw answers are saved, never averages. Each
  kind of explanation viewed gets an "inform your classification" question.
  People can leave at any time; they, and anyone not in the study, only classify.
  Details are in `README.md`, "The study".
- **The study is not open. Don't launch it** (set a project or workflow in
  `src/config.js`, or activate a workflow) until Malik says so. The study server
  is connected for testing (30 December 2026), so anyone with the full test link
  below can join. The plain page stays in demo mode and sends nothing.
- **Before launch, delete the test records** from the study server, and discard the
  test classifications on Zooniverse.
- **NEVER set the Zooniverse workflow to active** until Malik says the study is
  launching, which is still a ways off (Malik, 29 December 2026). The
  collaborator has already made a workflow for it in the actual project. While
  it's inactive we can test it, and those classifications are thrown away. No
  code may activate it, and the page must always be given its workflow ID.
- **Zooniverse IDs (checked 29 December 2026).** Project 34105 (Galaxy Zoo: What
  the Shell?). It is live, with another team workflow active in it (32310,
  Classify Shells): never touch that one. Ours are 33660 (with the AI) and 33509
  (gold), both inactive, with the right question and answers,
  and retirement after 15 classifications. Test with
  `?project=34105&workflow=33660&gold=33509`; putting the IDs in
  `src/config.js` would take the public page out of demo mode.
- **Sign-in is registered** (29 December 2026) and its client ID is in
  `src/config.js`. It isn't a secret, and it leaves the page in demo mode.
- **Before launch:** Zooniverse has to approve the front end with its CFE Core
  Requirements Checklist. Then fill in the "External Workflow" section of
  workflow 33660, which sends volunteers here from the project page.
- **Galaxies and manifest (Malik, 29 December 2026).** The study uses the
  collaborator's dataset. The 1,067 galaxies that weren't training data are shown
  with the AI in the pilot, and the 319 labelled ones are the gold set, in a
  second workflow that Malik can create (both confirmed). The manifest has each galaxy's ID, name,
  base, minmask and heat map images, RA, Dec, prediction, confidence in every
  class, and the IDs of its nearest examples. Columns: `scripts/upload_subjects.py`.
- **No Prolific (Malik, 29 December 2026).** This project doesn't use it, and it
  isn't in the IRB. Ignore the older Prolific plans elsewhere in this file.
- **Conditions are assigned at random** (Malik, 29 December 2026; built 31
  December). The study server does it when someone joins, keeps the two groups level
  in size, and never tells the page the group, only the model version. The version
  is recorded but **never shown to volunteers** (Malik, 31 December 2026).
- **Don't keep anything about participants only in the browser** (Malik, 31
  December 2026). The study server is the source; the browser has a copy.
- **To do later:** the tutorial that the information sheet mentions.
- **To do later:** let volunteers see the minmask image (Malik, 29 December
  2026: probably yes, not urgent). It's uploaded as each subject's second image.
- **Where data goes (Malik, 25 December 2026; built).** Zooniverse gets plain
  classifications. Consent, questionnaires and behaviour go only to the study
  server on the UMN VM, as the information sheet promises. The code is in
  `server/`; it was installed on the VM and tested from off campus on 27 December
  2026. Its address is in `src/config.js`. Records carry a pseudonym and the
  Zooniverse classification ID, never the username.
- **Pseudonyms (Malik, 27 December 2026; built).** One per Zooniverse account for
  the whole study, on any device, so people can be followed over time. The server
  makes them with a secret key that must never change or be lost.
- **Open questions on the information sheet** (it is shown word for word):
  - It mentions a tutorial, which doesn't exist.
  - It says questions come at the *start* of some sessions, not after the 3rd
    classification, and doesn't mention the explanation questions or that
    interactions are logged.
  - It says participants aren't paid, which rules out the Prolific plan above.
- **Removed (15 December 2026):** the check-in quiz questions about the
  explanations (spot the real heat map, confidence scores, "Why not?" set).
  Domain-learning multiple-choice questions were drafted but never built, and
  are also dropped.
- **Privacy:**
  - Store pseudonyms only. Prolific IDs are pseudonyms and are fine to store.
  - Avoid Zooniverse usernames.
  - Get informed consent and ethics approval before collecting data.

## 3. What's built

The app is static HTML, CSS and ES modules, with no build step.

- **Live demo:** <https://malikkhadar.github.io/zooniverse_motivation/>. Add
  `?reset` to start as a new participant. GitHub Pages deploys from the branch
  `claude/zooniverse-ai-classification-frontend-rv646z`, root folder. The repo
  must stay **public** for Pages to work on a free plan; making it private took
  the site down once.
- **Demo mode** runs when no project is configured. It uses the expert's
  example images in `demo/morphology/` with **made-up** predictions and heat
  maps from `scripts/make_demo_subjects.py`. Those heat maps trace visible
  structure and are much cleaner than a real model's; see section 6. The demo
  has no lens images, because the repo is public and the collaborator's images
  may not be cleared, so Lens has no training examples there.
- **Live mode:** `?project=ID&workflow=ID`. It fetches subjects from Panoptes
  (`GET /api/subjects/queued`) and posts classifications
  (`POST /api/classifications`). The gold workflow is `&gold=ID`.
  **Sign-in is required for the study only** (Malik, 27 December 2026). People who
  aren't signed in get the version without questionnaires. The code is ready (OAuth
  implicit grant), but it needs an OAuth app registered on Panoptes and its
  client ID in `CONFIG.oauthClientId`. Without it there is no study. Signed-in classifications carry the Zooniverse username in exports.
- **Talk:** "Done & Talk" submits, then opens the galaxy's Talk page. It replaced
  a link that let people read Talk before answering.
- **The AI's answers come from the study server (Malik, 31 December 2026; built).**
  Zooniverse only has the galaxies: base and minmask images, ID, name, RA, Dec.
  The server has a folder per model version with a JSON file and a heat map for
  each galaxy ID. The fields are in `README.md`, step 2. No model runs in the browser.
  If the server is down, the page says the AI can't be reached; it must never show
  galaxies without the AI instead, because that changes what participants experience.
- **Explanation modes:**
  - `?xai=on-request` (the default) opens the explanation behind a button.
  - `?xai=always` shows it from the start.
  - `?xai=never` hides it, which gives a no-AI-explanation control.
- **Heat map control:** a single on/off switch with the overlay at a fixed 60%
  opacity. There is no opacity slider, by request.

### Code map

| Path | What |
|---|---|
| `index.html`, `styles.css` | Page and styles |
| `src/app.js` | Main loop: load, review, submit, check-ins |
| `src/config.js` | Everything a team is meant to change |
| `src/ai-server.js`, `src/ai.js` | Gets the AI's answers from the study server, and parses them |
| `src/classification.js` | Interaction tracking and the classification payload |
| `src/panoptes.js` | Panoptes API client and OAuth |
| `src/participant.js` | Enrolment, intake answers and sessions (`localStorage`, per account) |
| `src/surveys.js`, `src/survey-view.js` | Questionnaires |
| `src/study-log.js`, `server/` | Sending study records, and the server that stores them, assigns groups and has the AI's answers |
| `src/study-view.js`, `information-sheet.html` | Information sheet, eligibility and sign-in screens |
| `src/demo.js`, `src/demo-data.js` | Demo subjects (`demo-data.js` is generated) |
| `scripts/` | Subject upload, demo generation, class silhouettes |
| `tests/` | Unit and Playwright browser tests (JavaScript), and upload-script tests (Python) |

### Running and testing

```bash
npm install
npm start                          # http://localhost:8080
npm test                           # 66 tests, unit + browser; all pass as of this handoff
python -m unittest discover tests  # upload script and study server
```

On some machines Playwright needs `CHROMIUM_PATH=/path/to/chromium`; on
Malik's laptop, the installed Chrome works. GitHub
Actions runs both test suites on every push.

## 4. What changed most recently, and why it matters

1. **New dataset.** The collaborator's full image set, with their manual
   classifications, is on Malik's computer at
   `~/Downloads/malik_collaborator_2026-12-10`. It defines the classes and is
   what the model should learn. It was inspected on 16 December 2026; see step 1.
2. **We have to train our own model.** There are no Galaxy Zoo decision-tree
   votes for these images, only the expert's yes/no per class.
3. **Zoobot still works: fine-tune it.** Zoobot's encoder was pretrained on
   Galaxy Zoo decision-tree votes, but fine-tuning does **not** need such
   labels. Zoobot 2.9.0's `zoobot.pytorch.training.finetune` has
   `FinetuneableZoobotClassifier(name=..., num_classes=6, label_col='label')`,
   which trains with plain cross-entropy on one class label per image. Only
   `FinetuneableZoobotTree` uses decision-tree votes. With a small,
   single-labeller dataset, fine-tuning a pretrained encoder should beat
   training from scratch by a wide margin.

## 5. Next steps

### Step 1: Inspect the dataset (done, 16 December 2026)

All 2,772 JPEGs decode, with no missing files or exact duplicates. They are
1,386 galaxies, each with a colour image and a "minmask" version (grayscale,
processed to bring out faint structure).

| Class | Key | DESI | Euclid | Total |
|---|---|---|---|---|
| One arm | `onearm` | 26 | 27 | 53 |
| Two arms | `twoarm` | 25 | 25 | 50 |
| Ring | `ring` | 35 | 41 | 76 |
| Shell | `shell` | 30 | 31 | 61 |
| Stream (with long tails) | `stream` | 25 | 28 | 53 |
| Lens | `lens` | 0 | 26 | 26 |
| **Total** | | 141 | 178 | **319** |

- **Manifest:** `~/Downloads/second_look_manifest.csv`, with columns
  `path,minmask_path,label,survey,name,ra,dec`. Keep it out of this repo.
- **Gold labels:** the 319 galaxies in the table. Malik decided (16 December
  2026) to treat these as the gold standard. All scoring uses only these.
- **Neighbours:** another 1,067 galaxies (530 DESI, 537 Euclid), found by the
  collaborator with an embedding search. **Not training data** (confirmed with
  the collaborator, 18 December 2026). Train only on the labelled folders. The
  first model was mistakenly trained with each neighbour given the class of its
  closest labelled galaxy, and was replaced by Version 1. The neighbours stay in
  `second_look_data.zip` (`tier` column), and the notebooks skip them.
- **Lens exists only in Euclid.** A model could learn "Euclid-looking" as part
  of Lens and will never see a DESI lens. Report results per survey, and ask the
  expert whether Lens should be offered on DESI images.
- **Labels came from separate yes/no passes per class.** Two galaxies got yes
  for two classes, and the collaborator assigned each to one folder. The "no"
  decisions are in `classification_snapshot.json`.
- **One DESI ring marked yes was not exported.** Ask the collaborator.

### Step 2: Fine-tune a six-class model

**Decided 30 December 2026:** use Zoobot's own package and default settings, because
the goal is a solid, standard method and not the best accuracy. Don't tune it, and
tell Malik before departing from a default. `model/finetune_colab.ipynb` follows
Zoobot's multi-class example, in Colab. The images are in
`~/Downloads/second_look_data.zip`; keep that out of this repo.

- The 319 labelled galaxies are split 70/10/20 into train, validation and test,
  which are Zoobot's default shares.
- **Differences from the defaults:** the split is random *within each class*, so that
  Lens is in every part, and the batch size is 32, as in Zoobot's examples. The
  default of 256 would silently train on nothing, because incomplete batches are
  dropped and there are only 223 training images.
- Predictions are one pass per galaxy, with no averaging over rotations.

**Version 2** was trained this way on 30 December 2026. Malik reports about 90%
accuracy on the test galaxies; the exact scores are in its `README.md` in Drive.
Version 1 used our own training
code: top 2 blocks only, class weights, label smoothing and scores averaged over 8
rotations. It got 286 of 319 right in cross-validation. Its record and code stay in
Malik's Drive, but it isn't used in the study.

**Model records** live in Malik's Google Drive, in
`research/Papers/MotivAItion/Models`. Each model has a `Version N` folder with
`code`, `accuracy`, `training`, `explanations` and a `README.md` saying what went
into it. Data exports go in dated folders under `Data`, and `CHANGELOG.md` has one
entry per version. The notebooks write all of this. Every update of the dynamic
condition's model is a new version, trained with the same settings.


### Step 3: Generate explanations for every subject

Volunteers see the AI on galaxies it **wasn't trained on**. Their explanations are
made ahead of time in Colab with `model/explain_colab.ipynb`, which writes the
manifests and uploads them. Its trial mode does 24 galaxies. An earlier trial with
Version 1 on the old demo's galaxies was checked on 25 December 2026; the
trial of 24 with Version 2 is on Zooniverse, with all 319 gold galaxies (subject sets
149228 and 149227), and was checked in the app on 30 December 2026. For the full
run, set `TRIAL = False`; the upload keeps the 24 and adds the rest.

- **Probabilities:** softmax over the six outputs. The label is the top class. They
  aren't calibrated, so don't claim "73% confident" means right 73% of the time.
- **Heat maps:** standard Grad-CAM on the encoder's last block, from the
  `pytorch-grad-cam` library, saved as a transparent PNG at the image's size.
  - A hand-written HiResCAM on the 14x14 block was tried first and dropped: its
    maps were small blotches that missed the features, and some were blank.
  - Use established libraries for explanations, so they can be cited.
  - Known quirk: some Ring maps highlight empty sky. This is accepted. The
    model is meant to be imperfect, so take the standard path and don't tune.
  - Zoobot zooms in 1.2x and crops the edges of every image, so the map covers only
    the part the AI saw. The colours and transparency are ours, not the library's.
- **Nearest examples:** only galaxies the model was trained on. Use the encoder's embeddings (pooled features before
  the head). For each subject and each class, take the *k* nearest **training**
  images of that class. We use 3. The manifest lists their IDs, and the upload
  turns those into the web addresses of the gold galaxies' images on Zooniverse.

### Step 4: Upload to Zooniverse

- Use the last step of the notebook, or `scripts/upload_subjects.py`, once we have
  the project and workflow IDs. The workflow needs a
  single-answer question task `T0` whose answers are the six classes, in config
  order.
- It also saves the AI's answers as a zip, to put on the study server
  (`server/README.md`, "Model versions"). The 24 trial galaxies from 30 December
  (subject set 149228) were uploaded with the AI's answers inside; unlink that set.
- Then open the app with `?project=…&workflow=…`.
- **Never put the expert's true labels, or which predictions are deliberately
  wrong, in subject metadata.** Metadata is publicly readable through the API.
  The `#` prefix only hides fields in Zooniverse's own interface.

### Step 5: The dynamic condition

**Built (31 December 2026):** group assignment, and model versions on the study
server. Changing `dynamic` in the server's `versions.json` gives that group a new
version from each person's next session.

**Not built:** the notebook for steps 1 and 2 below. Each update repeats this cycle:

1. Export the new classifications from Zooniverse, and combine them into one label
   per galaxy.
2. Fine-tune with the same settings. Score every version on the same 64 test galaxies.
3. Run `model/explain_colab.ipynb` for the galaxies that still need labels.
4. Put the new folder on the study server and point `dynamic` at it.

**To settle with the collaborator:** how many people classify each galaxy, what
counts as agreement, what happens to galaxies without it, how often to update,
whether only the dynamic group's labels are used, whether the groups share
galaxies (one workflow or two), and whether each update starts from the original
Zoobot (suggested) or the previous version.

Volunteers see the AI's answer before labelling, so its mistakes can end up in its
own training data. That is a limitation to report.

## 6. Notes from earlier discussions

- **Heat map realism.** A simulated Grad-CAM mockup on the demo images showed
  soft blobs mostly on the galaxy core, sometimes on neighbouring stars, rarely
  tracing the feature. Real maps may be better or worse. If they mostly say
  "the middle", heat maps may help volunteers little; that's worth knowing
  before relying on a heat-map condition.
- **Explainability tool choice:**
  - **Grad-CAM or HiResCAM is the recommendation:** fast enough for every
    subject and every checkpoint, readable by the public, and standard for
    Zoobot's CNNs.
  - **SHAP** is slower, sensitive to the choice of baseline, and shows
    negative areas, which would need a two-colour overlay.
  - **Occlusion** is a good cross-check.
  - **LIME** is not recommended.
- **Subject selection.** `/subjects/queued` uses Zooniverse's own selection.
  It's random for anonymous users, and unseen-first for signed-in ones. The app
  can't choose specific galaxies per person unless subjects are split into
  separate subject sets or workflows.
- **Private projects.** If the Zooniverse project is private during the study,
  anonymous requests fail, and participants would need to sign in as testers.
  Agree on this with the Zooniverse team.
- **The UMN VM** (RHEL 9) already serves pages through nginx.
  - Campus traffic falls in a firewalld zone called `Campus`, which needed
    ports 80 and 443 opened separately from `public`.
  - Still to do:
    - HTTPS with Certbot (from EPEL);
    - `setsebool -P httpd_can_network_connect 1` if nginx proxies to an API;
    - the study server (`server/README.md` has the steps), then its address in
      `CONFIG.study.serverUrl`. Port 443 must be reachable from off campus.
- **Not built yet:**
  - recording Prolific IDs from Prolific's URL parameters
    (`PROLIFIC_PID`, `STUDY_ID`, `SESSION_ID`);
  - daily quota tracking and the completion redirect to Prolific;
  - the notebook that turns volunteers' labels into the next model (step 5).

## 7. Conventions

- Work on the branch `claude/zooniverse-ai-classification-frontend-rv646z`;
  GitHub Pages deploys from it.
- Run `npm test` before pushing.
- Keep `README.md` in step with behaviour changes.
- Don't commit the dataset or large model files to this repo. It is public,
  and the images may not be cleared for publication.
