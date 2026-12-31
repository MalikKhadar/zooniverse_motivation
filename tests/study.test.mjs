/** Browser tests of the study: joining, sessions, questionnaires and leaving. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, lastPayload, lastRecord, mockPanoptes, answerSurvey, enrolled, midSession, SIGNED_IN, PSEUDONYM } from './browser.mjs';

const SHEET = { waitFor: '#consent-button' };
const count = page => page.evaluate(() => window.__secondLook.participant.classificationCount);

async function answerEligibility(page, us, adult) {
  await page.check(`input[name=us][value=${us}]`, { force: true });
  await page.check(`input[name=adult][value=${adult}]`, { force: true });
  await page.click('#eligibility-form button[type=submit]');
}

/** Zooniverse must only ever get these. */
function assertNoStudyData({ metadata }) {
  assert.deepEqual(Object.keys(metadata).sort(), ['ai_review', 'context', 'finished_at', 'source', 'started_at',
    'user_agent', 'user_language', 'utc_offset', 'viewport', 'workflow_version']);
  assert.deepEqual(Object.keys(metadata.ai_review), ['decision', 'chosen_label', 'ai_label', 'ai_confidence', 'ai_model']);
  assert.deepEqual(Object.keys(metadata.context), ['unassisted', 'gold', 'assigned_workflow']);
}

/** Waits for the submitted classification, then for the next subject. */
async function settled(page, before) {
  await page.waitForFunction(n => window.__secondLook.participant.classificationCount > n
    && !window.__secondLook.state.busy, before);
}

test('joining: sheet, eligibility, intake, then an unassisted first galaxy and a check-in after the 3rd', async () => {
  const { page, errors } = await open('', null, SHEET);
  assert.match(await page.textContent('#info-sheet'), /Motivation and Oversight of AI/);
  assert.match(await page.textContent('#info-sheet'), /612-625-1650/);
  assert.equal(await page.isVisible('#leave-button'), false);
  await page.click('#consent-button');
  await answerEligibility(page, 'yes', 'yes');
  await answerSurvey(page, 'aias4', 8);
  await answerSurvey(page, 'explanation_familiarity', 2);
  await page.waitForSelector('#state-review:not([hidden])');
  assert.equal(await page.isVisible('#leave-button'), true);

  // First of the session: nothing from the AI, and nothing preselected.
  assert.equal(await page.isVisible('#suggestion'), false);
  assert.equal(await page.isVisible('#explain-button'), false);
  assert.equal(await page.locator('.class-option .ai-tag, .class-option.is-ai, .class-option.is-selected').count(), 0);
  assert.equal(await page.isDisabled('#submit-button'), true);
  await page.keyboard.press('Enter');
  await page.keyboard.press('e');
  assert.equal(await page.isVisible('#explanation'), false);
  await page.keyboard.press('3');
  await page.keyboard.press('Enter');
  await settled(page, 0);
  const first = await lastPayload(page);
  assertNoStudyData(first);
  assert.equal(first.metadata.ai_review.decision, 'unassisted');
  assert.equal(first.metadata.ai_review.ai_label, null);
  assert.deepEqual([first.metadata.context.unassisted, first.metadata.context.gold], [true, true]);
  const opening = (await lastRecord(page)).data;
  assert.equal(opening.session.position, 1);
  assert.equal(opening.session.started_at, opening.started_at, 'the session starts when its first galaxy appears');

  // Second: with the AI, and no questions.
  assert.equal(await page.isVisible('#suggestion'), true);
  await page.keyboard.press('Enter');
  await settled(page, 1);
  assert.deepEqual((await lastRecord(page)).data.questionnaires, {});

  // Third: submitted first, then needs and motivation.
  await page.keyboard.press('Enter');
  await page.waitForSelector('form[data-survey=needs]');
  assert.equal(await count(page), 3);
  await answerSurvey(page, 'needs', 3);
  await answerSurvey(page, 'sims', 5);
  await settled(page, 2);
  assertNoStudyData(await lastPayload(page));
  const third = (await lastRecord(page)).data;
  assert.equal(third.session.position, 3);
  assert.deepEqual(third.questionnaires, {}, 'the check-in is not part of the classification');

  // A returning participant isn't asked anything again.
  await page.reload();
  await page.waitForSelector('#state-review:not([hidden])');
  assert.equal(await page.isVisible('#suggestion'), true, 'still the same session');
  assert.deepEqual(errors, []);
  await page.close();
});

