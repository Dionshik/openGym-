import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { tempData } from './helpers.mjs';

const dir = tempData();
const cfg = await import('../coach/config.js');
const { parseVless, relayConfig, routePatch, importRoute } = await import('../coach/gemini-route.js');
const { fetchFor } = await import('../coach/node-fetch.js');
const { coachRoutes } = await import('../coach/routes.js');
const uuid = randomUUID();
const link = 'vless://' + uuid + '@edge.example:443?security=tls&flow=xtls-rprx-vision&encryption=none&fp=chrome&sni=edge.example&alpn=h2&type=tcp&headerType=none#personal';
const provider = 'gemini';

test('VLESS TCP input maps to a socket serving only Google, discarding the personal label', () => {
  const params = parseVless(link.replace('vless:', 'vless\\:'));
  const spec = relayConfig(params, '1.1.1.1', '/tmp/relay.sock');
  assert.equal(spec.inbounds.length, 1);
  assert.equal(spec.inbounds[0].listen, '/tmp/relay.sock');
  assert.deepEqual(spec.inbounds[0].settings, { address: 'generativelanguage.googleapis.com', port: 443, network: 'tcp' });
  assert.equal(spec.outbounds[0].settings.vnext[0].users[0].id, uuid);
  assert.equal(spec.outbounds[0].settings.vnext[0].users[0].flow, 'xtls-rprx-vision');
  assert.deepEqual(spec.outbounds[0].streamSettings.tlsSettings, { serverName: 'edge.example', fingerprint: 'chrome', alpn: ['h2'] });
  assert.ok(!JSON.stringify(spec).includes('personal'));
  assert.throws(() => relayConfig(params, '127.0.0.1', '/tmp/x'));
  for (const bad of [link.replace('=tcp', '=ws'), link.replace('=tls', '=none'), link.replace(uuid, 'invalid'), 'https://google.com', null]) {
    assert.throws(() => parseVless(bad), /Expected a VLESS/);
  }
  assert.throws(() => routePatch(null, { enabled: true }));
});

test('one-time import encrypts and enables the link while preserving other Coach settings', () => {
  cfg.save({ provider: 'compatible', geminiRoute: null, models: { compatible: 'local' } });
  const seed = path.join(dir, 'gemini.vless');
  fs.writeFileSync(seed, link);
  importRoute(dir);
  cfg.reset();
  assert.equal(fs.existsSync(seed), false);
  assert.equal(cfg.load().geminiRoute.enabled, true);
  assert.equal(cfg.decrypt(cfg.load().geminiRoute.data).id, uuid);
  assert.equal(cfg.modelFor(), 'local');
  assert.ok(!fs.readFileSync(path.join(dir, 'coach.json'), 'utf8').includes(uuid));
});

test('admin can replace or disable the encrypted route without exposing it', async () => {
  cfg.save({ enabled: true, provider: 'fixture', geminiRoute: null });
  const routes = coachRoutes({
    readBody: async req => req.body, requireAdmin: req => req.admin,
    json: (res, status, body) => Object.assign(res, { status, body })
  });
  const patch = async (geminiRoute, admin = true) => {
    const res = {};
    await routes['POST /api/admin/coach/config']({ admin, body: { geminiRoute } }, res);
    return res;
  };
  assert.deepEqual(await patch({ enabled: true, link }, false), {});
  assert.equal(cfg.load().geminiRoute, null);
  assert.equal((await patch({ enabled: true, link })).status, 200);
  const saved = cfg.load().geminiRoute.data;
  assert.equal((await patch({ enabled: true, link: 'bad' })).status, 400);
  assert.equal((await patch({ enabled: false })).status, 200);
  assert.deepEqual(cfg.load().geminiRoute, { enabled: false, data: saved });
  const replacement = randomUUID();
  await patch({ enabled: true, link: link.replace(uuid, replacement) });
  assert.equal(cfg.decrypt(cfg.load().geminiRoute.data).id, replacement);
  let response;
  await coachRoutes({ requireAdmin: () => true, json: (_, status, body) => { response = body; } })['GET /api/admin/coach']({}, {});
  assert.deepEqual(response.geminiRoute, { enabled: true, saved: true });
  assert.ok(!JSON.stringify(response).includes(replacement));
  assert.ok(!JSON.stringify(response).includes(cfg.load().geminiRoute.data));
});

test('a broken route fails closed for Gemini and leaves LocalAI direct', async () => {
  const server = http.createServer((req, res) => res.end('local'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port;
    const geminiRoute = { enabled: true, data: 'unreadable' };
    const routed = fetchFor(1000, { provider, geminiRoute });
    await assert.rejects(routed(url), /Unexpected Gemini host/);
    await assert.rejects(routed('https://generativelanguage.googleapis.com/'), /route unavailable/);
    const response = await fetchFor(1000, { provider: 'compatible', geminiRoute })(url);
    assert.equal(await response.text(), 'local');
  } finally { server.close(); }
});
