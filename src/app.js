import { CONFIG, LABEL_NAMES, CLASS_LABELS } from './config.js';
import { parsePrediction, subjectImage } from './ai.js';
import { fetchCurrentModel, fetchAnswer } from './ai-server.js';
import { ReviewTracker, buildClassification, answerIndex, withoutBehaviour } from './classification.js';
import { PanoptesClient, Auth } from './panoptes.js';
import { DEMO_PROJECT, DEMO_WORKFLOW, DEMO_SUBJECTS } from './demo.js';
import { Participant, randomId } from './participant.js';
import { StudyLog, fetchStudyState } from './study-log.js';
import { AIAS4_SURVEY, FAMILIARITY_SURVEY, NEEDS_SURVEY, SIMS_SURVEY, followUpSurvey } from './surveys.js';
import { runSurvey } from './survey-view.js';
import { showInfoSheet, askEligibility, showIneligible, showSignIn } from './study-view.js';

const EXPLANATION_MODES = ['on-request', 'always', 'never'];
const ADVANCE_DELAY_MS = 900;
const SESSION_CHECK_MS = 30_000;

const auth = new Auth({ storageKey: `${CONFIG.source}:token` });
auth.restoreSearch();

const params = new URLSearchParams(window.location.search);
const projectId = params.get('project') || CONFIG.projectId;
const settings = {
  projectId,
  workflowId: params.get('workflow') || CONFIG.workflowId,
  goldWorkflowId: params.get('gold') || CONFIG.goldWorkflowId,
  environment: params.get('env') || CONFIG.environment,
  explanationMode: EXPLANATION_MODES.includes(params.get('xai')) ? params.get('xai') : CONFIG.explanationMode,
  demo: params.has('demo') || !projectId,
  debug: params.has('debug'),
};

function localStore() {
  try { return window.localStorage; } catch (_) { return null; }
}

/**
 * Records are kept per Zooniverse account, so people sharing a browser don't
 * share a place in the study. Before sign-in there is one record without an
 * account, which the account takes over.
 */
const PARTICIPANT_KEY = `${CONFIG.source}:participant:${settings.demo ? 'demo' : settings.projectId}`;

function participantFor(userId) {
  return new Participant({
    storageKey: userId ? `${PARTICIPANT_KEY}:${userId}` : PARTICIPANT_KEY,
    storage: localStore(),
    sessionGapMs: CONFIG.study.sessionGapMinutes * 60_000,
  });
}

/** The study status of every account that has signed in on this browser. */
function accountStatusesHere() {
  try {
    const storage = localStore();
    return Object.keys(storage || {})
      .filter(key => key.startsWith(`${PARTICIPANT_KEY}:`))
      .map(key => JSON.parse(storage.getItem(key))?.status ?? null);
  } catch (_) {
    return [];
  }
}

let participant = participantFor(null);
if (params.has('reset')) participant.reset();

const studyLog = new StudyLog({
  serverUrl: settings.demo ? '' : CONFIG.study.serverUrl,
  storageKey: `${CONFIG.source}:outbox`,
  storage: localStore(),
});
/** Asked in this order, once per session. */
const CHECK_IN = [NEEDS_SURVEY, SIMS_SURVEY];

/** The study needs sign-in, and somewhere private to send the answers. */
const studyAvailable = settings.demo || Boolean(CONFIG.study.serverUrl && CONFIG.oauthClientId);

/** Aborted when the volunteer leaves the study, which closes any open questionnaire. */
const leaving = new AbortController();

const client = new PanoptesClient({ environment: settings.environment, getToken: () => auth.token });

const $ = (id) => document.getElementById(id);

const state = {
  project: null,
  workflow: null,
  queue: [],
  seen: new Set(),
  // { subject, workflow, tracker, selected, prediction, gold }; prediction is
  // null when the volunteer classifies unassisted
  current: null,
  goldQueue: [],
  goldWorkflow: null,
  model: null, // the model version for this session
  busy: false,
  stats: { accept: 0, reject: 0, unassisted: 0 },
};

/* ---------- Data sources ---------- */

