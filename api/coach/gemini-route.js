// The relay has one destination. Node still negotiates HTTPS and verifies Google's
// certificate through the socket. Xray only carries the encrypted byte stream.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Agent } from 'undici';
import { isPrivateAddr } from '../net-guard.js';
import { unprivilegedIds } from './adapters/spawn.js';
import * as config from './config.js';

const destination = 'generativelanguage.googleapis.com';
const badLink = () => new Error('Expected a VLESS TCP link with TLS and a UUID');
const dnsName = s => /^[a-z0-9.-]{1,253}$/i.test(s) && !s.includes('..');

export function parseVless(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) throw badLink();
  let url;
  try { url = new URL(raw.trim().replace(/^vless\\:/i, 'vless:')); } catch { throw badLink(); }
  const q = url.searchParams;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const serverName = q.get('sni') || host;
  const flow = q.get('flow') || '';
  const fingerprint = q.get('fp') || 'chrome';
  const alpn = (q.get('alpn') || 'h2,http/1.1').split(',');
  if (url.protocol !== 'vless:' || url.password || (url.pathname && url.pathname !== '/') ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(url.username) ||
      (!dnsName(host) && !isIP(host)) || !dnsName(serverName) || !(Number(url.port) > 0) ||
      q.get('security') !== 'tls' || !['tcp', 'raw'].includes(q.get('type') || 'tcp') ||
      (q.get('encryption') || 'none') !== 'none' || (q.get('headerType') || 'none') !== 'none' ||
      !['', 'xtls-rprx-vision'].includes(flow) || !['chrome', 'firefox', 'safari', 'edge', 'ios', 'android'].includes(fingerprint) ||
      alpn.some(a => !['h2', 'http/1.1'].includes(a))) throw badLink();
  return { host, port: Number(url.port), id: url.username, flow, serverName, fingerprint, alpn };
}

export function relayConfig(link, address, socket) {
  if (!isIP(address) || isPrivateAddr(address)) throw new Error('VLESS requires a public address');
  const { port, id, flow, serverName, fingerprint, alpn } = link;
  return {
    log: { loglevel: 'none' },
    inbounds: [{ listen: socket, protocol: 'dokodemo-door',
      settings: { address: destination, port: 443, network: 'tcp' } }],
    outbounds: [{ protocol: 'vless',
      settings: { vnext: [{ address, port, users: [{ id, encryption: 'none', flow }] }] },
      streamSettings: { network: 'tcp', security: 'tls', tlsSettings: { serverName, fingerprint, alpn } }
    }]
  };
}

export function routePatch(previous, input) {
  if (typeof input?.enabled !== 'boolean' || (input.link !== undefined && typeof input.link !== 'string')) throw badLink();
  const data = input.link ? config.encrypt(parseVless(input.link)) : previous?.data;
  if (input.enabled && !data) throw badLink();
  return { enabled: input.enabled, data: data || null };
}

// An optional one-time seed in the API data volume, outside both build contexts.
// A completed import never overwrites later edits from the admin card.
export function importRoute(dir) {
  const file = path.join(dir, 'gemini.vless');
  if (!fs.existsSync(file) || config.load().geminiRoute) return;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 4096) throw badLink();
    fs.chmodSync(file, 0o600);
    const geminiRoute = routePatch(null, { enabled: true, link: fs.readFileSync(file, 'utf8') });
    config.save({ geminiRoute });
    fs.unlinkSync(file);
  } catch {
    console.error('Gemini route import failed. Check data/gemini.vless and its permissions.');
  }
}

let active = null;
function dispose(relay) {
  if (active === relay) active = null;
  if (!relay.closed) {
    relay.closed = true;
    relay.agent?.destroy().catch(() => {});
    relay.child?.kill();
  }
  if (relay.dir) {
    try { fs.unlinkSync(path.join(relay.dir, 'google.sock')); } catch {}
    try { fs.rmdirSync(relay.dir); } catch {}
  }
}

export function stopRelay() {
  if (active) dispose(active);
}

async function start(relay) {
  const link = config.decrypt(relay.data);
  if (!link) throw new Error('Re-enter the Gemini VLESS link');
  const ids = unprivilegedIds();
  if (process.platform !== 'linux' || (process.getuid() === 0 && !ids)) throw new Error('Gemini relay requires the Linux API image');
  const { address } = await lookup(link.host, { order: 'ipv4first' });
  if (relay.closed) throw new Error('Gemini route changed');
  const dir = relay.dir = fs.mkdtempSync('/tmp/og-gemini-');
  if (ids) fs.chownSync(dir, ids.uid, ids.gid);
  const socket = path.join(dir, 'google.sock');
  const spec = relayConfig(link, address, socket);
  const child = relay.child = spawn('/usr/local/bin/xray', ['run', '-config', 'stdin:'], {
    ...ids, cwd: dir, env: {}, stdio: ['pipe', 'ignore', 'ignore']
  });
  child.once('error', () => dispose(relay));
  child.once('exit', () => dispose(relay));
  child.stdin.on('error', () => dispose(relay));
  child.stdin.end(JSON.stringify(spec));
  for (let i = 0; i < 100 && !relay.closed; i++) {
    await pause(40);
    if (!relay.closed && fs.existsSync(socket)) {
      relay.agent = new Agent({ connect: { socketPath: socket, servername: destination, timeout: 30000 },
        headersTimeout: 0, bodyTimeout: 0 });
      return relay.agent;
    }
  }
  throw new Error('Xray failed to start');
}

export async function geminiDispatcher(data, url) {
  if (new URL(url).origin !== 'https://' + destination) throw new Error('Unexpected Gemini host');
  const current = config.load().geminiRoute;
  if (!data || !current?.enabled || current.data !== data) throw new Error('Gemini VLESS route unavailable. Check Xray settings.');
  if (active?.data !== data) stopRelay();
  if (!active) {
    const relay = active = { data };
    relay.ready = start(relay).catch(() => {
      dispose(relay);
      throw new Error('Gemini VLESS route unavailable. Check Xray settings.');
    });
  }
  return active.ready;
}