for (const [name, us, adult] of [['outside the US', 'no', 'yes'], ['under 18', 'yes', 'no']]) {
  test(`${name}: classifies without study questions or behaviour records`, async () => {
    const { page } = await open('', null, SHEET);
    await page.click('#consent-button');
    await answerEligibility(page, us, adult);
    await page.click('#classify-button');
    await page.waitForSelector('#state-review:not([hidden])');
    assert.equal(await page.isVisible('#leave-button'), false);
    assert.equal(await page.isVisible('#suggestion'), false, 'the first one is still unassisted');
    await page.keyboard.press('1');
    for (let n = 0; n < 4; n += 1) {
      if (n === 1) await page.click('#explain-button');
      await page.click('#submit-button');
      await settled(page, n);
      assertNoStudyData(await lastPayload(page));
      assert.equal(await lastRecord(page), null);
    }
    await page.close();
  });
}

test('declining goes straight to classifying', async () => {
  const { page } = await open('', null, SHEET);
  await page.click('#decline-button');
  await page.waitForSelector('#state-review:not([hidden])');
  await page.reload();
  await page.waitForSelector('#state-review:not([hidden])');
  await page.close();
});

test('leaving during the questions about an explanation submits only the classification', async () => {
  const { page, errors } = await open('', null, {
    participant: enrolled({ session: { number: 1, position: 2, startedAt: Date.now(), lastAt: Date.now() } }),
  });
  await page.click('#explain-button');
  await page.click('#submit-button');
  await page.waitForSelector('form[data-survey=explanation_influence]');

  await page.click('#leave-button');
  await page.click('#leave-dialog button[value=stay]');
  assert.equal(await page.isVisible('form[data-survey=explanation_influence]'), true, 'staying changes nothing');
  await page.click('#leave-button');
  await page.click('#leave-confirm');
  await settled(page, 10);
  assertNoStudyData(await lastPayload(page));
  assert.equal(await lastRecord(page), null);
  assert.equal(await page.isVisible('#leave-button'), false);
  assert.equal(await page.isVisible('#suggestion'), true, 'the AI is still there');
  assert.deepEqual(errors, []);
  await page.close();
});

test('coming back after more than an hour swaps in an unassisted galaxy', async () => {
  const { page } = await open('', null, { participant: enrolled() });
  const shown = await page.textContent('#subject-id');
  assert.equal(await page.isVisible('#suggestion'), true);
  await page.evaluate(() => {
    const { participant } = window.__secondLook;
    participant.data.session.lastAt -= 61 * 60_000;
    participant.save();
  });
  await page.click('#submit-button');
  await page.waitForSelector('#unassisted-note:not([hidden])');
  assert.equal(await count(page), 10, 'the click did not submit');
  await page.keyboard.press('2');
  await page.keyboard.press('Enter');
  await settled(page, 10);
  assert.deepEqual((await lastRecord(page)).data.session.number, 3);
  assert.equal(await page.textContent('#subject-id'), shown, 'the earlier galaxy comes back');
  await page.close();
});

test('live: the unassisted galaxy comes from, and is recorded in, the gold workflow', async () => {
  const mock = mockPanoptes();
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, {
    participant: midSession({ session: null }), auth: SIGNED_IN,
  });
  assert.equal(await page.textContent('#subject-id'), '500');
  await page.keyboard.press('4');
  await page.keyboard.press('Enter');
  await settled(page, 10);
  assert.deepEqual(mock.posted[0].links, { project: '123', workflow: '789', subjects: ['500'] });
  assert.equal(mock.posted[0].metadata.context.assigned_workflow, '456');
  assert.equal(await page.textContent('#subject-id'), '901');
  await page.close();
});

test('live: without a gold workflow the first galaxy has its prediction withheld', async () => {
  const mock = mockPanoptes();
  const { page } = await open('?project=123&workflow=456', mock.setup, { participant: midSession({ session: null }), auth: SIGNED_IN });
  assert.match(await page.textContent('#warning-banner'), /goldWorkflowId/);
  assert.equal(await page.textContent('#subject-id'), '901');
  assert.equal(await page.isVisible('#suggestion'), false);
  await page.keyboard.press('4');
  await page.keyboard.press('Enter');
  await settled(page, 10);
  assert.equal(mock.posted[0].metadata.context.gold, false);
  await page.close();
});

