import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrediction, parseConfidence, safeUrl, subjectImage } from '../src/ai.js';
import { ReviewTracker, buildClassification, answerIndex } from '../src/classification.js';
import { Auth, PanoptesClient } from '../src/panoptes.js';
import { CONFIG, LABEL_NAMES, CLASS_LABELS } from '../src/config.js';
import { DEMO_SUBJECTS } from '../src/demo.js';
import { AIAS4_SURVEY, NEEDS_SURVEY, SIMS_SURVEY, followUpSurvey, scoreSurvey, isComplete } from '../src/surveys.js';
import { Participant } from '../src/participant.js';
import { StudyLog } from '../src/study-log.js';

const KEYS = CONFIG.metadataKeys;

const subject = (metadata, locations = [{ 'image/jpeg': 'https://example.org/a.jpg' }]) =>
  ({ id: '42', metadata, locations });

test('parseConfidence accepts fractions, percentages and percent strings', () => {
  assert.equal(parseConfidence('0.87'), 0.87);
  assert.equal(parseConfidence('87'), 0.87);
  assert.equal(parseConfidence('87%'), 0.87);
  assert.equal(parseConfidence(1), 1);
  assert.equal(parseConfidence('abc'), null);
  assert.equal(parseConfidence('-1'), null);
  assert.equal(parseConfidence('150'), null);
  assert.equal(parseConfidence(''), null);
});

test('safeUrl allows http(s) and relative URLs only', () => {
  assert.equal(safeUrl('https://x.org/a.png'), 'https://x.org/a.png');
  assert.equal(safeUrl('demo/a.png'), 'demo/a.png');
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('data:image/png;base64,AAAA'), null);
  assert.equal(safeUrl('//evil.example/a.png'), null);
});

test('subjects without an AI label are not reviewable', () => {
  assert.equal(parsePrediction(subject({}), KEYS), null);
  assert.equal(parsePrediction(subject({ '#ai_label': '  ' }), KEYS), null);
});

test('label only: no explanation parts', () => {
  const p = parsePrediction(subject({ '#ai_label': 'spiral' }), KEYS, { spiral: 'Spiral galaxy' });
  assert.equal(p.label, 'spiral');
  assert.equal(p.displayLabel, 'Spiral galaxy');
  assert.equal(p.confidence, null);
  assert.deepEqual(p.explanationParts, []);
});

test('full CSV-style metadata is parsed and sorted', () => {
  const p = parsePrediction(subject({
    '#ai_label': 'b',
    '#ai_probabilities': '{"a":0.2,"b":0.7,"c":0.1}',
    '#ai_examples': '["https://ex.org/1.jpg", {"url":"javascript:bad"}, {"url":"rel.jpg","label":"a"}]',
    '#ai_saliency': 'https://ex.org/heat.png',
  }), KEYS);
  assert.equal(p.confidence, 0.7, 'falls back to the label probability');
  assert.deepEqual(p.probabilities.map(x => x.label), ['b', 'a', 'c']);
  assert.deepEqual(p.examples.map(x => x.url), ['https://ex.org/1.jpg', 'rel.jpg']);
  // Untagged examples count as the AI's own class.
  assert.deepEqual(Object.keys(p.examplesByLabel).sort(), ['a', 'b']);
  assert.deepEqual(p.examplesByLabel.b.map(x => x.url), ['https://ex.org/1.jpg']);
  assert.equal(p.saliencyUrl, 'https://ex.org/heat.png');
  assert.deepEqual(p.explanationParts, ['saliency', 'probabilities', 'examples']);
});

test('malformed JSON fields are dropped, not fatal', () => {
  const p = parsePrediction(subject({
    '#ai_label': 'a', '#ai_probabilities': '{oops', '#ai_examples': '{}',
  }), KEYS);
  assert.deepEqual(p.probabilities, []);
  assert.deepEqual(p.examples, []);
});