const demoSource = {
  async load() {
    return { project: DEMO_PROJECT, workflow: DEMO_WORKFLOW };
  },
  async nextBatch() {
    // Cycle through the demo subjects forever.
    return DEMO_SUBJECTS.map(s => ({ ...s }));
  },
  async nextGoldBatch() {
    return DEMO_SUBJECTS.slice(-3).reverse();
  },
  async submit() { return 'demo'; },
};

const panoptesSource = {
  async load() {
    const project = await client.getProject(settings.projectId);
    if (!CONFIG.study.serverUrl) throw new Error('No study server is set (CONFIG.study.serverUrl), so there are no answers from the AI.');
    // Never guess: another of the project's workflows may be live with volunteers.
    if (!settings.workflowId) throw new Error('No workflow is set (workflowId).');
    const workflow = await client.getWorkflow(settings.workflowId);
    if (settings.goldWorkflowId) {
      state.goldWorkflow = await client.getWorkflow(settings.goldWorkflowId);
      checkWorkflow(state.goldWorkflow);
    } else {
      showWarning('No workflow of expert-labelled galaxies is set (goldWorkflowId), so the first ' +
        'classification of each session uses an ordinary galaxy.');
    }
    return { project, workflow };
  },
  async nextBatch() {
    const subjects = await client.getQueuedSubjects(state.workflow.id, CONFIG.subjectBatchSize);
    return subjects.filter(s => !state.seen.has(String(s.id)));
  },
  async nextGoldBatch() {
    if (!state.goldWorkflow) return [];
    const subjects = await client.getQueuedSubjects(state.goldWorkflow.id, 3);
    return subjects.filter(s => !state.seen.has(String(s.id)));
  },
  async submit(classification) {
    const created = await client.createClassification(classification);
    return created.classifications?.[0]?.id ?? null;
  },
};

const source = settings.demo ? demoSource : panoptesSource;

/* ---------- The AI's answers ---------- */

const AI_UNAVAILABLE = "We can't reach the AI right now. Please try again later.";

/**
 * The model version to show. It is chosen when a session starts and stays the
 * same until the next one. The study server decides for people in the study.
 */
async function modelFor(place) {
  if (settings.demo) return null;
  if (place.model) return place.model;
  try {
    const { serverUrl } = CONFIG.study;
    if (participant.enrolled) await studyLog.flush(); // it must know they agreed
    const model = participant.enrolled
      ? (await fetchStudyState(serverUrl, auth.token)).model
      : await fetchCurrentModel(serverUrl);
    if (!model) throw new Error('No model version was given.');
    return model;
  } catch (err) {
    console.warn(err);
    throw new Error(AI_UNAVAILABLE);
  }
}

const predictions = new Map(); // so that a galaxy fetched ahead of time isn't fetched again

/**
 * The AI's answer for a subject, or null if it has none. Never shows a galaxy
 * without the AI because of an outage: that would change what people experience.
 */
async function predictionFor(subject) {
  const parse = metadata => parsePrediction({ ...subject, metadata }, CONFIG.metadataKeys, LABEL_NAMES);
  if (settings.demo) return parse(subject.metadata);
  const galaxyId = subject.metadata?.id;
  if (!galaxyId) return null;
  const key = `${state.model}/${galaxyId}`;
  if (!predictions.has(key)) {
    predictions.set(key, fetchAnswer(CONFIG.study.serverUrl, state.model, galaxyId, CONFIG.metadataKeys.saliency));
  }
  try {
    const fields = await predictions.get(key);
    return fields && parse(fields);
  } catch (err) {
    predictions.delete(key);
    console.warn(err);
    throw new Error(AI_UNAVAILABLE);
  }
}

/* ---------- Queue ---------- */

async function nextReviewable() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    while (state.queue.length) {
      const [subject] = state.queue;
      const prediction = await predictionFor(subject);
      state.queue.shift();
      if (prediction && CONFIG.classes[prediction.label]) return { subject, prediction };
      state.seen.add(String(subject.id));
      console.warn(prediction
        ? `Subject ${subject.id}: AI label "${prediction.label}" is not in CONFIG.classes; skipped.`
        : `Subject ${subject.id} has no answer from the AI; skipped.`);
    }
    const batch = await source.nextBatch();
    if (!batch.length) return null;
    state.queue.push(...batch);
  }
  return null;
}

