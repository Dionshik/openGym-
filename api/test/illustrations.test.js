import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIllustrations, generateArt, searchCommons } from '../illustrations.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const coach = {
  load: () => ({ providerOptions: { compatible: { baseUrl: 'https://local.test/v1' } } }),
  authFor: (_, id) => ({ type: id === 'compatible' ? 'basic' : 'apikey', data: id }),
  decrypt: id => ({ token: id === 'compatible' ? 'example:pw' : 'example-key' })
};
const cfg = { enabled: true, model: 'image-model', provider: 'compatible', daily: 1 };

test('only signed Commons candidates with an allowed host and reusable licence go to the preview', async () => {
  const page = (thumburl, licence) => ({
    pageid: 5, title: 'Pull-up', imageinfo: [{ thumburl, mime: 'image/png', extmetadata: {
      Artist: { value: '<a href="#">Example</a>' }, LicenseShortName: { value: licence },
      LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0/' }
    } }]
  });
  const image = 'https://upload.wikimedia.org/wikipedia/commons/a/a0/pull.png';
  const results = await searchCommons('подтягивания', async url => {
    assert.equal(url.searchParams.get('gsrsearch'), 'подтягивания');
    return Response.json({ query: { pages: [page(image, 'CC BY 4.0'), page(image, 'unknown'), page('https://elsewhere.test/p', 'CC0')] } });
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].source.author, 'Example');
});

test('LocalAI and Gemini use distinct image adapters with text only and reject off-site results', async () => {
  const prompt = 'Show a squat';
  for (const provider of ['compatible', 'gemini']) {
    const data = await generateArt({ ...cfg, provider }, prompt, coach, async (url, opts) => {
      const body = JSON.parse(opts.body);
      assert.equal(opts.redirect, 'error');
      assert.equal(body.model, cfg.model);
      if (provider === 'gemini') {
        assert.equal(opts.headers['x-goog-api-key'], 'example-key');
        assert.deepEqual(body.input, [{ type: 'text', text: prompt }]);
        return Response.json({ steps: [{ type: 'model_output', content: [{ type: 'image', data: png.toString('base64') }] }] });
      }
      assert.equal(url, 'https://local.test/v1/images/generations');
      assert.equal(body.prompt, prompt);
      assert.match(opts.headers.authorization, /^Basic /);
      return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    });
    assert.deepEqual(png, data);
  }
  await assert.rejects(generateArt(cfg, prompt, coach, async () => Response.json({ data: [{ url: 'https://other.test/generated-images/x.png' }] })), /no image/);
});

test('image provider failures carry a safe class without returning provider text or retrying generation', async () => {
  for (const [status, code] of [[401, 'auth'], [429, 'quota'], [503, 'outage'], [504, 'timeout']]) {
    let calls = 0;
    await assert.rejects(generateArt({ ...cfg, provider: 'gemini' }, 'test', coach, async () => {
      calls++;
      return Response.json({ error: 'private-provider-text' }, { status });
    }), e => e.artCode === code && !e.message.includes('private-provider-text'));
    assert.equal(calls, 1);
  }
});

test('private preview, daily limit, ownership, approval and durable replacement', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-art-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const file = path.join(dir, 'test.png');
  fs.writeFileSync(file, png);
  const helpers = {
    readSession: req => req.user, readBody: async req => req.body,
    json: (res, status, data) => Object.assign(res, { status, data, headersSent: true }),
    send: (res, status, data) => Object.assign(res, { status, data, headersSent: true }),
    requireAdmin: req => req.user.admin ? req.user : null,
    requireMod: req => req.user.mod ? req.user : null
  };
  const make = () => createIllustrations({ dataDir: dir, secret: 'local', coach, atomicWrite: (file, data) => fs.writeFileSync(file, data),
    media: { file: () => ({ path: file, size: png.length, mime: 'image/png' }) }, pool: { lookup: () => null },
    fetcher: async () => Response.json({ data: [{ b64_json: png.toString('base64') }] }) });
  let store = make();
  const call = async (id, key, body = {}, query = '') => {
    const res = {};
    const req = { method: key.split(' ')[0], url: key.split(' ')[1] + query, body, user: { id, admin: id === 'admin', mod: id === 'mod' } };
    await store.routes(helpers)[key](req, res);
    return res;
  };
  const generate = 'POST /api/illustrations/generate';
  assert.equal((await call('member', generate, { prompt: 'example' })).status, 403);
  await call('admin', 'POST /api/admin/illustrations', cfg);
  const job = await call('member', generate, { prompt: 'example' });
  assert.equal((await call('member', generate, { prompt: 'example' })).status, 429);
  await new Promise(resolve => setImmediate(resolve));
  const query = '?id=' + job.data.id;
  assert.equal((await call('stranger', 'GET /api/illustrations/job', {}, query)).status, 404);
  const { mediaSource } = (await call('member', 'GET /api/illustrations/job', {}, query)).data.result;
  const body = { exercise: '0025', mediaSource };
  assert.equal((await call('stranger', 'POST /api/illustrations/submit', body)).status, 400);
  assert.equal((await call('member', 'POST /api/illustrations/submit', body)).status, 200);
  assert.deepEqual(store.shared(), {});
  const [{ id }] = (await call('mod', 'GET /api/mod/illustrations')).data.items;
  assert.equal((await call('stranger', 'GET /api/illustrations/file', {}, '?id=' + id)).status, 403);
  assert.equal((await call('member', 'POST /api/mod/illustrations/review', { id, action: 'approve' })).status, 401);
  await call('mod', 'POST /api/mod/illustrations/review', { id, action: 'approve' });
  store = make();
  assert.equal(store.shared()['0025'].id, id);
  assert.equal((await call('member', generate, { prompt: 'example' })).status, 429);
  assert.equal((await call('mod', 'POST /api/mod/illustrations/review', { id, action: 'reject' })).status, 409);
  assert.deepEqual((await call('stranger', 'GET /api/illustrations/file', {}, '?id=' + id)).data, png);
});