test('saliency can point at one of the subject locations', () => {
  const s = subject({ '#ai_label': 'a', '#ai_saliency': '1' }, [
    { 'image/jpeg': 'https://cdn/subject.jpg' },
    { 'image/png': 'https://cdn/heat.png' },
  ]);
  const p = parsePrediction(s, KEYS);
  assert.equal(p.saliencyUrl, 'https://cdn/heat.png');
  assert.equal(subjectImage(s, p), 'https://cdn/subject.jpg');

  const missing = parsePrediction({ ...s, metadata: { '#ai_label': 'a', '#ai_saliency': 'location:5' } }, KEYS);
  assert.equal(missing.saliencyUrl, null);
});

test('every demo subject is reviewable with a full explanation', () => {
  for (const s of DEMO_SUBJECTS) {
    const p = parsePrediction(s, KEYS, LABEL_NAMES);
    assert.ok(p, s.id);
    assert.deepEqual(p.explanationParts, ['saliency', 'probabilities', 'examples'], s.id);
    // Every class can be drilled into, except Lens: the demo has no lens images.
    assert.deepEqual(Object.keys(p.examplesByLabel).sort(), CLASS_LABELS.filter(label => label !== 'lens').sort(), s.id);
    assert.ok(subjectImage(s, p).endsWith('.jpg'), s.id);
  }
});

function fakeClock(start = 1_000) {
  let now = start;
  const clock = () => now;
  clock.advance = (ms) => { now += ms; };
  return clock;
}

const prediction = { label: 'a', confidence: 0.8, model: 'm', explanationParts: ['rationale'] };

test('direct decision without opening the explanation', () => {
  const clock = fakeClock();
  const t = new ReviewTracker({ prediction, explanationMode: 'on-request', clock });
  clock.advance(1500);
  const r = t.finish('a');
  assert.equal(r.decision, 'accept');
  assert.equal(r.chosen_label, 'a');
  assert.equal(r.decision_path, 'direct');
  assert.equal(r.explanation_viewed, false);
  assert.equal(r.time_to_decision_ms, 1500);
  assert.equal(r.time_to_explanation_ms, null);
  assert.equal(r.explanation_dwell_ms, 0);
});

test('dwell time sums open periods, including one still open at decision', () => {
  const clock = fakeClock();
  const t = new ReviewTracker({ prediction, explanationMode: 'on-request', clock });
  clock.advance(1000); t.openExplanation();
  clock.advance(2000); t.closeExplanation();
  clock.advance(500); t.openExplanation();
  clock.advance(700);
  t.record('select', 'b');
  const r = t.finish('b');
  assert.equal(r.decision, 'reject');
  assert.equal(r.chosen_label, 'b');
  assert.equal(r.selection_changes, 1);
  assert.equal(r.decision_path, 'after_explanation');
  assert.equal(r.time_to_explanation_ms, 1000);
  assert.equal(r.explanation_dwell_ms, 2700);
  assert.deepEqual(r.events.map(e => e.type), ['explanation_open', 'explanation_close', 'explanation_open', 'select']);
});

test('examples opened are classified as factual or counterfactual', () => {
  const clock = fakeClock();
  const t = new ReviewTracker({ prediction, explanationMode: 'on-request', clock });
  t.openExamples('b'); clock.advance(400); t.closeExamples('b');
  t.openExamples('a'); t.closeExamples('a'); t.openExamples('b');
  const r = t.finish('a');
  assert.deepEqual(r.examples_viewed, ['b', 'a']);
  assert.equal(r.counterfactual_viewed, true);
  assert.deepEqual(r.events.filter(e => e.type === 'examples_open').map(e => e.detail),
    [{ label: 'b', kind: 'counterfactual' }, { label: 'a', kind: 'factual' }, { label: 'b', kind: 'counterfactual' }]);
  assert.equal(new ReviewTracker({ prediction, explanationMode: 'on-request' }).finish('a').counterfactual_viewed, false);
});

test("'never' mode reports no explanation available", () => {
  const t = new ReviewTracker({ prediction, explanationMode: 'never' });
  assert.equal(t.explanationAvailable, false);
  assert.deepEqual(t.finish('a').explanation_parts, []);
});

