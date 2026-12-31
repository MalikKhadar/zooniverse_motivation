/**
 * Shared browser-test helpers: a throwaway static server, a mocked Panoptes
 * (nothing talks to the live API), and ways to start part-way into the study.
 */
import { before, after } from 'node:test';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CLASS_LABELS } from '../src/config.js';

const STUDY_URL = 'https://study.test/study';
export const PSEUDONYM = 'ab'.repeat(16);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
};

let server, browser, baseUrl;

before(async () => {
  server = http.createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = join(ROOT, path === '/' ? 'index.html' : normalize(path));
    if (!file.startsWith(ROOT)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}/`;
  // CHROMIUM_PATH lets you reuse a preinstalled Chromium instead of `npx playwright install`.
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
});

after(async () => {
  await browser?.close();
  await new Promise(r => server?.close(r));
});

/** A volunteer in the middle of a session, not taking part in the study unless told otherwise. */
export const midSession = (overrides = {}) => ({
  id: PSEUDONYM, status: 'declined', consent: null, intake: {}, classificationCount: 10,
  session: { number: 2, position: 10, startedAt: Date.now() - 60_000, lastAt: Date.now() - 1_000 },
  ...overrides,
});

/** Both intake questionnaires already answered, and a model version chosen for the session. */
export const enrolled = ({ session, ...overrides } = {}) => midSession({
  status: 'enrolled', consent: { info_sheet_version: '1' }, consentSent: true,
  intake: { aias4: true, explanation_familiarity: true }, ...overrides,
  session: session === null ? null : { model: 'group-model', ...midSession().session, ...session },
});

export const SIGNED_IN = { token: 'tok', expiresAt: Date.now() + 7_200_000, login: 'someone', userId: '77' };

export async function open(query = '', setup, {
  waitFor = '#state-review:not([hidden]), #state-error:not([hidden])',
  participant = null, // seeds the stored record
  auth = null,        // seeds a signed-in Zooniverse account
} = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  if (setup) await setup(page);
  // Seed once per tab, so a reload keeps what the app stored.
  await page.addInitScript(({ participant, auth, query }) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    if (auth) sessionStorage.setItem('second-look:token', JSON.stringify(auth));
    const project = new URLSearchParams(query).get('project');
    const key = `second-look:participant:${project ? `${project}${auth ? `:${auth.userId}` : ''}` : 'demo'}`;
    if (participant) localStorage.setItem(key, JSON.stringify(participant));
  }, { participant, auth, query });
  await page.goto(baseUrl + query);
  await page.waitForSelector(waitFor);
  return { page, errors };
}

const lastSent = async page => JSON.parse(await page.textContent('#payload-json'));
export const lastPayload = async page => (await lastSent(page)).to_zooniverse;
export const lastRecord = async page => (await lastSent(page)).to_study_server;

export function mockPanoptes({ failClassification = false, serverUrl = STUDY_URL, clientId = 'client-1', studyServerUp = () => true, modelsUp = () => true, studyState = {} } = {}) {
  const posted = [];
  const asked = []; // which of the AI's files the page asked for
  const records = []; // what the study server received
  const json = (route, body, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });

  const setup = async (page) => {
    await page.route('**/src/config.js', async route => route.fulfill({
      contentType: 'text/javascript',
      body: (await readFile(join(ROOT, 'src', 'config.js'), 'utf8'))
        .replace(/serverUrl: '.*'/, `serverUrl: '${serverUrl}'`)
        .replace(/oauthClientId: '.*'/, `oauthClientId: '${clientId}'`),
    }));
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
    await page.route(`${STUDY_URL}/me`, async (route) => {
      if (!studyServerUp()) return route.abort();
      return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({
        participant: PSEUDONYM, status: null, consent: null, intake: [], last: null,
        model: studyState.status === 'enrolled' || records.some(r => r.type === 'consent') ? 'group-model' : null, ...studyState,
      }) });
    });
    await page.route(`${STUDY_URL}/models/**`, async (route) => {
      if (!modelsUp()) return route.abort();
      const path = new URL(route.request().url()).pathname.replace('/study/models/', '');
      asked.push(path);
      if (path.endsWith('.png')) return route.fulfill({ body: await readFile(join(ROOT, 'demo', 'morphology', 'ring1-saliency.png')) });
      if (path === 'current') return json(route, { model: 'public-model' });
      if (!path.endsWith('/SL0901.json')) return json(route, { error: 'not found' }, 404);
      return json(route, { '#ai_label': 'ring', '#ai_confidence': 0.66, '#ai_saliency': 'SL0901.png', '#ai_model': path.split('/')[0] });
    });
    await page.route(`${STUDY_URL}/records`, async (route) => {
      if (!studyServerUp()) return route.abort();
      if (route.request().method() === 'POST') {
        const record = JSON.parse(route.request().postData());
        if (!records.some(r => r.id === record.id)) records.push(record); // as the real server does
      }
      return route.fulfill({ status: 201, body: '{}', headers: cors });
    });
    await page.route('https://panoptes.zooniverse.org/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: {
          'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*',
        } });
      }
      if (url.pathname === '/api/projects/123') {
        return json(route, { projects: [{ id: '123', slug: 'someone/galaxies', display_name: 'Galaxy Check', links: { active_workflows: ['456'] } }] });
      }
      if (url.pathname === '/api/workflows/456') {
        return json(route, { workflows: [{ id: '456', version: '7.2', tasks: { T0: { type: 'single', answers: CLASS_LABELS.map(label => ({ label })) } } }] });
      }
      if (url.pathname === '/api/me') {
        return json(route, { users: [{ id: '77', login: 'someone' }] });
      }
      if (url.pathname === '/api/workflows/789') {
        return json(route, { workflows: [{ id: '789', version: '1.1', tasks: { T0: { type: 'single', answers: CLASS_LABELS.map(label => ({ label })) } } }] });
      }
      if (url.pathname === '/api/subjects/queued' && url.searchParams.get('workflow_id') === '789') {
        return json(route, { subjects: [{ id: '500', locations: [{ 'image/jpeg': 'https://cdn.test/gold.jpg' }], metadata: {} }] });
      }
      if (url.pathname === '/api/subjects/queued') {
        return json(route, { subjects: [
          { id: '900', locations: [{ 'image/jpeg': 'https://cdn.test/a.jpg' }], metadata: { id: 'SL0900' } }, // the AI has no answer for this one
          { id: '901', locations: [{ 'image/jpeg': 'https://cdn.test/b.jpg' }, { 'image/jpeg': 'https://cdn.test/b-minmask.jpg' }],
            metadata: { id: 'SL0901' } },
        ] });
      }
      if (url.pathname === '/api/classifications' && req.method() === 'POST') {
        posted.push(JSON.parse(req.postData()).classifications);
        return failClassification
          ? json(route, { errors: [{ message: 'Server unavailable' }] }, 503)
          : json(route, { classifications: [{ id: '1' }] }, 201);
      }
      return json(route, { errors: [{ message: `unmocked ${url.pathname}` }] }, 404);
    });
    await page.route('https://cdn.test/**', async (route) => {
      route.fulfill({ body: await readFile(join(ROOT, 'demo', 'morphology', 'ring1.jpg')) });
    });
  };
  return { posted, records, asked, setup };
}

/** Answers every item with `value` and submits. */
export async function answerSurvey(page, id, value) {
  const form = page.locator(`form.survey[data-survey="${id}"]`);
  await form.waitFor();
  const submit = form.locator('button[type=submit]');
  if (!await submit.isDisabled()) throw new Error('could continue before answering');
  for (const fieldset of await form.locator('.likert-item').all()) {
    await fieldset.locator('label', { has: page.locator(`input[value="${value}"]`) }).click();
  }
  await submit.click();
}