/**
 * A subject to classify without the AI: an expert-labelled one, or an ordinary
 * one with its prediction withheld if none can be had.
 */
async function nextUnassisted() {
  try {
    if (!state.goldQueue.length) state.goldQueue.push(...await source.nextGoldBatch());
  } catch (err) {
    console.warn('Could not load the expert-labelled galaxies:', err);
  }
  const subject = state.goldQueue.shift();
  if (subject) return { subject, prediction: null, workflow: state.goldWorkflow || state.workflow, gold: true };
  const next = await nextReviewable();
  return next && { ...next, prediction: null, workflow: state.workflow, gold: false };
}

function prefetch() {
  for (const subject of state.queue.slice(0, 2)) {
    predictionFor(subject).then((prediction) => {
      for (const url of [subjectImage(subject, prediction), prediction?.saliencyUrl]) {
        if (url) new Image().src = url;
      }
    }).catch(() => {}); // tried again when it is needed
  }
}

/* ---------- Rendering ---------- */

function show(stateId) {
  for (const id of ['state-loading', 'state-error', 'state-finished', 'state-review', 'state-survey']) {
    $(id).hidden = id !== stateId;
  }
}

function showError(message) {
  $('error-message').textContent = message;
  show('state-error');
}

function showWarning(message) {
  $('warning-banner').textContent = message;
  $('warning-banner').hidden = false;
}

function percent(value) {
  return `${Math.round(value * 100)}%`;
}

function renderHeader() {
  $('app-title').textContent = CONFIG.title;
  document.title = CONFIG.title;
  $('project-name').textContent = state.project?.display_name || '';

  const { accept, reject, unassisted } = state.stats;
  const total = accept + reject + unassisted;
  $('stats').textContent = total
    ? `${total} reviewed · ${accept} accepted · ${reject} rejected`
    : '';

  const canSignIn = !settings.demo && Boolean(CONFIG.oauthClientId);
  $('auth-button').hidden = !canSignIn;
  $('leave-button').hidden = !participant.enrolled;
  $('auth-button').textContent = auth.token ? `Sign out${auth.login ? ` (${auth.login})` : ''}` : 'Sign in';
}

/**
 * The classes as clickable silhouettes. The AI's pick is preselected and
 * outlined green; every other class is outlined red, so choosing one reads as
 * disagreeing with the AI.
 */
function renderChoices() {
  const { prediction } = state.current;
  const list = $('class-options');
  list.replaceChildren();
  list.classList.toggle('unassisted', !prediction);
  CLASS_LABELS.forEach((label, index) => {
    const { name, icon } = CONFIG.classes[label];
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'class-option';
    option.dataset.label = label;
    option.setAttribute('role', 'radio');
    if (label === prediction?.label) option.classList.add('is-ai');

    const key = document.createElement('kbd');
    key.textContent = String(index + 1);
    const silhouette = document.createElement('span');
    silhouette.className = 'class-icon';
    silhouette.setAttribute('aria-hidden', 'true');
    if (icon) silhouette.style.setProperty('--icon', `url("${icon}")`);
    const caption = document.createElement('span');
    caption.className = 'class-name';
    caption.textContent = name;
    option.append(key, silhouette, caption);

    if (label === prediction?.label) {
      const tag = document.createElement('span');
      tag.className = 'ai-tag';
      tag.textContent = "AI's pick";
      option.append(tag);
    }
    option.addEventListener('click', () => select(label));
    list.append(option);
  });
  renderSelection();
}

