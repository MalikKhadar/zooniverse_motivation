import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrediction, parseConfidence, safeUrl, subjectImage } from '../src/ai.js';
import { ReviewTracker, buildClassification, answerIndex } from '../src/classification.js';
import { Auth, PanoptesClient } from '../src/panoptes.js';
import { CONFIG, LABEL_NAMES, CLASS_LABELS } from '../src/config.js';
import { DEMO_SUBJECTS } from '../src/demo.js';
import { SKEPTICISM_SURVEY, NEEDS_SURVEY, scoreSurvey, isComplete } from '../src/surveys.js';
import { Participant } from '../src/participant.js';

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
    // Every class can be drilled into.
    assert.deepEqual(Object.keys(p.examplesByLabel).sort(), [...CLASS_LABELS].sort(), s.id);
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
  assert.equal(answerIndex('ring', ['longtail', 'ring', 'shell']), 1);
  assert.throws(() => answerIndex('blob', ['longtail', 'ring']), /blob/);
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

test('skepticism score flips the reverse-keyed trust items', () => {
  // Fully skeptical: strongly agree with distrust, strongly disagree with trust.
  const responses = Object.fromEntries(SKEPTICISM_SURVEY.items.map(i => [i.id, i.reverse ? 1 : 7]));
  assert.deepEqual(scoreSurvey(SKEPTICISM_SURVEY, responses), { skepticism: 7 });
  assert.deepEqual(scoreSurvey(SKEPTICISM_SURVEY, answerAll(SKEPTICISM_SURVEY, 4)), { skepticism: 4 });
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

test('participant persists and schedules the check-in every Nth classification', () => {
  const storage = memoryStorage();
  const p = new Participant({ storageKey: 'p', storage });
  assert.ok(p.id);
  const due = [];
  for (let n = 1; n <= 10; n += 1) {
    due.push(p.checkInDueOnNext(5));
    p.recordClassification({ withCheckIn: p.checkInDueOnNext(5) });
  }
  assert.deepEqual(due, [false, false, false, false, true, false, false, false, false, true]);
  assert.equal(p.data.checkInCount, 2);
  assert.equal(p.checkInDueOnNext(0), false, '0 disables the check-in');

  p.setSkepticism({ scores: { skepticism: 5 } });
  const again = new Participant({ storageKey: 'p', storage });
  assert.equal(again.id, p.id);
  assert.equal(again.classificationCount, 10);
  assert.equal(again.metadata().classification_number, 11);
  assert.deepEqual(again.metadata().skepticism, { scores: { skepticism: 5 } });

  again.reset();
  assert.notEqual(again.id, p.id);
  assert.equal(again.skepticism, null);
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

import { buildHeatmapQuestion, scoreQuestion, OPTION_COUNT } from '../src/quiz.js';

/** mulberry32: a small, well-mixed seeded generator, so nearby seeds give unrelated draws. */
function seededRandom(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const galaxy = (id, label = 'shell') => ({ id, label, imageUrl: `img/${id}.jpg`, saliencyUrl: `heat/${id}.png` });

test('heat map question: the real map plus three from galaxies of the same AI class', () => {
  const pool = [galaxy('a'), galaxy('b'), galaxy('c'), galaxy('d'), galaxy('e'),
    galaxy('r1', 'ring'), galaxy('r2', 'ring'), galaxy('r3', 'ring')];
  const positions = new Set();
  for (let seed = 1; seed <= 40; seed += 1) {
    const q = buildHeatmapQuestion({ candidates: [pool[2]], pool, random: seededRandom(seed) });
    assert.equal(q.subjectId, 'c', 'target comes from the unclassified candidates');
    assert.equal(q.aiLabel, 'shell');
    assert.equal(q.imageUrl, 'img/c.jpg');
    assert.equal(q.options.length, OPTION_COUNT);
    assert.equal(q.options[q.correctIndex].saliencyUrl, 'heat/c.png');
    assert.ok(q.options.every(o => !o.subjectId.startsWith('r')), 'no decoy from another class');
    assert.equal(new Set(q.options.map(o => o.saliencyUrl)).size, OPTION_COUNT, 'no duplicate maps');
    positions.add(q.correctIndex);
  }
  assert.equal(positions.size, OPTION_COUNT, 'the real map appears in every position');
});

test('heat map question: tries other targets, excludes the current galaxy, needs four of a class', () => {
  // The only candidate is a ring with no ring peers, so a shell is used instead.
  const pool = [galaxy('r1', 'ring'), galaxy('a'), galaxy('b'), galaxy('c'), galaxy('d'), galaxy('e')];
  for (let seed = 1; seed <= 20; seed += 1) {
    const q = buildHeatmapQuestion({ candidates: [pool[0]], pool, excludeIds: ['a'], random: seededRandom(seed) });
    assert.equal(q.aiLabel, 'shell');
    assert.ok(!q.options.some(o => o.subjectId === 'a'));
  }
  assert.equal(buildHeatmapQuestion({ candidates: [], pool: [...pool.slice(0, 3), galaxy('r2', 'ring')] }), null);
  const noMaps = pool.map(g => ({ ...g, saliencyUrl: null }));
  assert.equal(buildHeatmapQuestion({ candidates: noMaps, pool: noMaps }), null);
});

test('heat map answers are scored and timed', () => {
  const q = { type: 'heatmap', subjectId: 'c', options: ['b', 'c', 'a', 'd'].map(id => ({ subjectId: id })), correctIndex: 1 };
  const events = [{ type: 'select', t_ms: 900, detail: 3 }, { type: 'toggle', t_ms: 2000, detail: false },
    { type: 'select', t_ms: 3000, detail: 1 }];
  const right = scoreQuestion(q, 1, { startedAt: 0, completedAt: 4200, changes: 2, events, heatmapsShown: false });
  assert.deepEqual(right, {
    type: 'heatmap', subject_id: 'c', option_subject_ids: ['b', 'c', 'a', 'd'],
    correct_index: 1, chosen_index: 1, correct: true, answer_changes: 2,
    heatmaps_shown_at_end: false, heatmap_toggles: 1, events,
    started_at: '1970-01-01T00:00:00.000Z', completed_at: '1970-01-01T00:00:04.200Z', duration_ms: 4200,
  });
  assert.equal(scoreQuestion(q, 3, { startedAt: 0, completedAt: 1, changes: 0 }).correct, false);
});

import { buildProbabilityQuestion } from '../src/quiz.js';

const scored = (id, label, top = 0.7) => ({
  id, imageUrl: `img/${id}.jpg`, label,
  probabilities: [{ label, value: top }, { label: 'other', value: Math.round((1 - top) * 100) / 100 }],
});

test('confidence question: the real breakdown plus three others with the same top class', () => {
  const pool = [
    scored('a', 'ring'), scored('b', 'ring', 0.8), scored('c', 'ring', 0.55), scored('d', 'ring', 0.9),
    scored('e', 'ring'), scored('f', 'shell', 0.6), scored('g', 'shell', 0.65),
  ];
  const positions = new Set();
  for (let seed = 1; seed <= 40; seed += 1) {
    const q = buildProbabilityQuestion({ candidates: [pool[0]], pool, random: seededRandom(seed) });
    assert.equal(q.type, 'probabilities');
    assert.equal(q.subjectId, 'a');
    assert.equal(q.aiLabel, 'ring');
    assert.equal(q.options.length, OPTION_COUNT);
    assert.equal(q.options[q.correctIndex].subjectId, 'a');
    assert.ok(q.options.every(o => o.probabilities[0].label === 'ring'), 'every option is topped by Ring');
    // 'e' has the same breakdown as 'a', so it would be indistinguishable.
    assert.ok(!q.options.some(o => o.subjectId === 'e'));
    positions.add(q.correctIndex);
  }
  assert.equal(positions.size, OPTION_COUNT, 'the real breakdown appears in every position');
});

test('confidence question: needs three others of the class with different breakdowns', () => {
  const pool = [scored('a', 'ring'), scored('b', 'ring', 0.8), scored('c', 'ring'), scored('d', 'shell'),
    scored('e', 'shell', 0.9), scored('f', 'stream')];
  // Ring has one usable peer (c duplicates a), shell two, stream none.
  assert.equal(buildProbabilityQuestion({ candidates: [pool[0]], pool }), null);
  const noProbs = pool.map(g => ({ ...g, probabilities: [] }));
  assert.equal(buildProbabilityQuestion({ candidates: noProbs, pool: noProbs }), null);
});

import { buildCounterfactualQuestion } from '../src/quiz.js';

/** A galaxy the AI called `label`, with `second` as runner-up and given nearest Shells/Rings. */
const cfGalaxy = (id, label, second, { shell = [], ring = [] } = {}) => ({
  id, label, imageUrl: `img/${id}.jpg`,
  probabilities: [{ label, value: 0.7 }, { label: second, value: 0.2 }, { label: 'stream', value: 0.1 }],
  examples: { shell, ring },
});

test('counterfactual question: four "Why not Y?" sets from galaxies of the same AI class', () => {
  const target = cfGalaxy('t', 'ring', 'shell', { shell: ['s1', 's2', 's3'] });
  const pool = [target,
    cfGalaxy('a', 'ring', 'onearm', { shell: ['s4', 's5', 's6'] }),
    cfGalaxy('b', 'ring', 'stream', { shell: ['s1', 's2', 's3'] }), // same set as the real one
    cfGalaxy('c', 'ring', 'shell', { shell: ['s7', 's8', 's9'] }),
    cfGalaxy('d', 'ring', 'shell', { shell: ['s2', 's4', 's7'] }),
    cfGalaxy('e', 'ring', 'shell', { shell: ['img/t.jpg', 's9', 's1'] }), // contains the galaxy itself
    cfGalaxy('f', 'ring', 'shell', { shell: ['s10', 's11'] }), // a shorter set
    cfGalaxy('g', 'stream', 'shell', { shell: ['s12', 's13', 's14'] }), // another AI class
  ];
  const positions = new Set();
  for (let seed = 1; seed <= 40; seed += 1) {
    const q = buildCounterfactualQuestion({ candidates: [target], pool, random: seededRandom(seed) });
    assert.equal(q.type, 'counterfactual');
    assert.equal(q.subjectId, 't');
    assert.equal(q.aiLabel, 'ring');
    assert.equal(q.contrastLabel, 'shell', 'the runner-up class');
    assert.equal(q.options.length, OPTION_COUNT);
    assert.deepEqual(q.options[q.correctIndex].urls, ['s1', 's2', 's3']);
    assert.equal(new Set(q.options.map(o => [...o.urls].sort().join())).size, OPTION_COUNT, 'all sets differ');
    assert.ok(q.options.every(o => o.urls.length === 3), 'all sets the same size');
    assert.deepEqual(q.options.map(o => o.subjectId).filter(id => id !== 't').sort(), ['a', 'c', 'd'],
      'decoys are same-class galaxies with valid, different sets');
    positions.add(q.correctIndex);
  }
  assert.equal(positions.size, OPTION_COUNT);
});

test('counterfactual question: falls back to the next class or galaxy, or null', () => {
  // Too few Shell sets among Ring galaxies, but enough Ring sets... for Long tail galaxies.
  const lone = cfGalaxy('t', 'ring', 'shell', { shell: ['s1', 's2'] });
  const tails = ['x', 'y', 'z', 'w'].map((id, i) =>
    cfGalaxy(id, 'longtail', 'ring', { ring: [`r${i}`, `r${i + 4}`] }));
  const q = buildCounterfactualQuestion({ candidates: [lone], pool: [lone, ...tails], random: seededRandom(4) });
  assert.equal(q.aiLabel, 'longtail');
  assert.equal(q.contrastLabel, 'ring');
  assert.equal(buildCounterfactualQuestion({ candidates: [lone], pool: [lone, ...tails.slice(0, 3)] }), null);
});

test('counterfactual answers record the contrast class', () => {
  const q = { type: 'counterfactual', subjectId: 't', aiLabel: 'ring', contrastLabel: 'shell',
    options: [{ subjectId: 'a' }, { subjectId: 't' }], correctIndex: 1 };
  const r = scoreQuestion(q, 1, { startedAt: 0, completedAt: 1, changes: 0 });
  assert.equal(r.contrast_label, 'shell');
  assert.equal(r.ai_label, 'ring');
  assert.deepEqual(r.option_subject_ids, ['a', 't']);
});
