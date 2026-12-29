/* An API key pasted in the admin card, end to end: the routes file the key, the job runner
 * decrypts it, the HTTP adapter puts it on the wire with the real undici fetch, the pipeline
 * parses and validates the answer, and the proposal lands in the user's record. The only
 * fake is the provider — a local HTTP server that speaks each provider's wire shape and
 * records what it was sent — reached through the base-URL override the config supports.
 *
 * This is the test that says "if somebody puts in an API key it actually works", short of
 * spending money against the real endpoint.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempData, writeState, sampleState } from './helpers.mjs';

const DIR = tempData();
const cfg = await import('../coach/config.js');
const jobs = await import('../coach/jobs.js');
const { coachRoutes } = await import('../coach/routes.js');
const { forcePrivilegeVerdict } = await import('../coach/adapters/spawn.js');
forcePrivilegeVerdict({ ok: true, dropped: false, why: 'pinned by the test suite' });

/* ---------- a provider on localhost ---------- */
const seen = [];
const REVIEW_NOCHANGE = { coach_contract: 1, nochange: true, reading: 'Plan not trained long enough to judge.' };
const REVIEW_CHANGE = {
  coach_contract: 1,
  summary: 'Top sets at RPE 10 on the dumbbell press; one set less.',
  evidence: { from: '2026-07-20', to: '2026-07-20', sessions: 1 },
  changes: [{ id: 'c1', type: 'sets', target: { routineId: 'r1', exId: '0001' }, before: 3, after: 2, why: 'stalls ≥ 2 and every top set at RPE 10' }],
  notes: []
};
let answerWith = REVIEW_NOCHANGE;
let failFirst = 0;
let rejectGeminiSchema = false;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const rec = { url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
    seen.push(rec);
    const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    // Model listings, one shape per provider.
    if (req.method === 'GET' && req.url.startsWith('/v1/models') && !req.url.startsWith('/v1beta')) return send(200, { data: [{ id: 'model-a' }, { id: 'model-b' }] });
    if (req.method === 'GET' && req.url.startsWith('/v1beta/models')) return send(200, { models: [{ name: 'models/gem-a', supportedGenerationMethods: ['generateContent'] }] });
    if (failFirst > 0) { failFirst--; return send(529, { error: { type: 'overloaded_error', message: 'Overloaded' } }); }
    if (rejectGeminiSchema && rec.body?.generationConfig?.responseSchema) {
      return send(400, { error: { message: 'Invalid generation_config.response_schema.properties.items' } });
    }
    const text = JSON.stringify(answerWith);
    if (req.url === '/v1/messages') return send(200, { content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
    // Chat Completions and Gemini answer a stream for real, in chunks, the way they do (#1035).
    const stream = events => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      events.forEach((e, i) => setTimeout(() => { res.write(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`); if (i === events.length - 1) res.end(); }, i * 5));
    };
    const half = Math.floor(text.length / 2);
    if (req.url === '/v1/chat/completions') {
      if (rec.body && rec.body.stream) return stream([{ choices: [{ delta: { content: text.slice(0, half) } }] }, { choices: [{ delta: { content: text.slice(half) }, finish_reason: 'stop' }] }, '[DONE]']);
      return send(200, { choices: [{ message: { content: text }, finish_reason: 'stop' }] });
    }
    if (/^\/v1beta\/models\/.+:streamGenerateContent\?alt=sse$/.test(req.url)) return stream([{ candidates: [{ content: { parts: [{ text: text.slice(0, half) }] } }] }, { candidates: [{ content: { parts: [{ text: text.slice(half) }] }, finishReason: 'STOP' }] }]);
    if (/^\/v1beta\/models\/.+:generateContent$/.test(req.url)) return send(200, { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] });
    send(404, { error: { message: 'unknown route ' + req.url } });
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

/* ---------- the routes, driven like server.js drives them ---------- */
const admin = { id: 'admin', name: 'Admin' };
const fakeReq = (body, user = admin) => ({ headers: {}, _body: body, _user: user });
const fakeRes = () => { const r = { status: 0, body: null }; return r; };
const routes = coachRoutes({
  json: (res, code, obj) => { res.status = code; res.body = obj; },
  readBody: async req => req._body || {},
  readSession: req => req._user,
  requireAdmin: (req, res) => { if (req._user?.id === 'admin') return req._user; res.status = 403; return null; }
});
const call = async (route, body) => { const res = fakeRes(); await routes[route](fakeReq(body), res); return res; };

async function settle(uid, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const s = jobs.status(uid);
    if (!s.job) return s;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('job never finished');
}

/** Paste a key for `provider`, point it at the local server, choose a model, run a review. */
async function runReview(provider, key, uid) {
  seen.length = 0;
  cfg.reset();
  cfg.save({ enabled: true, provider, authMode: 'instance', auth: {}, models: {}, boundUid: {}, log: [], caps: { perProfileDaily: 50, instanceDaily: 0 },
    providerOptions: { [provider]: { baseUrl: BASE } } });
  let r = await call('POST /api/admin/coach/connect', { type: 'apikey', token: key });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await call('POST /api/admin/coach/models', {});
  assert.equal(r.body.ok, true, 'the pasted key lists models: ' + JSON.stringify(r.body));
  assert.ok(r.body.models.length >= 1);
  r = await call('POST /api/admin/coach/config', { model: r.body.models[0] });
  assert.equal(r.status, 200);
  writeState(DIR, uid, sampleState());
  jobs.enqueue(uid, { kind: 'review' });
  await settle(uid);
  return jobs.readUser(uid);
}

test('Anthropic: the pasted key travels as x-api-key, the rules are the cached system block, and the review lands', async () => {
  answerWith = REVIEW_CHANGE;
  const rec = await runReview('anthropic', 'sk-ant-test-123', 'u-anthropic');
  const job = seen.find(s => s.url === '/v1/messages');
  assert.ok(job, 'a /v1/messages request was made');
  assert.equal(job.headers['x-api-key'], 'sk-ant-test-123');
  assert.equal(job.headers['anthropic-version'], '2023-06-01');
  assert.equal(job.body.model, 'model-a');
  assert.ok(Array.isArray(job.body.system) && job.body.system[0].cache_control?.type === 'ephemeral', 'rules block is marked cacheable');
  assert.match(job.body.system[0].text, /Output is JSON and nothing else/);
  assert.match(job.body.messages[0].content, /"coach_contract":1/);
  assert.ok(!JSON.stringify(job.body).includes('sk-ant-test'), 'the key is never in the body');
  assert.ok(!seen.some(s => s.url.includes('sk-ant')), 'the key is never in a URL');
  assert.equal(rec.history.at(-1).outcome, 'ready', JSON.stringify(rec.history.at(-1)));
  assert.equal(rec.pending.changes.length, 1);
  assert.equal(rec.pending.changes[0].type, 'sets');
  // Every profile may use an API key: a second profile is not refused.
  writeState(DIR, 'u-anthropic-2', sampleState());
  assert.doesNotThrow(() => jobs.enqueue('u-anthropic-2', { kind: 'review' }));
  await settle('u-anthropic-2');
  assert.equal(jobs.readUser('u-anthropic-2').history.at(-1).outcome, 'ready');
});

test('OpenAI: bearer auth, json_schema response format, max_completion_tokens; "nothing to change" is its own outcome', async () => {
  answerWith = REVIEW_NOCHANGE;
  const rec = await runReview('openai', 'sk-oa-test-456', 'u-openai');
  const job = seen.find(s => s.url === '/v1/chat/completions');
  assert.ok(job);
  assert.equal(job.headers.authorization, 'Bearer sk-oa-test-456');
  assert.equal(job.body.response_format.type, 'json_schema');
  assert.ok('max_completion_tokens' in job.body);
  assert.equal(job.body.messages[0].role, 'system');
  assert.equal(rec.history.at(-1).outcome, 'nochange');
  assert.match(rec.history.at(-1).reading, /not trained/);
});

test('Gemini: x-goog-api-key header, streamGenerateContent, JSON mime type', async () => {
  answerWith = REVIEW_NOCHANGE;
  await runReview('gemini', 'AIza-test-789', 'u-gemini');
  const job = seen.find(s => /:streamGenerateContent\?alt=sse$/.test(s.url));
  assert.ok(job);
  assert.equal(job.headers['x-goog-api-key'], 'AIza-test-789');
  assert.ok(!job.url.includes('key='), 'never ?key=');
  assert.equal(job.body.generationConfig.responseMimeType, 'application/json');
  assert.match(job.body.systemInstruction.parts[0].text, /openGym Coach/);
});

test('an overloaded provider is retried and the job still succeeds', async () => {
  answerWith = REVIEW_NOCHANGE;
  failFirst = 1;
  const rec = await runReview('anthropic', 'sk-ant-retry', 'u-retry');
  assert.equal(seen.filter(s => s.url === '/v1/messages').length, 2, 'one 529, one 200');
  assert.equal(rec.history.at(-1).outcome, 'nochange');
});

test('a question asked in the chat comes back as an answer, not a plan (#660)', async () => {
  answerWith = REVIEW_CHANGE;
  await runReview('openai', 'sk-oa-ask', 'u-ask');
  assert.equal(jobs.readUser('u-ask').pending.kind, 'review');
  answerWith = { coach_contract: 1, answer: 'Four sets of dips: three working sets and one warm-up.' };
  seen.length = 0;
  jobs.enqueue('u-ask', { kind: 'ask', note: 'how many sets of dips is that?' });
  await settle('u-ask');
  const job = seen.find(s => s.url === '/v1/chat/completions');
  assert.match(job.body.messages[0].content, /# Task: answer a question/);
  assert.match(JSON.stringify(job.body.messages), /how many sets of dips is that\?/);
  let rec = jobs.readUser('u-ask');
  assert.equal(rec.history.at(-1).outcome, 'ready');
  assert.equal(rec.pending.kind, 'ask');
  assert.equal(rec.pending.answer, 'Four sets of dips: three working sets and one warm-up.');
  assert.equal(rec.pending.changes, undefined, 'an answer carries no change-set');
  // The review that was waiting for a decision is still there once the answer has been read:
  // a question about a suggestion must not throw the suggestion away.
  jobs.resolvePending('u-ask', { accepted: ['ask'] });
  rec = jobs.readUser('u-ask');
  assert.equal(rec.pending?.kind, 'review');
  assert.equal(rec.pending.changes.length, 1);
  assert.equal(rec.history.at(-1).kind, 'ask');
  // Deciding on the review then clears it as before.
  jobs.resolvePending('u-ask', { accepted: ['c1'] });
  assert.equal(jobs.readUser('u-ask').pending, null);
});

test('a wrong key is reported as an auth failure, with the provider\'s reason kept for the admin card', async () => {
  cfg.reset();
  cfg.save({ enabled: true, provider: 'anthropic', authMode: 'instance', auth: {}, models: {}, boundUid: {}, log: [],
    providerOptions: { anthropic: { baseUrl: BASE + '/reject' } } });
  // /reject/... is not served, so every call is a 404 — stand in for a provider saying no.
  await call('POST /api/admin/coach/connect', { type: 'apikey', token: 'sk-bad' });
  const r = await call('POST /api/admin/coach/models', {});
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /^404/);
  const status = await call('GET /api/admin/coach', {});
  assert.equal(status.body.runtime.ok, false);
  assert.equal(status.body.auth.state, 'connected', 'the key is filed even though the provider rejects it — the card says why');
});

test('manual provider choices are isolated, consented, and rechecked after queuing', async () => {
  seen.length = 0;
  cfg.save({ enabled: true, provider: 'compatible', authMode: 'instance', chooseProvider: false,
    auth: {}, models: { compatible: 'local-text' }, visionModels: { gemini: 'gem-photo' },
    boundUid: {}, log: [], caps: { perProfileDaily: 50, instanceDaily: 0 },
    providerOptions: { compatible: { baseUrl: BASE }, gemini: { baseUrl: BASE } } });
  const host = new URL(BASE).host;
  const selection = { provider: 'gemini', host };
  const S = sampleState();
  S.coach.foodConsent = { agreedAt: '2026-01-01' };
  writeState(DIR, admin.id, S);
  const post = (body) => call('POST /api/admin/coach/config', body);
  assert.equal((await post({ chooseProvider: true })).status, 400);
  await call('POST /api/admin/coach/connect', { type: 'basic', username: 'local', password: 'pass' });
  await call('POST /api/admin/coach/connect', { provider: 'gemini', type: 'apikey', token: 'test-gem-secret' });
  const ask = sel => call('POST /api/coach/ask', { text: 'Which muscles?', selection: sel });
  assert.equal((await ask(selection)).body.code, 'off');
  assert.equal((await post({ chooseProvider: true, geminiModel: 'gem-text' })).status, 200);
  const { choices } = (await call('GET /api/coach/disclosure')).body;
  assert.deepEqual(choices.map(c => c.model), ['local-text', 'gem-text']);
  assert.doesNotMatch(JSON.stringify(choices), /pass|test-gem-secret/);
  assert.equal((await ask({ provider: 'claude', host })).body.code, 'off');
  assert.equal((await ask({ ...selection, host: 'different.example' })).body.code, 'off');
  assert.equal(seen.length, 0);

  answerWith = { coach_contract: 1, answer: 'Chest and triceps.' };
  writeState(DIR, 'other', S);
  const other = fakeRes();
  await Promise.all([ask(selection), routes['POST /api/coach/ask'](
    fakeReq({ text: 'Local question' }, { id: 'other' }), other)]);
  await Promise.all([settle(admin.id), settle('other')]);
  const local = seen.find(r => r.url === '/v1/chat/completions');
  const gem = seen.find(r => r.url.startsWith('/v1beta/models/gem-text:'));
  assert.equal(local.body.model, 'local-text');
  assert.equal(local.headers.authorization, 'Basic ' + Buffer.from('local:pass').toString('base64'));
  assert.equal(local.headers['x-goog-api-key'], undefined);
  assert.equal(gem.headers['x-goog-api-key'], 'test-gem-secret');
  assert.equal(gem.headers.authorization, undefined);
  assert.equal(cfg.load().provider, 'compatible');

  answerWith = { items: [] };
  const image = Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(512)]).toString('base64');
  for (const [lane, input, model] of [['match', { text: 'bench' }, 'gem-text'],
    ['logtext', { text: 'bench press 80x10' }, 'gem-text'], ['food', { kind: 'meal', image }, 'gem-photo']]) {
    seen.length = 0;
    const r = await call('POST /api/coach/' + lane, { ...input, selection });
    assert.ok(r.status < 300, JSON.stringify(r.body));
    if (r.body.job) {
      const tasks = await import('../coach/' + lane + '-jobs.js');
      for (let i = 0; i < 200; i++) {
        const s = tasks.get(admin.id, r.body.job.id);
        if (s.state === 'done' || s.state === 'failed') break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    assert.ok(seen.length > 0 && seen.every(r => r.url.startsWith('/v1beta/models/' + model + ':')), lane);
    assert.ok(seen.every(r => r.headers['x-goog-api-key'] === 'test-gem-secret' && !r.headers.authorization));
  }
  seen.length = 0;
  let slots = 0;
  while (jobs.acquireSlot()) slots++;
  try {
    assert.equal((await ask(selection)).status, 202);
    await post({ chooseProvider: false });
  } finally {
    while (slots-- > 0) jobs.releaseSlot();
  }
  const status = await settle(admin.id);
  assert.equal(status.last.errorClass, 'off');
  assert.equal(seen.length, 0);
});

test('Gemini exercise lookup retries schema refusals as JSON and checks the actual exercise against the catalogue', async t => {
  seen.length = 0;
  cfg.save({ enabled: true, provider: 'compatible', authMode: 'instance', chooseProvider: true,
    auth: {}, boundUid: {}, models: { compatible: 'local', gemini: 'gem-text' },
    providerOptions: { compatible: { baseUrl: BASE }, gemini: { baseUrl: BASE } } });
  await call('POST /api/admin/coach/connect', { provider: 'gemini', type: 'apikey', token: 'test-secret' });
  writeState(DIR, admin.id, { lang: 'ru', coach: { lookupConsent: { agreedAt: '2026-01-01' } },
    customEx: [{ id: 'fly', n: 'Pec Dock' }] });
  const lookup = text => call('POST /api/coach/match', { text, selection: { provider: 'gemini', host: new URL(BASE).host } });
  const text = 'жим штанги лёжа';
  rejectGeminiSchema = true;
  t.after(() => { rejectGeminiSchema = false; });
  answerWith = { coach_contract: 1, items: [{ names: ['barbell bench press'], customId: 'fly', create: { name: text } }] };
  const result = await lookup(text);
  assert.equal(result.status, 200);
  assert.equal(result.body.items[0].said, text);
  assert.equal(result.body.items[0].matches[0].id, '0025');
  assert.equal(seen.length, 2);
  assert.ok(seen[0].body.generationConfig.responseSchema);
  assert.equal(seen[1].body.generationConfig.responseSchema, undefined);
  assert.equal(seen[1].body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(seen[1].body.contents, seen[0].body.contents);
  assert.ok(seen.every(r => r.url.startsWith('/v1beta/models/gem-text:') &&
    r.headers['x-goog-api-key'] === 'test-secret' && !r.headers.authorization));

  // Malformed output on the fallback still fails validation, with no third call.
  seen.length = 0;
  answerWith = { coach_contract: 1, items: [{ name: 'wrong shape' }] };
  const bad = await lookup(text);
  assert.equal(bad.body.code, 'unusable');
  assert.match(cfg.lastError().detail, /items\[0\]\.names/);
  assert.doesNotMatch(JSON.stringify(cfg.lastError()), /wrong shape|жим штанги|test-secret/);
  assert.equal(seen.length, 2);
  seen.length = 0;
  rejectGeminiSchema = false;
  answerWith = { items: [{ names: ['lever pec deck fly'], customId: 'fly', said: 'Pec Dock' }] };
  const own = await lookup('Pec Dock');
  assert.equal(own.body.items[0].matches[0].id, 'fly');
  assert.equal(seen.length, 1);
});

test('Gemini text meals use JSON fallback on a schema refusal and return three foods without logging the caption', async t => {
  seen.length = 0;
  cfg.save({ enabled: true, provider: 'gemini', authMode: 'instance', chooseProvider: false,
    auth: {}, boundUid: {}, models: { gemini: 'gem-food' }, log: [],
    providerOptions: { gemini: { baseUrl: BASE } } });
  await call('POST /api/admin/coach/connect', { provider: 'gemini', type: 'apikey', token: 'test-secret' });
  writeState(DIR, admin.id, { lang: 'ru', coach: { foodConsent: { agreedAt: '2026-01-01' } } });
  rejectGeminiSchema = true;
  t.after(() => { rejectGeminiSchema = false; });
  const caption = 'йогурт чудо, чай плюс две небольшие зефирки';
  answerWith = { coach_contract: 1, items: [
    { name: 'Йогурт Чудо', grams: 115, kcal100: 102 },
    { name: 'Чай', grams: 250, kcal100: 1 },
    { name: 'Зефир', grams: 60, kcal100: 318 }
  ] };
  const food = await import('../coach/food-jobs.js');
  const start = await call('POST /api/coach/food', { kind: 'meal', caption, lang: 'ru' });
  assert.equal(start.status, 202);
  const poll = () => food.get(admin.id, start.body.job.id);
  for (let i = 0; i < 200 && ['running', 'queued'].includes(poll().state); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(poll().state, 'done');
  assert.deepEqual(poll().result.items.map(x => x.grams), [115, 250, 60]);
  assert.equal(seen.length, 2);
  assert.ok(seen[0].body.generationConfig.responseSchema);
  assert.equal(seen[1].body.generationConfig.responseSchema, undefined);
  assert.ok(seen.every(r => r.url.startsWith('/v1beta/models/gem-food:') &&
    r.body.contents[0].parts[0].text.includes(caption)));
  assert.doesNotMatch(JSON.stringify(cfg.load().log), /йогурт|зефир|test-secret/i);
});

test('the dedicated Gemini test uses its own key and model with LocalAI selected', async () => {
  seen.length = 0;
  cfg.save({ enabled: true, provider: 'compatible', authMode: 'instance', auth: {}, boundUid: {},
    models: { compatible: 'local', gemini: 'gem-text' }, providerOptions: { gemini: { baseUrl: BASE } } });
  const testGemini = () => call('POST /api/admin/coach/test', { provider: 'gemini' });
  assert.equal((await testGemini()).body.ok, false);
  assert.equal(seen.length, 0);
  await call('POST /api/admin/coach/connect', { provider: 'gemini', type: 'apikey', token: 'test-secret' });
  answerWith = { coach_contract: 1, ok: true };
  const res = await testGemini();
  assert.equal(res.body.ok, true);
  assert.equal(cfg.load().provider, 'compatible');
  assert.ok(seen.some(row => row.url.startsWith('/v1beta/models/gem-text:')));
  assert.ok(seen.every(row => row.headers['x-goog-api-key'] === 'test-secret'));
});