test('annotation values are the index of the chosen class', () => {
  assert.equal(answerIndex('ring', ['stream', 'ring', 'shell']), 1);
  assert.throws(() => answerIndex('blob', ['stream', 'ring']), /blob/);
  assert.deepEqual(CLASS_LABELS, Object.keys(CONFIG.classes));
});

test('classification payload matches the Panoptes contract', () => {
  const c = buildClassification({
    project: { id: 1 }, workflow: { id: 2, version: '3.4' }, subject: { id: 5 },
    task: { key: 'T0' }, answer: 1,
    review: { decision: 'reject' }, startedAt: 0, finishedAt: 1000, source: 'test',
    environment: { userAgent: 'ua', language: 'en', utcOffsetSeconds: -3600, viewport: { width: 1, height: 2 } },
  });
  assert.deepEqual(c.annotations, [{ task: 'T0', value: 1 }]);
  assert.deepEqual(c.links, { project: '1', workflow: '2', subjects: ['5'] });
  assert.equal(c.metadata.workflow_version, '3.4');
  assert.equal(c.metadata.started_at, '1970-01-01T00:00:00.000Z');
  assert.equal(c.metadata.finished_at, '1970-01-01T00:00:01.000Z');
  assert.equal(c.metadata.utc_offset, '-3600');
  assert.deepEqual(c.metadata.ai_review, { decision: 'reject' });
  assert.equal(c.completed, true);
});

function memoryStorage() {
  const data = new Map();
  return {
    getItem: k => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
  };
}

test('Auth consumes an implicit-grant redirect and scrubs the URL', () => {
  const storage = memoryStorage();
  const auth = new Auth({ storageKey: 'k', storage });
  const replaced = [];
  const err = auth.consumeRedirect(
    { hash: '#access_token=abc&token_type=Bearer&expires_in=7200', pathname: '/app/', search: '?project=1' },
    { replaceState: (_, __, url) => replaced.push(url) },
  );
  assert.equal(err, null);
  assert.equal(auth.token, 'abc');
  assert.deepEqual(replaced, ['/app/?project=1']);
  assert.equal(new Auth({ storageKey: 'k', storage }).token, 'abc', 'restored from storage');
});

test('Auth restores the URL parameters after a sign-in redirect', () => {
  const auth = new Auth({ storageKey: 'k', storage: memoryStorage() });
  const replaced = [];
  const history = { replaceState: (_, __, url) => replaced.push(url) };
  auth.rememberSearch('?project=1&workflow=2&reset');
  auth.restoreSearch({ hash: '', pathname: '/app/', search: '' }, history);
  assert.deepEqual(replaced, [], 'only acts on a sign-in redirect');
  auth.restoreSearch({ hash: '#access_token=abc', pathname: '/app/', search: '' }, history);
  assert.deepEqual(replaced, ['/app/?project=1&workflow=2#access_token=abc']);
});

test('Auth reports an error redirect', () => {
  const auth = new Auth({ storageKey: 'k', storage: memoryStorage() });
  const err = auth.consumeRedirect(
    { hash: '#error=access_denied&error_description=Nope', pathname: '/', search: '' },
    { replaceState() {} },
  );
  assert.equal(err, 'Nope');
  assert.equal(auth.token, null);
});

test('PanoptesClient sends the bearer token and surfaces API errors', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: false, status: 422, statusText: 'Unprocessable', json: async () => ({ errors: [{ message: 'bad link' }] }) };
  };
  const client = new PanoptesClient({ environment: 'staging', getToken: () => 'tok', fetchImpl });
  await assert.rejects(client.createClassification({}), { message: 'bad link', status: 422 });
  assert.equal(calls[0].url, 'https://panoptes-staging.zooniverse.org/api/classifications');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
  assert.match(client.authorizeUrl({ clientId: 'c', redirectUri: 'https://me/' }), /response_type=token/);
});

const answerAll = (survey, value) => Object.fromEntries(survey.items.map(i => [i.id, value]));

test('AIAS-4 has four items on a 10-point scale', () => {
  assert.equal(AIAS4_SURVEY.items.length, 4);
  assert.deepEqual(scoreSurvey(AIAS4_SURVEY, { life: 10, work: 9, future_use: 8, humanity: 1 }), { attitude: 7 });
});