function renderSelection() {
  const { prediction, selected } = state.current;
  for (const option of $('class-options').children) {
    const isSelected = option.dataset.label === selected;
    option.classList.toggle('is-selected', isSelected);
    option.setAttribute('aria-checked', String(isSelected));
    option.tabIndex = isSelected || (!selected && !option.previousElementSibling) ? 0 : -1;
  }
  $('submit-button').classList.toggle('neutral', !prediction);
  if (!prediction) {
    $('submit-button').classList.remove('agree', 'disagree');
    $('submit-button-text').textContent = selected ? `Submit: ${LABEL_NAMES[selected]}` : 'Pick a class';
    setDecisionEnabled(true);
    return;
  }
  const agree = selected === prediction.label;
  $('submit-button').classList.toggle('agree', agree);
  $('submit-button').classList.toggle('disagree', !agree);
  $('submit-button-text').textContent = agree
    ? 'Agree with the AI'
    : `Disagree: it's ${LABEL_NAMES[selected] || selected}`;
}

function select(label) {
  if (!state.current || state.busy || label === state.current.selected) return;
  state.current.selected = label;
  state.current.tracker.record('select', label);
  renderSelection();
}

/** One row per class, by confidence; prediction.probabilities may be empty. */
function classScores(prediction) {
  if (prediction.probabilities.length) return prediction.probabilities;
  return Object.keys(prediction.examplesByLabel)
    .map(label => ({ label, displayLabel: LABEL_NAMES[label] || label, value: null }));
}

function renderExplanation(prediction) {
  const scores = classScores(prediction);
  $('part-saliency').hidden = !prediction.saliencyUrl;
  $('part-probabilities').hidden = scores.length === 0;
  $('part-probabilities').querySelector('h3').textContent =
    prediction.probabilities.length ? 'How sure it was' : 'Similar galaxies';
  $('drilldown-hint').hidden = prediction.examples.length === 0;
  $('class-scores').replaceChildren(...scores.map(score => renderScoreRow(prediction, score)));
  renderOpenExamples();
}

/**
 * A class with its confidence. Classes with training examples expand to show
 * the galaxies most like this one: factual examples for the AI's class,
 * counterfactual ("why not?") examples for every other class.
 */
function renderScoreRow(prediction, { label, displayLabel, value }) {
  const examples = prediction.examplesByLabel[label] || [];
  const isAi = label === prediction.label;
  const item = document.createElement('li');
  item.className = 'class-score';
  item.dataset.label = label;
  item.classList.toggle('is-ai', isAi);

  const row = document.createElement(examples.length ? 'button' : 'div');
  row.className = 'score-row';
  const chevron = document.createElement('span');
  chevron.className = 'chevron';
  chevron.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'score-name';
  name.textContent = displayLabel;
  if (isAi) {
    const tag = document.createElement('span');
    tag.className = 'ai-tag';
    tag.textContent = "AI's pick";
    name.append(' ', tag);
  }
  const track = document.createElement('span');
  track.className = 'bar-track';
  if (value !== null) {
    const fill = document.createElement('span');
    fill.className = 'bar-fill';
    fill.style.width = percent(value);
    track.append(fill);
  }
  const amount = document.createElement('span');
  amount.className = 'bar-value';
  amount.textContent = value === null ? '' : percent(value);
  row.append(chevron, name, track, amount);
  item.append(row);

  if (examples.length) {
    const panel = document.createElement('div');
    panel.className = 'neighbours';
    panel.id = `neighbours-${label}`;
    panel.hidden = true;
    const title = document.createElement('p');
    title.className = 'neighbours-title';
    const question = document.createElement('strong');
    question.textContent = isAi ? `Why ${displayLabel}?` : `Why not ${displayLabel}?`;
    title.append(question, ` The training galaxies most like this one that were labelled ${displayLabel}.`);
    const list = document.createElement('ul');
    list.className = 'examples';
    for (const example of examples) {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.src = example.url;
      img.alt = `Training galaxy labelled ${displayLabel}`;
      img.loading = 'lazy';
      li.append(img);
      if (example.caption) {
        const caption = document.createElement('span');
        caption.textContent = example.caption;
        li.append(caption);
      }
      list.append(li);
    }
    panel.append(title, list);
    item.append(panel);

    row.type = 'button';
    row.setAttribute('aria-expanded', 'false');
    row.setAttribute('aria-controls', panel.id);
    row.addEventListener('click', () => toggleExamples(label));
  } else {
    item.classList.add('no-examples');
  }
  return item;
}