test('live: joining needs sign-in, and answers given first carry over to the account', async () => {
  const mock = mockPanoptes();
  const setup = async (page) => {
    await mock.setup(page);
    // Zooniverse signs the volunteer in and sends them back with a token.
    await page.route('https://panoptes.zooniverse.org/oauth/authorize**', (route) => {
      const redirect = new URL(route.request().url()).searchParams.get('redirect_uri');
      route.fulfill({ status: 302, headers: { Location: `${redirect}#access_token=abc&expires_in=7200` } });
    });
  };
  const { page, errors } = await open('?project=123&workflow=456&gold=789', setup, SHEET);
  await page.click('#consent-button');
  await answerEligibility(page, 'yes', 'yes');
  await page.click('#sign-in-button');
  await answerSurvey(page, 'aias4', 5); // not the sheet again
  assert.equal(new URL(page.url()).search, '?project=123&workflow=456&gold=789');
  assert.equal(new URL(page.url()).hash, '');
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes('participant'))), ['second-look:participant:123:77']);
  await answerSurvey(page, 'explanation_familiarity', 1);
  await page.waitForSelector('#state-review:not([hidden])');
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('second-look:outbox')).length);
  assert.deepEqual(mock.records.map(r => r.type), ['consent', 'intake', 'intake']);
  assert.ok(mock.records.every(r => r.participant === PSEUDONYM));
  assert.equal(mock.records[0].data.info_sheet_version, '1');
  assert.deepEqual(mock.records[1].data.responses, { life: 5, work: 5, future_use: 5, humanity: 5 });
  assert.ok(!JSON.stringify(mock.records).includes('someone'), 'no Zooniverse username');

  // When the sign-in expires nothing is sent until they choose.
  await page.evaluate(() => { window.__secondLook.auth.expiresAt = 1; });
  await page.keyboard.press('1');
  await page.click('#submit-button');
  await page.waitForSelector('#sign-in-button');
  assert.match(await page.textContent('#state-survey'), /expired/);
  assert.equal(await page.isVisible('#leave-button'), false);
  assert.equal(mock.posted.length, 0);
  await page.click('#no-sign-in-button');
  await page.waitForSelector('#state-review:not([hidden])');
  await page.click('#submit-button');
  await settled(page, 0);
  assertNoStudyData(mock.posted[0]);
  assert.equal(mock.records.length, 3, 'nothing more for the study');

  // Coming back signed out: not the sheet again, but a choice to sign in.
  await page.reload();
  await page.waitForSelector('#sign-in-button');
  assert.deepEqual(errors, []);
  await page.close();
});

test('live: without sign-in set up, everyone only classifies', async () => {
  const mock = mockPanoptes({ clientId: '' });
  const { page } = await open('?project=123&workflow=456', mock.setup);
  assert.match(await page.textContent('#warning-banner'), /oauthClientId/);
  assert.equal(await page.isVisible('#auth-button'), false);
  await page.close();
});

for (const [name, join] of [['declines', false], ['agrees but does not sign in', true]]) {
  test(`live: a signed-out visitor who ${name} classifies without the study`, async () => {
    const mock = mockPanoptes();
    const headers = [];
    const { page, errors } = await open('?project=123&workflow=456&gold=789', async (p) => {
      await mock.setup(p);
      p.on('request', q => q.url().endsWith('/classifications') && headers.push(q.headers()));
    }, SHEET);
    if (join) {
      await page.click('#consent-button');
      await answerEligibility(page, 'yes', 'yes');
      await page.click('#no-sign-in-button');
    } else {
      await page.click('#decline-button');
    }
    await page.waitForSelector('#state-review:not([hidden])');
    assert.equal(await page.isVisible('#unassisted-note'), true);
    assert.equal(await page.isVisible('#leave-button'), false);
    assert.equal(await page.textContent('#auth-button'), 'Sign in');
    await page.keyboard.press('1');
    await page.keyboard.press('Enter');
    await settled(page, 0);
    await page.click('#explain-button');
    await page.click('#submit-button');
    await settled(page, 1);
    assert.equal(mock.posted.length, 2);
    mock.posted.forEach(assertNoStudyData);
    assert.equal(mock.records.length, 0);
    assert.ok(headers.length && headers.every(h => !h.authorization), 'sent anonymously');

    // Only those who agreed are offered sign-in again next time.
    await page.reload();
    await page.waitForSelector(join ? '#sign-in-button' : '#state-review:not([hidden])');
    assert.deepEqual(errors, []);
    await page.close();
  });
}