test('SIMS has four items for each kind of motivation', () => {
  const responses = Object.fromEntries(SIMS_SURVEY.items.map((item, i) => [item.id, (i % 4) + 1]));
  assert.equal(SIMS_SURVEY.items.length, 16);
  assert.deepEqual(scoreSurvey(SIMS_SURVEY, responses), { intrinsic: 1, identified: 2, external: 3, amotivation: 4 });
});

test('reverse-keyed items are flipped', () => {
  const survey = { id: 's', scale: { min: 1, max: 7 }, items: [
    { id: 'a', subscale: 'x' }, { id: 'b', subscale: 'x', reverse: true },
  ] };
  assert.deepEqual(scoreSurvey(survey, { a: 7, b: 1 }), { x: 7 });
});

test('follow-ups cover only the kinds of explanation viewed', () => {
  const t = new ReviewTracker({
    prediction: { label: 'ring', explanationParts: ['saliency', 'examples'] }, explanationMode: 'on-request',
  });
  assert.deepEqual(t.explanationTypesViewed(), []);
  t.openExplanation();
  assert.deepEqual(t.explanationTypesViewed(), ['saliency']);
  t.openExamples('shell');
  assert.deepEqual(t.explanationTypesViewed(), ['saliency', 'examples_counterfactual']);
  assert.deepEqual(followUpSurvey(t.explanationTypesViewed()).items.map(i => i.id), ['saliency', 'examples_counterfactual']);
});

test('without a prediction the decision is unassisted', () => {
  const t = new ReviewTracker({ prediction: null, explanationMode: 'always' });
  assert.equal(t.explanationAvailable, false);
  const review = t.finish('ring');
  assert.equal(review.decision, 'unassisted');
  assert.equal(review.ai_label, null);
});

test('needs check-in scores each item as its own need', () => {
  assert.deepEqual(NEEDS_SURVEY.items.map(i => i.subscale), ['autonomy', 'competence', 'relatedness']);
  assert.equal(Object.keys(NEEDS_SURVEY.scale.anchors).length, 7);
  assert.deepEqual(scoreSurvey(NEEDS_SURVEY, { autonomy: 6, competence: 3, relatedness: 1 }),
    { autonomy: 6, competence: 3, relatedness: 1 });
});

test('incomplete or out-of-range answers are rejected', () => {
  const partial = answerAll(NEEDS_SURVEY, 4);
  delete partial.relatedness;
  assert.equal(isComplete(NEEDS_SURVEY, partial), false);
  assert.throws(() => scoreSurvey(NEEDS_SURVEY, partial), /relatedness/);
  assert.throws(() => scoreSurvey(NEEDS_SURVEY, { ...answerAll(NEEDS_SURVEY, 4), autonomy: 9 }), /autonomy/);
});

test('a gap of more than 60 minutes starts a new session', () => {
  let now = 0;
  const storage = memoryStorage();
  const make = () => new Participant({ storageKey: 'p', storage, clock: () => now });
  const p = make();
  const at = () => { const { number, position } = p.nextPlace(); return [number, position]; };
  assert.deepEqual(at(), [1, 1]);
  p.recordClassification();
  now += 60 * 60_000; // exactly 60 minutes is still the same session
  assert.deepEqual(at(), [1, 2]);
  p.recordClassification();
  now += 60 * 60_000 + 1;
  assert.deepEqual(at(), [2, 1]);

  make().recordClassification(); // in another tab
  assert.deepEqual(at(), [2, 2]);
  assert.equal(p.classificationCount, 3);
});

test('leaving the study forgets the answers but keeps the session', () => {
  const storage = memoryStorage();
  const p = new Participant({ storageKey: 'p', storage });
  p.enrol('1');
  assert.equal(p.enrolled, false, 'not before there is a pseudonym');
  p.sync({ participant: 'pseudonym-1', status: null });
  assert.equal(p.enrolled, true);
  p.setIntake('aias4');
  p.recordClassification();
  assert.equal(p.data.consent.info_sheet_version, '1');
  assert.equal(p.progress(p.nextPlace()).session.position, 2);
  p.leave('withdrawn');
  const again = new Participant({ storageKey: 'p', storage });
  assert.equal(again.enrolled, false);
  assert.equal(again.status, 'withdrawn');
  assert.deepEqual(again.intake, {});
  assert.equal(again.nextPlace().position, 2);
});