/** One class's examples are open at a time. */
function toggleExamples(label) {
  const { tracker } = state.current;
  const open = state.current.openExamples;
  if (open) tracker.closeExamples(open);
  state.current.openExamples = open === label ? null : label;
  if (state.current.openExamples) tracker.openExamples(label);
  renderOpenExamples();
}

function renderOpenExamples() {
  for (const item of $('class-scores').children) {
    const open = item.dataset.label === state.current?.openExamples;
    item.classList.toggle('is-open', open);
    const row = item.querySelector('button.score-row');
    if (row) row.setAttribute('aria-expanded', String(open));
    const panel = item.querySelector('.neighbours');
    if (panel) panel.hidden = !open;
  }
}

function renderSubject() {
  const { subject, prediction, tracker } = state.current;

  $('image-error').hidden = true;
  $('subject-image').hidden = false;
  $('subject-image').src = subjectImage(subject, prediction) || '';
  $('subject-id').textContent = subject.id;

  const slug = state.project?.slug;
  $('talk-button').hidden = !slug;

  $('unassisted-note').hidden = Boolean(prediction);
  $('suggestion').hidden = !prediction;
  $('choice-prompt').textContent = prediction
    ? "Keep the AI's choice, or pick the class you see."
    : 'Pick the class you see.';
  if (prediction) renderPrediction(prediction);

  renderChoices();
  $('explain-button').hidden = !tracker.explanationAvailable || settings.explanationMode === 'always';
  $('feedback').hidden = true;
  setDecisionEnabled(true);
  setExplanationOpen(settings.explanationMode === 'always' && tracker.explanationAvailable);

  show('state-review');
}

function renderPrediction(prediction) {
  $('ai-label').textContent = prediction.displayLabel;
  const hasConfidence = prediction.confidence !== null;
  $('confidence').hidden = !hasConfidence;
  if (hasConfidence) {
    $('confidence-fill').style.width = percent(prediction.confidence);
    $('confidence-meter').setAttribute('aria-valuenow', String(Math.round(prediction.confidence * 100)));
    $('confidence-text').textContent = `${percent(prediction.confidence)} confident`;
  }
  $('saliency-image').src = prediction.saliencyUrl || '';
  renderExplanation(prediction);
}

function renderSaliency() {
  const { prediction, tracker } = state.current || {};
  const visible = Boolean(prediction?.saliencyUrl && tracker?.explanationOpen && $('heatmap-toggle').checked);
  $('saliency-image').hidden = !visible;
  $('heatmap-controls').hidden = !(prediction?.saliencyUrl && tracker?.explanationOpen);
}

function setExplanationOpen(open) {
  const { tracker } = state.current;
  if (open) {
    tracker.openExplanation();
  } else {
    if (state.current.openExamples) toggleExamples(state.current.openExamples);
    tracker.closeExplanation();
  }
  $('explanation').hidden = !open;
  $('explain-button').setAttribute('aria-expanded', String(open));
  $('explain-button-text').textContent = open ? 'Hide explanation' : 'Why does the AI think this?';
  renderSaliency();
}

function setDecisionEnabled(enabled) {
  const canSubmit = enabled && Boolean(state.current?.selected);
  $('submit-button').disabled = !canSubmit;
  $('talk-button').disabled = !canSubmit;
  for (const option of $('class-options').children) option.disabled = !enabled;
}

function showFeedback(kind, message) {
  const el = $('feedback');
  el.className = `feedback ${kind}`;
  el.textContent = message;
  el.hidden = false;
}

/* ---------- Actions ---------- */

async function advance() {
  try {
    const upcoming = participant.nextPlace();
    state.model = await modelFor(upcoming);
    const unassisted = upcoming.position === 1;
    const next = unassisted ? await nextUnassisted() : await nextReviewable();
    if (!next) {
      state.current = null;
      show('state-finished');
      return;
    }
    state.seen.add(String(next.subject.id));
    state.current = {
      workflow: state.workflow,
      gold: false,
      ...next,
      selected: next.prediction?.label ?? null,
      answers: {}, // questionnaires already filled in, in case submitting fails
      openExamples: null,
      tracker: new ReviewTracker({ prediction: next.prediction, explanationMode: settings.explanationMode }),
    };
    renderSubject();
    prefetch();
  } catch (err) {
    showError(err.message || String(err));
  }
}