const atThird = () => ({
  participant: enrolled({ session: { number: 1, position: 2, startedAt: Date.now(), lastAt: Date.now() } }), auth: SIGNED_IN,
});

test('live: each check-in questionnaire is its own record, and reloading asks what is left', async () => {
  const mock = mockPanoptes();
  const { page, errors } = await open('?project=123&workflow=456&gold=789', mock.setup, atThird());
  await page.click('#submit-button');
  await answerSurvey(page, 'needs', 3);
  await page.waitForSelector('form[data-survey=sims]');
  await page.reload();
  await answerSurvey(page, 'sims', 5);
  await page.waitForSelector('#state-review:not([hidden])');
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('second-look:outbox')).length);
  assert.equal(mock.posted.length, 1);
  assertNoStudyData(mock.posted[0]);
  assert.deepEqual(mock.records.map(r => [r.type, r.data.survey]),
    [['classification', undefined], ['check_in', 'needs'], ['check_in', 'sims']]);
  const [classification, needs, sims] = mock.records.map(r => r.data);
  assert.deepEqual(needs.responses, { autonomy: 3, competence: 3, relatedness: 3 });
  assert.equal(Object.values(sims.responses).filter(v => v === 5).length, 16);
  for (const checkIn of [needs, sims]) {
    assert.equal('scores' in checkIn, false, 'only raw answers are saved');
    assert.equal(checkIn.classification_id, classification.classification_id);
    assert.deepEqual(checkIn.session, classification.session);
  }
  await page.reload();
  await page.waitForSelector('#state-review:not([hidden])');
  assert.deepEqual(errors, [], 'nothing is left to ask');
  await page.close();
});

test('live: leaving during the check-in keeps what was already sent', async () => {
  const mock = mockPanoptes();
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, atThird());
  await page.click('#submit-button');
  await answerSurvey(page, 'needs', 3);
  await page.waitForSelector('form[data-survey=sims]');
  await page.click('#leave-button');
  await page.click('#leave-confirm');
  await page.waitForSelector('#state-finished:not([hidden])'); // the mock has one galaxy
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('second-look:outbox')).length);
  assert.deepEqual(mock.records.map(r => r.type), ['classification', 'check_in', 'withdrawal']);
  await page.close();
});

test('a failed submission after the questionnaires does not ask them again', async () => {
  const mock = mockPanoptes({ failClassification: true });
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, {
    ...atThird(),
  });
  await page.click('#explain-button');
  await page.click('#submit-button');
  await answerSurvey(page, 'explanation_influence', 5);
  await page.waitForSelector('#feedback.error');
  await page.click('#submit-button');
  await page.waitForFunction(() => !window.__secondLook.state.busy);
  assert.equal(mock.posted.length, 2);
  assert.equal(await page.isVisible('#state-review'), true, 'not asked again');
  assert.equal(mock.records.length, 0, 'no study record without a classification, and no check-in');
  await page.close();
});

test('live: study records catch up after the study server was down', async () => {
  let up = false;
  const mock = mockPanoptes({ studyServerUp: () => up });
  const { page, errors } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: enrolled(), auth: SIGNED_IN });
  await page.click('#submit-button');
  await settled(page, 10);
  assertNoStudyData(mock.posted[0]);
  assert.equal(mock.records.length, 0);
  await page.click('#leave-button');
  // Saved during the click itself, so closing the tab straight after can't lose it.
  assert.deepEqual(await page.evaluate(() => {
    document.getElementById('leave-confirm').click();
    return JSON.parse(localStorage.getItem('second-look:outbox')).map(r => r.type);
  }), ['classification', 'withdrawal']);
  up = true;
  await page.reload();
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('second-look:outbox')).length);
  assert.deepEqual(mock.records.map(r => r.type), ['classification', 'withdrawal']);
  assert.equal(mock.records[0].data.classification_id, '1');
  assert.equal(mock.records[0].data.review.decision, 'accept');
  assert.deepEqual(errors, []);
  await page.close();
});

