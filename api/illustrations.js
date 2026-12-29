import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sniffMedia, HASH_RE } from './media.js';
import { libraryHas } from './coach/core/library.js';
import { fetchFor } from './coach/node-fetch.js';
import { baseUrlFor, basicHeader } from './coach/core/providers.js';

const MAX = 4 * 1024 * 1024;
const LIMIT = 12;
const plain = (value, n = 200) => String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const origin = 'https://commons.wikimedia.org';
const upload = url => /^https:\/\/(?:upload|thumb)\.wikimedia\.org\/wikipedia\/commons\//.test(url);
const headers = { 'user-agent': 'openGym/1.4.7 (https://github.com/Dionshik/openGym-)' };
const fail = (status, error) => { throw Object.assign(new Error(error), { status }); };

async function bytes(fetcher, url, init, limit) {
  const res = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(120000) });
  if (!res.ok) {
    // Surface the class, never the provider body, which can include a prompt or credential.
    const code = [401, 403].includes(res.status) ? 'auth' : [402, 429].includes(res.status) ? 'quota'
      : res.status === 408 || res.status === 504 ? 'timeout' : res.status >= 500 ? 'outage' : 'provider';
    throw Object.assign(new Error('Image service returned HTTP ' + res.status), { status: 502, artCode: code });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) fail(413, 'Image too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function searchCommons(query, fetcher = fetch) {
  const url = new URL('/w/api.php', origin);
  url.search = new URLSearchParams({
    action: 'query', generator: 'search', gsrnamespace: '6', gsrsearch: query, gsrlimit: '12',
    prop: 'imageinfo', iiprop: 'url|mime|extmetadata|size', iiurlwidth: '1024', iiurlheight: '1024',
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|Credit|Restrictions', format: 'json', formatversion: '2'
  });
  const result = JSON.parse((await bytes(fetcher, url, { headers }, 1500000)).toString());
  return (result.query?.pages || []).flatMap(page => {
    const info = page.imageinfo?.[0], meta = info?.extmetadata;
    const license = plain(meta?.LicenseShortName?.value);
    const author = plain(meta?.Artist?.value);
    const image = info?.thumburl || info?.url;
    if (!upload(image) || !['image/jpeg', 'image/png', 'image/webp'].includes(info?.mime) || meta?.Restrictions?.value) return [];
    if (!/^(CC0(?: 1\.0)?|Public domain|CC BY(?:-SA)? (?:2\.0|2\.5|3\.0|4\.0))$/i.test(license)) return [];
    if (/^CC BY/i.test(license) && !author) return [];
    const licenceUrl = String(meta?.LicenseUrl?.value || '').replace(/^http:/, 'https:');
    if (/^CC BY/i.test(license) && !licenceUrl.startsWith('https://creativecommons.org/licenses/')) return [];
    return [{ image, source: { kind: 'commons', title: plain(page.title), author, license,
      credit: plain(meta?.Credit?.value), url: origin + '/?curid=' + Number(page.pageid),
      licenseUrl: licenceUrl.startsWith('https://creativecommons.org/') ? licenceUrl : '' } }];
  }).slice(0, LIMIT);
}

export async function generateArt(settings, prompt, coach, fetcher = fetch) {
  const cfg = coach.load();
  const provider = settings.provider;
  const rec = coach.authFor(cfg, provider);
  const token = rec?.data && coach.decrypt(rec.data)?.token;
  if (coach.COACH_DISABLED || !settings.model || cfg.authMode === 'profile' ||
      (rec && (!token || !['basic', 'apikey'].includes(rec.type)))) fail(409, 'Configure instance credentials first');
  const model = settings.model;
  const google = provider === 'gemini';
  const base = google ? 'https://generativelanguage.googleapis.com' : baseUrlFor('compatible', cfg);
  if (!base || (google && (!token || rec.type !== 'apikey'))) fail(409, 'Configure the image provider first');
  const url = google ? base + '/v1beta/interactions' : base.replace(/\/v1$/, '') + '/v1/images/generations';
  const auth = google ? { 'x-goog-api-key': token, 'Api-Revision': '2026-05-20' }
    : token ? { authorization: rec.type === 'basic' ? basicHeader(token) : 'Bearer ' + token } : {};
  const request = google ? { model, input: [{ type: 'text', text: prompt }], store: false }
    : { model, prompt, n: 1, response_format: 'b64_json', size: '1024x1024' };
  const transport = google && cfg.geminiRoute?.enabled ? fetchFor(120000, { ...cfg, provider }) : fetcher;
  const raw = await bytes(transport, url, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify(request) }, MAX * 2);
  const result = JSON.parse(raw.toString());
  if (google) {
    const output = result.output_image || result.outputs?.find(x => x.type === 'image') ||
      result.steps?.flatMap(s => s.content || []).find(x => x.type === 'image');
    if (!output?.data) fail(502, 'The model returned no image');
    return Buffer.from(output.data, 'base64');
  }
  const item = result.data?.[0];
  if (item?.b64_json) return Buffer.from(item.b64_json, 'base64');
  const file = new URL(item?.url || '/', base);
  if (file.origin !== new URL(base).origin || !/^\/generated-images\/[\w.-]+$/.test(file.pathname)) fail(502, 'The model returned no image');
  return bytes(fetcher, file, { headers: auth }, MAX);
}

