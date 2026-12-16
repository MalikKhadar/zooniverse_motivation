# Handoff: Second Look

Where this project stands, and what to do next. Written for whoever picks it
up next, including a fresh Claude Code session that has none of the earlier
conversation. Read this first, then `README.md` for how the app works.

Last updated: 16 December 2026.

## 1. What this is

**Second Look** is a custom Zooniverse front end for a research study on AI
oversight and motivation. A volunteer sees a galaxy image and the class an AI
gave it. They either keep the AI's choice or pick another class. If they want,
they can open an explanation:

- **Heat map:** where the AI looked.
- **Confidence:** the AI's confidence in each class.
- **Nearest examples:** for any class, the training galaxies most like this
  one. "Why Ring?" for the AI's pick, "Why not Shell?" for other classes.

Every interaction is logged, and the record goes to Zooniverse as part of the
classification.

The six classes are tidal features (as in Tidal Tales / What the Shell):
**Long tail, One arm, Two arms, Ring, Shell, Stream**. They are configured in
`src/config.js`, in that order, which must match the workflow's answers.

## 2. The study

- **Who:** Zooniverse volunteers and Prolific crowdworkers. Prolific workers
  have a daily quota they must reach to be paid, and can keep classifying after
  it. The quota resets each day; there is no carry-over. The quota number isn't
  fixed yet, because it depends on Zooniverse data.
- **Design:** two conditions, **static** and **dynamic** model performance,
  over about **two weeks**. In the static condition the model stays the same;
  in the dynamic condition it changes over the period (better or worse
  checkpoints). Participants contribute as many sessions and classifications as
  they like.
- **Analysis plan:** a three-level linear mixed model, with classifications
  within days within participants, keeping classification-level data rather
  than averaging it. Most oversight outcomes are yes/no (for example, accepted
  a wrong AI answer), so a logistic mixed model (`glmer`) is likely needed.
  Power analysis was discussed: G*Power can only approximate this design, and a
  simulation with `simr` in R is recommended. Condition is assigned per person,
  so power depends mainly on the number of participants.
- **Questionnaires that stay in the app:**
  - AI skepticism, six items, on the first visit.
  - A needs check-in (autonomy, competence, relatedness, one item each) after
    every 5th classification.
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
  structure and are much cleaner than a real model's; see section 6.
- **Live mode:** `?project=ID&workflow=ID`. It fetches subjects from Panoptes
  (`GET /api/subjects/queued`) and posts classifications
  (`POST /api/classifications`). Anonymous classifications are accepted.
  OAuth sign-in (implicit grant) is optional and needs an OAuth app registered
  on Panoptes.
- **The model output is read from subject metadata.** No model runs in the
  browser:

  | Key | Content |
  |---|---|
  | `#ai_label` | predicted class (required) |
  | `#ai_confidence` | e.g. `0.91` |
  | `#ai_probabilities` | JSON `{"ring":0.88,"shell":0.07,…}` |
  | `#ai_saliency` | index into the subject's `locations` (an uploaded PNG), or a URL |
  | `#ai_examples` | JSON `[{"url":"…","label":"ring"}, …]`, a few nearest training galaxies per class |
  | `#ai_model` | model or checkpoint name |

  `scripts/upload_subjects.py` uploads subjects from a CSV in this format,
  using `panoptes-client`; see `scripts/example_predictions.csv`.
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
| `src/ai.js` | Parses the AI metadata |
| `src/classification.js` | Interaction tracking and the classification payload |
| `src/panoptes.js` | Panoptes API client and OAuth |
| `src/participant.js` | Anonymous participant ID and check-in schedule (`localStorage`) |
| `src/surveys.js`, `src/survey-view.js` | Questionnaires |
| `src/demo.js`, `src/demo-data.js` | Demo subjects (`demo-data.js` is generated) |
| `scripts/` | Subject upload, demo generation, class silhouettes |
| `tests/` | Unit and Playwright browser tests (JavaScript), and upload-script tests (Python) |

### Running and testing

```bash
npm install
npm start                          # http://localhost:8080
npm test                           # 31 tests, unit + browser; all pass as of this handoff
python -m unittest discover tests  # upload script
```

On some machines Playwright needs `CHROMIUM_PATH=/path/to/chromium`. GitHub
Actions runs both test suites on every push.

## 4. What changed most recently, and why it matters

1. **New dataset.** The collaborator's full image set, with their manual
   classifications, is on Malik's computer at
   `~/Downloads/malik_collaborator_2026-12-10`. No earlier session has looked
   inside it, so its layout (folders per class, a labels file, file names) is
   still unknown.
2. **We have to train our own model.** There are no Galaxy Zoo decision-tree
   votes for these images, only one expert label per image.