test('live: without a study server there are no answers from the AI', async () => {
  const mock = mockPanoptes({ serverUrl: '' });
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { auth: SIGNED_IN });
  assert.match(await page.textContent('#error-message'), /serverUrl/);
  await page.close();
});

test('live: people in the study get the version the server picks, for the whole session', async () => {
  const mock = mockPanoptes({ studyState: { status: 'enrolled', intake: ['aias4', 'explanation_familiarity'] } });
  const { page, errors } = await open('?project=123&workflow=456&gold=789', mock.setup, {
    participant: enrolled({ session: null }), auth: SIGNED_IN,
  });
  assert.equal(await page.isVisible('#unassisted-note'), true);
  await page.keyboard.press('1');
  await page.keyboard.press('Enter');
  await settled(page, 10);
  assert.ok(!(await page.innerText('body')).includes('-model'), 'the version is not shown');
  await page.click('#submit-button');
  await page.waitForSelector('#state-finished:not([hidden])');
  await page.waitForFunction(() => localStorage.getItem('second-look:outbox') === '[]');
  assert.deepEqual(mock.records.map(r => r.data.session.model), ['group-model', 'group-model']);
  assert.equal(mock.records[1].data.review.ai_model, 'group-model');
  assert.ok(mock.asked.length && mock.asked.every(path => path.startsWith('group-model/')), String(mock.asked));
  assert.deepEqual(errors, []);
  await page.close();
});

test('live: a new version waits for the next session', async () => {
  const mock = mockPanoptes({ studyState: { status: 'enrolled' } });
  const session = { number: 2, position: 5, startedAt: Date.now() - 60_000, lastAt: Date.now() - 1_000, model: 'earlier-model' };
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: enrolled({ session }), auth: SIGNED_IN });
  assert.ok(mock.asked.every(path => path.startsWith('earlier-model/')), String(mock.asked));
  await page.evaluate(() => {
    const { participant, restartLapsedSession } = window.__secondLook;
    participant.data.session.lastAt -= 61 * 60_000;
    participant.save();
    restartLapsedSession();
  });
  await page.waitForSelector('#unassisted-note:not([hidden])');
  await page.keyboard.press('1');
  await page.keyboard.press('Enter');
  await settled(page, 10);
  assert.equal(mock.asked.at(-1).split('/')[0], 'group-model');
  assert.equal(await page.isVisible('#suggestion'), true);
  await page.close();
});

test('live: people outside the study get the public version', async () => {
  const mock = mockPanoptes();
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: midSession(), auth: SIGNED_IN });
  assert.equal(mock.asked[0], 'current');
  assert.ok(mock.asked.slice(1).every(path => path.startsWith('public-model/')), String(mock.asked));
  await page.close();
});

test('live: when the AI cannot be reached, no galaxy is shown without it', async () => {
  let up = false;
  const mock = mockPanoptes({ modelsUp: () => up });
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: midSession(), auth: SIGNED_IN });
  assert.match(await page.textContent('#error-message'), /can't reach the AI/);
  assert.equal(await page.isVisible('#state-review'), false);
  up = true;
  await page.reload();
  await page.waitForSelector('#state-review:not([hidden])');
  assert.equal(await page.isVisible('#suggestion'), true);
  await page.close();
});

test('live: coming back after the sign-in expired asks for sign-in, not an error', async () => {
  const mock = mockPanoptes();
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: enrolled(), auth: SIGNED_IN });
  await page.evaluate(() => {
    const { participant, auth, restartLapsedSession } = window.__secondLook;
    participant.data.session.lastAt -= 180 * 60_000;
    participant.save();
    auth.expiresAt = 1;
    restartLapsedSession();
  });
  assert.equal(await page.isVisible('#state-review'), true);
  await page.click('#submit-button');
  await page.waitForSelector('#sign-in-button');
  assert.equal(mock.posted.length, 0);
  await page.close();
});

/** What the study server says about someone who has taken part on another device. */
const ELSEWHERE = {
  status: 'enrolled', consent: { info_sheet_version: '1' }, intake: ['aias4', 'explanation_familiarity'],
  last: {
    at: new Date(Date.now() - 60_000).toISOString(), classification_number: 7,
    session: { number: 3, position: 4, started_at: new Date(Date.now() - 600_000).toISOString() },
  },
};