export function createIllustrations({ dataDir, atomicWrite, secret, media, coach, pool, fetcher = fetch }) {
  const root = path.join(dataDir, 'illustrations');
  const index = path.join(root, 'index.json');
  const defaults = { enabled: false, provider: 'compatible', model: '', daily: 5 };
  let state = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')) : { config: defaults, uses: {}, items: [], rev: 0 };
  const commit = patch => {
    const next = { ...state, ...patch };
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    atomicWrite(index, JSON.stringify(next), 0o600);
    state = next;
  };
  const jobs = new Map(), searches = new Map();
  function limitSearch(uid) {
    const now = Date.now();
    const recent = (searches.get(uid) || []).filter(t => now - t < 60000);
    if (recent.length >= 15) fail(429, 'Try again in a minute');
    searches.set(uid, [...recent, now]);
  }
  const signature = (uid, data) => crypto.createHmac('sha256', secret).update(JSON.stringify(['illustration', uid, data])).digest('hex');
  const signed = (uid, data) => ({ ...data, signature: signature(uid, data) });
  function verify(uid, payload) {
    const { signature: sig, ...data } = payload || {};
    if (!sig || signature(uid, data) !== sig) fail(400, 'Invalid image source');
    return data;
  }
  function preview(uid, buf, source) {
    const mime = sniffMedia(buf)?.mime;
    if (buf.length > MAX || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) fail(422, 'Invalid image');
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    return { data: buf.toString('base64'), mime, mediaSource: signed(uid, { ...source, hash }) };
  }
  const shared = () => Object.fromEntries(state.items.filter(x => x.approved).map(({ exercise, id, source }) => [exercise, { id, source }]));
  const remove = rows => {
    for (const item of rows) {
      try { fs.unlinkSync(path.join(root, item.id)); } catch { /* already removed */ }
    }
  };
  return {
    revision: () => state.rev,
    shared,
    dropUser(uid) {
      jobs.delete(uid);
      searches.delete(uid);
      const pending = state.items.filter(x => x.uid === uid);
      const uses = { ...state.uses };
      delete uses[uid];
      if (pending.length || state.uses[uid]) commit({ uses, items: state.items.filter(x => x.uid !== uid) });
      remove(pending);
    },
    routes({ json, send, readBody, readSession, requireAdmin, requireMod }) {
      const handle = (action, guard = readSession) => async (req, res) => {
        const user = guard(req, res);
        if (!user) return res.headersSent ? undefined : json(res, 401, { error: 'Sign in first' });
        try {
          const body = req.method === 'POST' ? await readBody(req) : {};
          if (readSession(req) !== user || (guard !== readSession && guard(req, res) !== user)) {
            if (!res.headersSent) json(res, 403, { error: 'Session changed' });
            return;
          }
          const result = await action(user.id, body, req, res);
          if (!res.headersSent) json(res, 200, result);
        } catch (e) {
          json(res, e.status || 502, { error: e.status ? e.message : 'Image service unavailable' });
        }
      };
      return {
        'GET /api/admin/illustrations': handle(() => state.config, requireAdmin),
        'POST /api/admin/illustrations': handle((uid, body) => {
          const model = plain(body.model, 128);
          if (!['compatible', 'gemini'].includes(body.provider) || !Number.isInteger(body.daily) || body.daily < 1 || body.daily > 100 ||
              (body.enabled && !model)) fail(400, 'Check provider, model and daily limit');
          commit({ config: { provider: body.provider, enabled: body.enabled === true, model, daily: body.daily } });
          return state.config;
        }, requireAdmin),
        'GET /api/illustrations': handle(() => ({ enabled: state.config.enabled && !coach.COACH_DISABLED, provider: state.config.provider })),
        'POST /api/illustrations/search': handle(async (uid, body) => {
          const q = plain(body.q, 120);
          if (!q) fail(400, 'Enter a search term');
          limitSearch(uid);
          const items = await searchCommons(q, fetcher);
          return { items: items.map(x => signed(uid, x)) };
        }),
        'POST /api/illustrations/import': handle(async (uid, body) => {
          limitSearch(uid);
          const { image, source } = verify(uid, body.item);
          if (!upload(image)) fail(400, 'Invalid image address');
          return preview(uid, await bytes(fetcher, image, { headers }, MAX), source);
        }),
        'POST /api/illustrations/generate': handle((uid, body) => {
          const cfg = state.config;
          if (!cfg.enabled || coach.COACH_DISABLED) fail(403, 'Image generation is disabled');
          const prompt = String(body.prompt || '').trim();
          if (!prompt || prompt.length > 3000) fail(400, 'Check the prompt');
          for (const [k, job] of jobs) if (job.expires < Date.now()) jobs.delete(k);
          if (jobs.get(uid)?.running || [...jobs.values()].filter(j => j.running).length >= 2) fail(429, 'Generation in progress');
          const day = new Date().toISOString().slice(0, 10);
          const count = state.uses[uid]?.day === day ? state.uses[uid].count : 0;
          if (count >= cfg.daily) fail(429, 'Daily image limit reached');
          commit({ uses: { ...state.uses, [uid]: { day, count: count + 1 } } });
          const job = { id: crypto.randomUUID(), running: true, expires: Date.now() + 600000 };
          jobs.set(uid, job);
          generateArt(cfg, prompt, coach, fetcher)
            .then(buf => { job.result = preview(uid, buf, { kind: 'ai', provider: cfg.provider, model: cfg.model }); })
            .catch(e => {
              job.error = e.status ? e.message : 'Image generation failed';
              if (e.artCode) job.code = e.artCode;
              else if (e.name === 'TimeoutError' || e.name === 'AbortError') job.code = 'timeout';
              else if (e instanceof SyntaxError || e.message === 'The model returned no image') job.code = 'unusable';
              else if (!e.status) job.code = 'unreachable';
            })
            .finally(() => { job.running = false; });
          setTimeout(() => { if (jobs.get(uid) === job) jobs.delete(uid); }, 600000).unref();
          return { id: job.id };
        }),
        'GET /api/illustrations/job': handle((uid, body, req) => {
          const job = jobs.get(uid);
          if (!job || new URL(req.url, 'http://localhost').searchParams.get('id') !== job.id) fail(404, 'Image request expired');
          return job;
        }),
        'POST /api/illustrations/submit': handle((uid, body) => {
          const exercise = body.exercise;
          if (!libraryHas(exercise) && !pool.lookup(exercise)) fail(400, 'Share the original exercise first.');
          const source = verify(uid, body.mediaSource);
          if (!HASH_RE.test(source.hash) || !['commons', 'ai'].includes(source.kind)) fail(400, 'Invalid image source');
          const file = media.file(uid, source.hash);
          if (!file || file.size > MAX) fail(409, 'Wait for image sync');
          const pending = state.items.filter(x => x.uid === uid);
          if (pending.length >= 10 || pending.some(x => x.exercise === exercise)) fail(409, 'Already pending or queue full');
          const id = crypto.randomUUID();
          fs.mkdirSync(root, { recursive: true, mode: 0o700 });
          fs.copyFileSync(file.path, path.join(root, id));
          try { commit({ items: [...state.items, { id, uid, source, exercise, mime: file.mime }] }); }
          catch (e) { remove([{ id }]); throw e; }
          return { ok: true };
        }),
        'GET /api/mod/illustrations': handle(() => ({ items: state.items.filter(x => !x.approved).map(({ uid, ...item }) => item), current: shared() }), requireMod),
        'POST /api/mod/illustrations/review': handle((uid, body) => {
          const row = state.items.find(x => x.id === body.id && !x.approved);
          if (!row || !['approve', 'reject'].includes(body.action)) fail(409, 'Request already reviewed');
          const approve = body.action === 'approve';
          const removed = state.items.filter(x => approve ? x.approved && x.exercise === row.exercise : x === row);
          const items = state.items.filter(x => !removed.includes(x)).map(x => x === row ? { ...row, uid: null, approved: true } : x);
          commit({ items, rev: state.rev + (approve ? 1 : 0) });
          remove(removed);
          return { ok: true };
        }, requireMod),
        'GET /api/illustrations/file': handle((uid, body, req, res) => {
          const id = new URL(req.url, 'http://localhost').searchParams.get('id');
          const row = state.items.find(x => x.id === id);
          if (!row) fail(404, 'Image not found');
          if (!row.approved && !requireMod(req, res)) {
            if (!res.headersSent) fail(403, 'Moderator access required');
            return;
          }
          send(res, 200, fs.readFileSync(path.join(root, row.id)), { 'Content-Type': row.mime, 'Cache-Control': 'private, no-store' });
        })
      };
    }
  };
}
