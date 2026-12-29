import test from 'node:test';
import assert from 'node:assert/strict';
import gemini, { geminiSchema } from '../coach/core/adapters/gemini.js';
import { SCHEMAS } from '../coach/core/schemas.js';
import { runPipeline } from '../coach/core/pipeline.js';

const failure = (status, message) => Response.json({ error: { message } }, { status });
const reply = data => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] }, finishReason: 'STOP' }] });
const schemaError = () => failure(400, 'Invalid generation_config.response_schema');
async function exercise(kind, respond, { web, images, signal } = {}) {
  const calls = [];
  const result = await runPipeline({
    adapter: gemini, cfg: {}, kind: kind === 'refine' ? 'create' : kind,
    payload: { ...(kind === 'refine' ? { refine: { previous: {} } } : {}), meta: { lang: 'ru' } },
    model: 'test-gemini', images,
    invokeOpts: { env: { GEMINI_API_KEY: 'test-key' }, retryDelayMs: 0, web, signal,
      fetch: async (url, opts) => {
        assert.match(url, /generativelanguage\.googleapis\.com/);
        calls.push(JSON.parse(opts.body));
        return respond(calls.length);
      } }
  });
  return { calls, result };
}

test('type is a legal field name in chat actions and workout adaptations', () => {
  const chat = geminiSchema(SCHEMAS.ask);
  assert.ok(chat.properties.actions.items.properties.type.enum.includes('swap'));
  assert.equal(geminiSchema(SCHEMAS.adapt).properties.changes.items.properties.type.type, 'string');
  assert.equal(geminiSchema(SCHEMAS.review), null);
});

const plan = { routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0001', sets: 3, reps: 10 }] }], week: { 1: 'r1' } };
const fixtures = {
  create: plan, refine: plan, debrief: { summary: 'Session', score: 7, highlights: ['Bench'] },
  ask: { answer: 'Hello' }, adapt: { nochange: true, reading: 'Done' },
  logtext: { items: [{ names: ['barbell bench press'], said: 'жим', sets: [{ reps: 8, weight: 80 }] }] },
  match: { items: [{ names: ['pull-up'] }] }, meal: { items: [{ name: 'Tea', grams: 250, kcal100: 1 }] },
  label: { found: false }, suggest: { ideas: [] }
};
for (const [kind, answer] of Object.entries(fixtures)) {
  test('Gemini ' + kind + ': schema refusal switches to JSON once and validates the reply', async () => {
    const images = kind === 'label' || kind === 'meal' ? [{ mime: 'image/jpeg', data: 'test-photo' }] : null;
    const { calls, result } = await exercise(kind, i => i === 1 ? schemaError() : reply({ coach_contract: 1, ...answer }), { images });
    assert.equal(calls.length, 2);
    assert.ok(calls[0].generationConfig.responseSchema);
    assert.equal(calls[1].generationConfig.responseSchema, undefined);
    assert.equal(calls[1].generationConfig.responseMimeType, 'application/json');
    assert.deepEqual(calls[0].contents, calls[1].contents);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
  });
}

test('no unchanged schema retries for reviews, web searches, invalid credentials or hard limits', async () => {
  for (const [kind, respond, web, code] of [
    ['review', schemaError, false, 'schema'], ['ask', schemaError, true, 'schema'],
    ['create', () => failure(403, 'Invalid API key'), false, 'auth'],
    ['logtext', () => failure(429, 'Quota exceeded: GenerateRequestsPerDayPerProjectPerModel'), false, 'quota']
  ]) {
    const { calls, result } = await exercise(kind, respond, { web });
    assert.equal(calls.length, 1);
    assert.equal(result.errorClass, code);
  }
});

test('Gemini still retries short rate limits, rejects an unusable second reply, and respects cancellation', async () => {
  const temporary = await exercise('ask', i => i === 1 ? failure(429, 'slow down') : reply({ answer: 'OK' }));
  assert.equal(temporary.calls.length, 2);
  assert.equal(temporary.result.ok, true);
  const bad = await exercise('logtext', i => i === 1 ? schemaError() : reply({ items: 'wrong' }));
  assert.equal(bad.calls.length, 2);
  assert.equal(bad.result.errorClass, 'unusable');
  const ctl = new AbortController();
  const aborted = await exercise('meal', () => { ctl.abort(); return schemaError(); }, { signal: ctl.signal });
  assert.equal(aborted.calls.length, 1);
  assert.equal(aborted.result.ok, false);
});