function showStudyScreen() {
  show('state-survey');
  window.scrollTo(0, 0);
  return $('state-survey');
}

/** Resolves to null if the volunteer leaves the study instead of answering. */
function askSurvey(survey) {
  return runSurvey(showStudyScreen(), survey, { signal: leaving.signal });
}

/** Asks about the explanations viewed for this decision. Answers stay on the subject. */
async function askAfterDecision() {
  const { tracker, answers } = state.current;
  const viewed = tracker.explanationTypesViewed();
  if (viewed.length && !answers.explanation_influence) {
    answers.explanation_influence = await askSurvey(followUpSurvey(viewed));
  }
  show('state-review');
}

/**
 * The session's check-in on needs and motivation, if one is due. It is about the
 * session and not one galaxy, so each questionnaire is a record of its own, saved
 * as soon as it is answered.
 */
async function askCheckIn() {
  for (const survey of CHECK_IN) {
    const after = participant.enrolled && participant.checkInDue(survey.id);
    if (!after) continue;
    const result = await askSurvey(survey);
    if (!result) return;
    studyLog.add('check_in', participant.id, { ...result, ...after });
    participant.setCheckIn(survey.id);
  }
}

/**
 * If the volunteer was away long enough for a new session to begin, swaps the
 * subject on screen for an unassisted one. Returns whether it did.
 */
function restartLapsedSession() {
  const { current } = state;
  if (!current?.prediction || state.busy || $('state-review').hidden) return false;
  if (auth.expired) return false; // submitting asks them to sign in first
  if (participant.nextPlace().position !== 1) return false;
  state.seen.delete(String(current.subject.id));
  state.queue.unshift(current.subject);
  state.current = null;
  advance();
  return true;
}

/** With `talk`, opens the subject's Talk page once the classification is in. */
async function submit({ talk = false } = {}) {
  if (!state.current?.selected || state.busy) return;
  if (auth.expired) {
    // Signed out now, so out of the study until they sign in again.
    auth.clear();
    participant = participantFor(null);
    renderHeader();
    await showSignIn(showStudyScreen(), signIn, { expired: true });
    show('state-review');
    restartLapsedSession();
    return;
  }
  if (restartLapsedSession()) return;
  state.busy = true;
  setDecisionEnabled(false);

  const { subject, workflow, tracker, selected, gold, answers } = state.current;
  const place = { ...participant.nextPlace(tracker.startedAt), model: state.model };
  const finishedAt = Date.now();
  if (talk) tracker.record('talk');
  const review = tracker.finish(selected);
  const { decision } = review;
  const context = {
    unassisted: decision === 'unassisted',
    gold,
    assigned_workflow: String(state.workflow.id), // gold subjects are in a workflow of their own
  };

  if (participant.enrolled) await askAfterDecision();

  const classification = buildClassification({
    project: state.project,
    workflow,
    subject,
    task: CONFIG.task,
    answer: answerIndex(selected, CLASS_LABELS),
    review: withoutBehaviour(review),
    startedAt: tracker.startedAt,
    finishedAt,
    source: CONFIG.source,
    environment: {
      userAgent: navigator.userAgent,
      language: navigator.language,
      utcOffsetSeconds: new Date().getTimezoneOffset() * 60,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    },
    extraMetadata: { context },
  });

  try {
    const classificationId = await source.submit(classification);
    // Checked now, because they may have left during a questionnaire.
    const progress = participant.progress(place);
    const studyRecord = participant.enrolled ? studyLog.add('classification', participant.id, {
      classification_id: classificationId,
      ...classification.links,
      ...progress,
      ...context,
      started_at: classification.metadata.started_at,
      finished_at: classification.metadata.finished_at,
      review,
      questionnaires: answers,
    }) : null;
    participant.recordClassification(place);
    if (participant.enrolled && place.position === CONFIG.study.checkInAfter) {
      participant.startCheckIn(CHECK_IN.map(survey => survey.id), { classification_id: classificationId, ...progress });
    }
    if (settings.demo || settings.debug) {
      $('payload-json').textContent = JSON.stringify({
        to_zooniverse: classification,
        to_study_server: studyRecord,
      }, null, 2);
      $('payload-preview').hidden = false;
    }
    state.stats[decision] += 1;
    renderHeader();
    showFeedback('success', decision === 'accept'
      ? 'Thanks! You agreed with the AI.'
      : `Thanks! You said it's ${LABEL_NAMES[selected] || selected}.`);
    setTimeout(async () => {
      await askCheckIn();
      await advance();
      state.busy = false;
      // Last, so the Back button returns to the next subject.
      if (talk) window.location.assign(`https://www.zooniverse.org/projects/${state.project.slug}/talk/subjects/${subject.id}`);
    }, ADVANCE_DELAY_MS);
  } catch (err) {
    showFeedback('error', `Could not submit: ${err.message || err}. Please try again.`);
    setDecisionEnabled(true);
    state.busy = false;
  }
}