test('an account takes over answers given before sign-in, but keeps its own', () => {
  const storage = memoryStorage();
  const before = new Participant({ storageKey: 'p', storage });
  before.enrol('1');
  before.recordClassification();
  const account = new Participant({ storageKey: 'p:77', storage });
  account.adopt(before);
  assert.equal(account.status, 'enrolled');
  assert.equal(account.nextPlace().position, 1, 'signed-out classifications are not part of the study');
  assert.equal(before.status, null);

  before.leave('declined');
  account.adopt(before);
  assert.equal(account.status, 'enrolled');
});

test('a participant carries on from another browser', () => {
  const now = Date.parse('2026-12-25T11:30:00Z');
  const p = new Participant({ storageKey: 'p', storage: memoryStorage(), clock: () => now });
  const state = {
    participant: 'pseudonym-1', status: 'enrolled', consent: { info_sheet_version: '1' }, intake: ['aias4'],
    last: {
      at: '2026-12-25T11:00:00.000Z', classification_number: 9,
      session: { number: 4, position: 2, started_at: '2026-12-25T10:50:00.000Z' },
    },
  };
  p.sync(state);
  assert.deepEqual([p.id, p.enrolled, p.classificationCount], ['pseudonym-1', true, 9]);
  assert.deepEqual(p.intake, { aias4: true });
  assert.deepEqual([p.nextPlace().number, p.nextPlace().position], [4, 3]);

  // What this browser knows is newer: the server hasn't had the latest yet.
  p.recordClassification();
  p.sync(state);
  assert.deepEqual([p.classificationCount, p.nextPlace().position], [10, 4]);

  p.sync({ ...state, status: 'withdrawn' });
  assert.deepEqual([p.enrolled, p.status], [false, 'withdrawn']);
});

test('study records wait in the browser until the server confirms them', async () => {
  const storage = memoryStorage();
  let status = 0; // unreachable
  const received = [];
  const fetchImpl = async (_, { body }) => {
    if (!status) throw new TypeError('Failed to fetch');
    const record = JSON.parse(body);
    if (status === 201) received.push(record);
    return { ok: status === 201, status };
  };
  const make = () => new StudyLog({ serverUrl: 'https://s', storageKey: 'o', storage, fetchImpl });
  const log = make();
  log.add('consent', 'person-0001', { a: 1 });
  log.add('intake', 'person-0001');
  await log.flush();
  status = 500;
  await log.flush();
  assert.equal(log.pending.length, 2);

  status = 201;
  const later = make(); // after a reload
  await later.flush();
  assert.deepEqual(received.map(r => r.type), ['consent', 'intake']);
  assert.deepEqual(received[0].data, { a: 1 });
  assert.equal(later.pending.length, 0);
});

test('participant works without storage', () => {
  const p = new Participant({ storageKey: 'p', storage: null });
  p.recordClassification();
  assert.equal(p.classificationCount, 1);
});

test('every demo label is a configured class with a silhouette on disk', async () => {
  const { existsSync } = await import('node:fs');
  const root = new URL('../', import.meta.url);
  const labels = new Set(DEMO_SUBJECTS.map(s => s.metadata['#ai_label']));
  for (const label of labels) {
    assert.ok(CONFIG.classes[label], `no class config for ${label}`);
    assert.ok(existsSync(new URL(CONFIG.classes[label].icon, root)), `missing icon for ${label}`);
  }
  const wrong = DEMO_SUBJECTS.filter(s => s.metadata['#ai_label'] !== s.metadata['#demo_true_label']);
  assert.ok(wrong.length > 0 && wrong.length < DEMO_SUBJECTS.length / 2, 'some, but not most, AI answers are wrong');
});