3. **Zoobot still works: fine-tune it.** Zoobot's encoder was pretrained on
   Galaxy Zoo decision-tree votes, but fine-tuning does **not** need such
   labels. Zoobot 2.9.0's `zoobot.pytorch.training.finetune` has
   `FinetuneableZoobotClassifier(name=..., num_classes=6, label_col='label')`,
   which trains with plain cross-entropy on one class label per image. Only
   `FinetuneableZoobotTree` uses decision-tree votes. With a small,
   single-labeller dataset, fine-tuning a pretrained encoder should beat
   training from scratch by a wide margin.

## 5. Next steps

### Step 1: Inspect the dataset

- Count images per class, and check image sizes and formats.
- Look for duplicates, unreadable files and anything unlabelled.
- Write a manifest CSV (`path,label`) using the label keys in `src/config.js`:
  `longtail, onearm, twoarm, ring, shell, stream`.
- Report class imbalance. One arm and Two arms were the rarest in the small
  demo sample (3 and 2 images).

### Step 2: Fine-tune a six-class model

```python
from zoobot.pytorch.training import finetune
model = finetune.FinetuneableZoobotClassifier(
    name='hf_hub:mwalmsley/zoobot-encoder-convnext_nano',  # or a larger ConvNeXt
    num_classes=6,
    label_col='label',
)
```

- **Split** train/validation/test with stratification by class. Keep the test
  set untouched.
- **Imbalance:** use `class_weights` or resampling. Report per-class accuracy
  and a confusion matrix, not only overall accuracy.
- **Model choice:** prefer a ConvNeXt encoder, because it's a plain CNN and
  Grad-CAM works cleanly on it. Images are usually 224 px.
- **Hardware:** a GPU helps a lot. Check whether Malik's computer has one, or
  use a university cluster.
- **Network:** the weights download from Hugging Face (`huggingface.co`). This
  was blocked in the cloud sessions.
- Save checkpoints with clear names. The dynamic condition needs several (see
  step 5).

### Step 3: Generate explanations for every subject

- **Probabilities:** softmax over the six outputs. The label is the top class.
- **Heat maps:** Grad-CAM, preferably HiResCAM, via `pytorch-grad-cam` or
  Captum.
  - The final ConvNeXt stage is a 7×7 grid, which is very coarse for thin
    streams and shells. Try the stage before it (14×14).
  - Save each map as a **transparent PNG at the image's size**, so the app can
    lay it over the image.
  - Sanity-check a sample against occlusion sensitivity.
  - Expect blobs on the bright core, not neat outlines. A simulated mockup
    showed this; see section 6.
- **Nearest examples:** use the encoder's embeddings (pooled features before
  the head). For each subject and each class, take the *k* nearest **training**
  images of that class, with *k* about 3–6. The training images must be hosted
  at public URLs the app can load.
- **Output:** write the CSV format of `scripts/example_predictions.csv`.

### Step 4: Upload to Zooniverse

- Use `scripts/upload_subjects.py` (try `--dry-run` first) once the Zooniverse
  team provides the project and workflow IDs. The workflow needs a
  single-answer question task `T0` whose answers are the six classes, in config
  order.
- Then open the app with `?project=…&workflow=…`.
- **Never put the expert's true labels, or which predictions are deliberately
  wrong, in subject metadata.** Metadata is publicly readable through the API.
  The `#` prefix only hides fields in Zooniverse's own interface.

### Step 5: Decide how the dynamic condition gets its predictions (not built)

Subject metadata holds **one** prediction per subject, but the design needs the
prediction to depend on condition and day. There are two options:

- **(a) Store every checkpoint's output in metadata,** keyed by version, and
  have the page pick one by condition and day. Simple, but all checkpoints must
  exist before launch, and metadata grows.
- **(b) Serve predictions from the UMN VM,** looked up by subject ID, condition
  and day. More flexible, and keeps model output off Zooniverse. It needs a
  small API on the VM.

**(b) is the earlier recommendation.**

Either way the app needs new code:

- assign a condition per participant;
- work out the study day;
- fetch or select the matching prediction;
- record the condition and checkpoint in each classification.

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
    - the backend API itself.
  - The hostname is in Malik's VM request, and is left out here because this
    repo is public.
- **Not built yet:**
  - recording Prolific IDs from Prolific's URL parameters
    (`PROLIFIC_PID`, `STUDY_ID`, `SESSION_ID`);
  - daily quota tracking and the completion redirect to Prolific;
  - condition assignment;
  - prediction selection by day (step 5).

## 7. Conventions

- Work on the branch `claude/zooniverse-ai-classification-frontend-rv646z`;
  GitHub Pages deploys from it.
- Run `npm test` before pushing.
- Keep `README.md` in step with behaviour changes.
- Don't commit the dataset or large model files to this repo. It is public,
  and the images may not be cleared for publication.