function toggleExplanation() {
  if (!state.current?.tracker.explanationAvailable || settings.explanationMode === 'always') return;
  setExplanationOpen(!state.current.tracker.explanationOpen);
}

function onKeydown(event) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target.closest?.('input, textarea, select')) return;
  if ($('state-review').hidden || $('leave-dialog').open) return;
  const key = event.key.toLowerCase();
  const number = Number(event.key);
  if (Number.isInteger(number) && number >= 1 && number <= CLASS_LABELS.length) {
    select(CLASS_LABELS[number - 1]);
  } else if (key === 'enter' && (event.target.closest?.('.class-option') || !event.target.closest?.('button, a'))) {
    event.preventDefault();
    submit();
  } else if (key === 'e') {
    toggleExplanation();
  }
}

function bindEvents() {
  $('submit-button').addEventListener('click', () => submit());
  $('talk-button').addEventListener('click', () => submit({ talk: true }));
  $('class-options').addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || !state.current) return;
    event.preventDefault();
    const index = CLASS_LABELS.indexOf(state.current.selected);
    select(CLASS_LABELS[(index + step + CLASS_LABELS.length) % CLASS_LABELS.length]);
    $('class-options').querySelector('.is-selected')?.focus();
  });
  $('explain-button').addEventListener('click', toggleExplanation);
  $('skip-button').addEventListener('click', () => advance());
  document.addEventListener('keydown', onKeydown);

  $('subject-image').addEventListener('error', () => {
    if (!$('subject-image').getAttribute('src')) return;
    $('subject-image').hidden = true;
    $('image-error').hidden = false;
  });

  $('heatmap-toggle').addEventListener('change', (e) => {
    state.current?.tracker.record('heatmap_toggle', e.target.checked);
    renderSaliency();
  });

  $('auth-button').addEventListener('click', () => {
    if (!auth.token) {
      signIn();
      return;
    }
    auth.clear();
    window.location.reload();
  });

  $('leave-button').addEventListener('click', () => {
    $('leave-dialog').showModal();
  });
  // On the click, not the dialog's later close event, so that closing the tab
  // straight after can't lose it.
  $('leave-confirm').addEventListener('click', () => {
    studyLog.add('withdrawal', participant.id);
    participant.leave('withdrawn');
    leaving.abort();
    renderHeader();
  });

  setInterval(() => {
    restartLapsedSession();
    studyLog.flush();
  }, SESSION_CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) restartLapsedSession();
  });
}

function signIn() {
  auth.rememberSearch(window.location.search);
  window.location.href = client.authorizeUrl({
    clientId: CONFIG.oauthClientId,
    redirectUri: window.location.origin + window.location.pathname,
  });
}