test('live: a participant carries on in a new browser under the same pseudonym', async () => {
  const mock = mockPanoptes({ studyState: ELSEWHERE });
  const { page, errors } = await open('?project=123&workflow=456&gold=789', mock.setup, { auth: SIGNED_IN });
  // No sheet, no intake, and no new unassisted galaxy: the same session goes on.
  assert.equal(await page.isVisible('#suggestion'), true);
  await page.click('#submit-button');
  await settled(page, 7);
  await page.waitForFunction(() => localStorage.getItem('second-look:outbox') === '[]');
  assert.deepEqual(mock.records.map(r => [r.type, r.participant]), [['classification', PSEUDONYM]]);
  assert.equal(mock.records[0].data.classification_number, 8);
  assert.deepEqual([mock.records[0].data.session.number, mock.records[0].data.session.position], [3, 5]);
  assert.deepEqual(errors, []);
  await page.close();
});

test('live: a check-in left unfinished in one browser carries on in another', async () => {
  const session = { ...ELSEWHERE.last.session, position: 3, model: 'group-model' };
  const last = { ...ELSEWHERE.last, classification_id: '70', session, check_in: ['needs'] };
  const mock = mockPanoptes({ studyState: { ...ELSEWHERE, last } });
  const { page, errors } = await open('?project=123&workflow=456&gold=789', mock.setup, {
    auth: SIGNED_IN, waitFor: 'form.survey',
  });
  await answerSurvey(page, 'sims', 5); // not the needs again
  await page.waitForSelector('#state-review:not([hidden])');
  await page.waitForFunction(() => localStorage.getItem('second-look:outbox') === '[]');
  assert.deepEqual(mock.records.map(r => [r.type, r.data.survey, r.data.classification_id]), [['check_in', 'sims', '70']]);
  assert.deepEqual(mock.records[0].data.session, session);
  assert.deepEqual(errors, []);
  await page.close();
});

test('live: a check-in finished in another browser is not asked again here', async () => {
  const session = { number: 2, position: 3, startedAt: Date.now() - 60_000, lastAt: Date.now() - 1_000 };
  const last = {
    at: new Date(session.lastAt - 50).toISOString(), classification_id: '70', classification_number: 10,
    session: { number: 2, position: 3, started_at: new Date(session.startedAt).toISOString(), model: 'group-model' },
    check_in: ['needs', 'sims'],
  };
  const mock = mockPanoptes({ studyState: { ...ELSEWHERE, last } });
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, {
    participant: enrolled({ session, checkIn: { surveys: ['needs', 'sims'], after: { classification_id: '70' } } }),
    auth: SIGNED_IN, waitFor: '#state-review:not([hidden]), form.survey',
  });
  assert.equal(await page.isVisible('#state-review'), true);
  await page.close();
});

test('live: leaving the study holds in every browser', async () => {
  const mock = mockPanoptes({ studyState: { ...ELSEWHERE, status: 'withdrawn' } });
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { participant: enrolled(), auth: SIGNED_IN });
  assert.equal(await page.isVisible('#leave-button'), false);
  await page.click('#submit-button');
  await settled(page, 10);
  assertNoStudyData(mock.posted[0]);
  assert.equal(mock.records.length, 0);
  await page.close();
});

test('live: the sheet offers sign-in to people already taking part', async () => {
  const mock = mockPanoptes();
  const { page } = await open('?project=123&workflow=456', mock.setup, SHEET);
  await page.route('https://panoptes.zooniverse.org/oauth/authorize**', route => route.fulfill({ body: 'Zooniverse' }));
  await page.click('#already-button');
  await page.waitForURL('https://panoptes.zooniverse.org/oauth/authorize**');
  await page.close();
});

test('live: nobody new can join while the study server is down', async () => {
  const mock = mockPanoptes({ studyServerUp: () => false, modelsUp: () => false });
  const { page } = await open('?project=123&workflow=456&gold=789', mock.setup, { auth: SIGNED_IN });
  assert.match(await page.textContent('#error-message'), /can't reach the AI/);
  assert.equal(await page.isVisible('#leave-button'), false);
  await page.close();
});
