/** Browser tests of reviewing subjects. Study enrolment is in study.test.mjs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SUBJECTS } from '../src/demo-data.js';
import { LABEL_NAMES, CLASS_LABELS } from '../src/config.js';
import { open, lastPayload, lastRecord, mockPanoptes, midSession, enrolled, answerSurvey, SIGNED_IN } from './browser.mjs';

const [FIRST, SECOND] = DEMO_SUBJECTS;
const FIRST_LABEL = FIRST.metadata['#ai_label'];
// A class other than the AI's, for disagreeing with it.
const OTHER_LABEL = CLASS_LABELS.find(label => label !== FIRST_LABEL);

test('demo: agree with the AI after viewing the explanation', async () => {
  const { page, errors } = await open('', null, { participant: enrolled() });
  assert.equal(await page.isVisible('#demo-banner'), true);
  assert.equal(await page.textContent('#ai-label'), LABEL_NAMES[FIRST_LABEL]);
  assert.equal(await page.locator('#class-options .class-option').count(), CLASS_LABELS.length);
  // The AI's class is outlined as the AI's pick and preselected.
  assert.deepEqual(await page.$$eval('#class-options .is-ai', els => els.map(e => e.dataset.label)), [FIRST_LABEL]);
  assert.deepEqual(await page.$$eval('#class-options .is-selected', els => els.map(e => e.dataset.label)), [FIRST_LABEL]);
  assert.match(await page.textContent('#submit-button'), /Agree with the AI/);
  assert.equal(await page.isVisible('#explanation'), false);
  assert.equal(await page.isVisible('#saliency-image'), false);

  await page.click('#explain-button');
  assert.equal(await page.isVisible('#explanation'), true);
  assert.equal(await page.isVisible('#saliency-image'), true);
  assert.equal(await page.getAttribute('#explain-button', 'aria-expanded'), 'true');
  assert.equal(await page.locator('#class-scores .class-score').count(), Object.keys(JSON.parse(FIRST.metadata['#ai_probabilities'])).length);
  // Examples stay hidden until a class is opened.
  assert.equal(await page.locator('.neighbours:visible').count(), 0);

  // The AI's class shows factual examples; another class shows counterfactuals.
  const aiRow = `.class-score[data-label="${FIRST_LABEL}"] .score-row`;
  const otherRow = `.class-score[data-label="${OTHER_LABEL}"] .score-row`;
  await page.click(aiRow);
  assert.match(await page.textContent(`#neighbours-${FIRST_LABEL}`), new RegExp(`Why ${LABEL_NAMES[FIRST_LABEL]}\\?`));
  await page.click(otherRow);
  assert.equal(await page.isHidden(`#neighbours-${FIRST_LABEL}`), true, 'one class open at a time');
  assert.match(await page.textContent(`#neighbours-${OTHER_LABEL}`), new RegExp(`Why not ${LABEL_NAMES[OTHER_LABEL]}\\?`));
  assert.equal(await page.getAttribute(otherRow, 'aria-expanded'), 'true');
  assert.ok(await page.locator(`#neighbours-${OTHER_LABEL} img`).count() > 0);

  assert.equal(await page.locator('#heatmap-controls input[type=range]').count(), 0, 'no opacity slider');
  assert.equal(await page.$eval('#saliency-image', el => getComputedStyle(el).opacity), '0.6');
  await page.uncheck('#heatmap-toggle');
  assert.equal(await page.isVisible('#saliency-image'), false);

  await page.click('#submit-button');
  // One follow-up question per kind of explanation viewed.
  await answerSurvey(page, 'explanation_influence', 4);
  await page.waitForFunction(id => document.getElementById('subject-id').textContent === id, SECOND.id);

  const payload = await lastPayload(page);
  assert.deepEqual(payload.annotations, [{ task: 'T0', value: CLASS_LABELS.indexOf(FIRST_LABEL) }]);
  assert.deepEqual(payload.links.subjects, [FIRST.id]);
  assert.deepEqual((await lastRecord(page)).data.questionnaires.explanation_influence.responses,
    { saliency: 4, probabilities: 4, examples_factual: 4, examples_counterfactual: 4 });
  const { review } = (await lastRecord(page)).data;
  assert.equal(review.decision, 'accept');
  assert.equal(review.ai_label, FIRST_LABEL);
  assert.equal(review.chosen_label, FIRST_LABEL);
  assert.equal(review.selection_changes, 0);
  assert.equal(review.decision_path, 'after_explanation');
  assert.ok(review.events.some(e => e.type === 'heatmap_toggle' && e.detail === false));
  assert.deepEqual(review.examples_viewed, [FIRST_LABEL, OTHER_LABEL]);
  assert.equal(review.counterfactual_viewed, true);
  assert.deepEqual(review.explanation_parts, ['saliency', 'probabilities', 'examples']);
  assert.match(await page.textContent('#stats'), /1 reviewed · 1 accepted · 0 rejected/);

  // The next subject starts with the explanation closed again.
  assert.equal(await page.isVisible('#explanation'), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test('demo: picking another class with the keyboard is a rejection', async () => {
  const { page } = await open('', null, { participant: enrolled() });
  const otherKey = String(CLASS_LABELS.indexOf(OTHER_LABEL) + 1);
  await page.keyboard.press(otherKey);
  assert.deepEqual(await page.$$eval('#class-options .is-selected', els => els.map(e => e.dataset.label)), [OTHER_LABEL]);
  assert.match(await page.textContent('#submit-button'), new RegExp(`Disagree: it's ${LABEL_NAMES[OTHER_LABEL]}`));

  // Changing back and forth is recorded; only the final choice counts.
  await page.click(`.class-option[data-label="${FIRST_LABEL}"]`);
  await page.keyboard.press(otherKey);
  await page.keyboard.press('Enter');
  await page.waitForFunction(id => document.getElementById('subject-id').textContent === id, SECOND.id);
  const payload = await lastPayload(page);
  const { review } = (await lastRecord(page)).data;
  assert.equal(review.decision, 'reject');
  assert.equal(review.chosen_label, OTHER_LABEL);
  assert.equal(review.selection_changes, 3);
  assert.equal(review.decision_path, 'direct');
  assert.equal(payload.annotations[0].value, CLASS_LABELS.indexOf(OTHER_LABEL));
  assert.match(await page.textContent('#stats'), /1 reviewed · 0 accepted · 1 rejected/);
  await page.close();
});

test("?xai=never hides explanations entirely", async () => {
  const { page } = await open('?xai=never', null, { participant: enrolled() });
  assert.equal(await page.isVisible('#explain-button'), false);
  await page.keyboard.press('e');
  assert.equal(await page.isVisible('#explanation'), false);
  await page.click('#submit-button');
  await page.waitForSelector('#payload-preview:not([hidden])');
  const { review } = (await lastRecord(page)).data;
  assert.equal(review.explanation_mode, 'never');
  assert.equal(review.explanation_available, false);
  await page.close();
});

test("?xai=always opens the explanation up front", async () => {
  const { page } = await open('?xai=always', null, { participant: midSession() });
  assert.equal(await page.isVisible('#explanation'), true);
  assert.equal(await page.isVisible('#explain-button'), false);
  await page.close();
});

test('live: skips unlabelled subjects and posts a reject classification', async () => {
  const mock = mockPanoptes();
  const { page, errors } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: midSession(), auth: SIGNED_IN });
  assert.equal(await page.isVisible('#demo-banner'), false);
  assert.equal(await page.textContent('#project-name'), 'Galaxy Check');
  assert.equal(await page.textContent('#subject-id'), '901');
  assert.equal(await page.textContent('#ai-label'), 'Ring');
  assert.equal(await page.textContent('#confidence-text'), '66% confident');
  assert.equal(await page.isVisible('#talk-button'), true);
  assert.equal(await page.getAttribute('#subject-image', 'src'), 'https://cdn.test/b.jpg');

  await page.click('#explain-button');
  assert.equal(await page.isVisible('#saliency-image'), true);
  assert.equal(await page.isVisible('#part-probabilities'), false, 'only the saliency map was provided');

  assert.equal(await page.isHidden('#warning-banner'), true, 'workflow answers match the classes');
  await page.click('.class-option[data-label="shell"]');
  await page.click('#submit-button');
  await page.waitForSelector('#state-finished:not([hidden]), #state-review #feedback.success');
  assert.equal(mock.posted.length, 1);
  const c = mock.posted[0];
  assert.deepEqual(c.annotations, [{ task: 'T0', value: CLASS_LABELS.indexOf('shell') }]);
  assert.equal(c.metadata.ai_review.decision, 'reject');
  assert.deepEqual(c.links, { project: '123', workflow: '456', subjects: ['901'] });
  assert.equal(c.metadata.workflow_version, '7.2');
  assert.equal(c.metadata.source, 'second-look');
  assert.equal(c.metadata.ai_review.ai_confidence, 0.66);
  assert.equal(await page.isVisible('#payload-preview'), false, 'payload preview is demo/debug only');
  assert.deepEqual(errors, []);
  await page.close();
});

test('live: Done & Talk submits, then opens the subject on Talk', async () => {
  const mock = mockPanoptes();
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: enrolled(), auth: SIGNED_IN });
  await page.route('https://www.zooniverse.org/**', route => route.fulfill({ contentType: 'text/html', body: 'Talk' }));
  await page.click('#talk-button');
  await page.waitForURL('https://www.zooniverse.org/projects/someone/galaxies/talk/subjects/901');
  assert.equal(mock.posted.length, 1);
  assert.ok(mock.records[0].data.review.events.some(e => e.type === 'talk'));
  await page.close();
});

test('live: a failed submission keeps the subject and lets the volunteer retry', async () => {
  const mock = mockPanoptes({ failClassification: true });
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: midSession(), auth: SIGNED_IN });
  await page.click('#submit-button');
  await page.waitForSelector('#feedback.error');
  assert.match(await page.textContent('#feedback'), /Server unavailable/);
  assert.equal(await page.textContent('#subject-id'), '901');
  assert.equal(await page.isEnabled('#submit-button'), true);
  assert.equal(await page.isEnabled('.class-option[data-label="ring"]'), true);
  await page.close();
});