/** Information sheet, then eligibility. Asked once. */
async function enrol({ onSignIn } = {}) {
  if (participant.status || !studyAvailable) return;
  if (!await showInfoSheet(showStudyScreen(), CONFIG.study.infoSheet, onSignIn)) {
    participant.leave('declined');
  } else if (await askEligibility(showStudyScreen())) {
    participant.enrol(CONFIG.study.infoSheetVersion);
  } else {
    participant.leave('ineligible');
    await showIneligible(showStudyScreen());
  }
  renderHeader();
}

/**
 * Settles whether this person is in the study, now that they are signed in.
 * The study server gives the same pseudonym to an account in every browser, and
 * says whether they already joined or left. People who declined aren't looked up.
 */
async function joinStudy() {
  if (settings.demo) {
    participant.data.id ||= randomId();
  } else if (studyAvailable && [null, 'enrolled'].includes(participant.status)) {
    try {
      participant.sync(await fetchStudyState(CONFIG.study.serverUrl, auth.token), {
        checkInAfter: CONFIG.study.checkInAfter, checkInSurveys: CHECK_IN.map(survey => survey.id),
      });
    } catch (err) {
      console.warn(err);
      // Nobody new can join without a pseudonym, and the AI is on the same server.
      if (!participant.id) throw new Error(AI_UNAVAILABLE);
    }
  }
  await enrol();
  if (participant.enrolled && !participant.data.consentSent) {
    studyLog.add('consent', participant.id, participant.data.consent);
    participant.consentRecorded();
  }
  renderHeader();
}

async function askIntake() {
  for (const survey of [AIAS4_SURVEY, FAMILIARITY_SURVEY]) {
    if (!participant.enrolled || participant.intake[survey.id]) continue;
    const result = await askSurvey(survey);
    if (!result) continue;
    participant.setIntake(survey.id);
    studyLog.add('intake', participant.id, result);
  }
}

function checkWorkflow(workflow) {
  const task = workflow.tasks?.[CONFIG.task.key];
  if (!task) {
    showWarning(`Workflow ${workflow.id} has no task "${CONFIG.task.key}". ` +
      'Classifications will still be sent, but will not match the workflow in exports.');
  } else if ((task.answers?.length || 0) !== CLASS_LABELS.length) {
    showWarning(`Task "${CONFIG.task.key}" should be a question with one answer per class ` +
      `(${CLASS_LABELS.length}), in the same order as CONFIG.classes.`);
  }
}

async function init() {
  bindEvents();
  studyLog.flush();
  $('privacy-link').href = CONFIG.links.privacyPolicy;
  $('demo-banner').hidden = !settings.demo;

  if (!settings.demo) {
    const authError = auth.consumeRedirect();
    if (authError) showWarning(`Sign-in failed: ${authError}. Check the OAuth app's redirect URI on Panoptes.`);
    if (auth.token && !auth.userId) {
      try {
        auth.setUser(await client.getMe());
      } catch (err) {
        auth.clear();
        showWarning(`Sign-in failed: ${err.message || err}`);
      }
    }
    if (auth.signedIn) {
      const beforeSignIn = participant;
      participant = participantFor(auth.userId);
      if (params.has('reset')) participant.reset();
      participant.adopt(beforeSignIn);
    }
  }
  renderHeader();

  try {
    if (settings.demo || auth.signedIn) {
      await joinStudy();
    } else if (studyAvailable) {
      // Signed out: only classifying, but anyone taking part gets to sign in first.
      const accounts = accountStatusesHere();
      if (!accounts.length) await enrol({ onSignIn: signIn });
      if ([participant.status, ...accounts].includes('enrolled')) await showSignIn(showStudyScreen(), signIn);
    }
    show('state-loading');
    const { project, workflow } = await source.load();
    state.project = project;
    state.workflow = workflow;
    checkWorkflow(workflow);
    if (!studyAvailable) {
      showWarning('Nobody is asked to join the study until CONFIG.oauthClientId is set.');
    }
    renderHeader();
  } catch (err) {
    showError(err.message || String(err));
    return;
  }

  await askIntake();
  await askCheckIn();
  await advance();
}

// Exposed for tests and for poking around in the console.
window.__secondLook = { state, settings, auth, restartLapsedSession, get participant() { return participant; } };

init();
