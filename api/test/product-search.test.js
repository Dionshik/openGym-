import test from 'node:test';
import assert from 'node:assert/strict';
import { tempData, writeState } from './helpers.mjs';
import http from 'node:http';
const dir = tempData();
const cfg = await import('../coach/config.js');
const jobs = await import('../coach/food-jobs.js');
const { productCard, runProduct } = await import('../coach/product-search.js');
const facts = { found: true, name: 'Йогурт', brand: 'Тест', k: 92, p: 4, f: 4, c: 10, source: 1 };
const url = 'https://dairy.example.org/label';
const page = { url, text: '100 г, 92 ккал, белки 4, жиры 4, углеводы 10' };

test('only independent source URLs with evidence can label a card as a web result', () => {
  const card = productCard({ ...facts, link: 'https://untrusted.example' }, [page]);
  assert.equal(card.link, url);
  assert.equal(card.src, 'web');
  assert.equal(productCard(facts, [{ url, text: '100 g: 10 g' }]).src, 'estimate');
  assert.equal(productCard(facts, [{ ...page, url: 'javascript:alert(1)' }]).link, undefined);
  assert.equal(productCard({ ...facts, k: 900 }, [page]), undefined);
  assert.equal(productCard({ ...facts, f: -1 }, [page]), undefined);
  assert.equal(productCard({ found: false }, []), null);
});

test('Gemini references require real grounding metadata', async () => {
  const r = await runProduct('reference', { query: 'example' }, {
    adapter: { invoke: async () => ({ code: 0, text: 'https://fake.example' }) },
    signal: new AbortController().signal
  });
  assert.equal(r.code, 'unusable');
});

test('end-to-end through the selected Gemini key with web, consent, quota and isolation checks', async t => {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/search?')) {
      calls.push({ type: 'search', key: req.headers['x-goog-api-key'] });
      return res.end(JSON.stringify({ results: [{ url, title: 'Test', content: page.text }] }));
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const ref = !!body.tools?.[0]?.google_search;
    calls.push({ type: ref ? 'reference' : 'product', key: req.headers['x-goog-api-key'], url: req.url, body });
    res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP',
      content: { parts: [{ text: ref ? 'Temporary reference' : JSON.stringify(facts) }] },
      groundingMetadata: { groundingChunks: [{ web: { uri: url, title: 'Source' } }],
        searchEntryPoint: { renderedContent: '<div>Google</div>' } } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const previous = process.env.FOOD_SEARXNG_URL;
  process.env.FOOD_SEARXNG_URL = baseUrl;
  t.after(() => {
    server.close();
    if (previous == null) delete process.env.FOOD_SEARXNG_URL;
    else process.env.FOOD_SEARXNG_URL = previous;
  });
  const uid = 'product-test';
  const req = { caption: 'Йогурт тестовый', kind: 'product', lang: 'ru' };
  cfg.save({ enabled: true, provider: 'compatible', chooseProvider: true, authMode: 'instance',
    models: { compatible: 'local', gemini: 'gem-test' }, providerOptions: { compatible: { baseUrl }, gemini: { baseUrl } },
    caps: { foodPerProfileDaily: 2 }, web: false });
  cfg.saveAuth('gemini', { type: 'apikey', data: cfg.encrypt({ token: 'test-secret' }) });
  assert.throws(() => jobs.start(uid, req), e => e.code === 'off');
  cfg.save({ web: true });
  assert.equal(cfg.publicConfig().foodGemini, true);
  assert.throws(() => jobs.start(uid, req), e => e.code === 'consent');
  writeState(dir, uid, { coach: { foodConsent: { agreedAt: '2026-01-01' } }, workouts: [{ name: 'private' }] });
  async function submit(kind) {
    const { id } = jobs.start(uid, { ...req, kind });
    assert.equal(jobs.get('other', id).code, 'restart');
    for (let i = 0; i < 250; i++) {
      const row = jobs.get(uid, id);
      if (row.state === 'failed') assert.fail(row.code);
      if (row.state === 'done') {
        if (kind === 'reference') assert.equal(jobs.get(uid, id).code, 'restart');
        return row.result;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('timeout');
  }
  const card = await submit('product');
  assert.equal(card.food.link, url);
  assert.equal(card.food.src, 'web');
  assert.equal(card.suggestions, undefined);
  const reference = await submit('reference');
  assert.equal(reference.text, 'Temporary reference');
  assert.equal(reference.sources[0].url, url);
  assert.equal(reference.suggestions, '<div>Google</div>');
  assert.equal(reference.food, undefined);
  assert.deepEqual(calls.map(c => c.type), ['search', 'product', 'reference']);
  assert.equal(calls[0].key, undefined);
  assert.ok(calls.slice(1).every(c => c.key === 'test-secret' && c.url.includes('gem-test:generateContent')));
  assert.doesNotMatch(JSON.stringify(calls), /private/);
  assert.doesNotMatch(JSON.stringify(cfg.load().log), /Йогурт|Temporary reference|test-secret/);
  assert.throws(() => jobs.start(uid, req), e => e.code === 'cap');
});
