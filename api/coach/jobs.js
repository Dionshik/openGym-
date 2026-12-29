/* Running Coach jobs, and owning their results.
 *
 * Why the server owns proposals instead of the synced state blob: a client PUTs its whole
 * state and the newest `_ts` wins. A scheduled review that wrote its proposal in there would
 * be erased without trace by the next device to sync an older copy. So the proposal lives
 * here, in a file this server alone writes, until the user decides what to do with it — at
 * which point the *client* applies it to the plan and the outcome joins the synced log, which
 * is exactly where an audit trail belongs.
 *
 * Everything here is deliberately in-process and file-backed. A single-core box running one
 * household's gym app does not need a job queue with a broker; it needs jobs that cannot pile
 * up, cannot run forever, and cannot lie about what happened when the container restarts.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import * as cfgStore from './config.js';
import { adapterFor } from './adapters/index.js';
import * as payloadLib from './core/payload.js';
import { runPipeline } from './core/pipeline.js';
import { extractJSON } from './core/parse.js';
import { userMessageFor } from './core/failure.js';
import { hashPlan } from './core/plan-hash.js';
import { buildPrompt } from './core/prompt.js';
import { buildMatchPayload, cleanText, resolveMatch } from './core/match.js';
import { withPoolRows } from './core/pool-view.js';
import { readPoolRows } from '../pool.js';
import { waitingProposal } from './core/pending.js';
import { handleFor } from './handle.js';
import { fetchFor } from './node-fetch.js';
import { privilegeRefusal, unprivilegedIds } from './adapters/spawn.js';
import { cohortForPayload, invalidate as invalidateCohort } from './cohort.js';

// The prompt assembly, the plan fingerprint and the invoke→parse→validate→repair loop all
// live in ./core now, where the phone can import them too. Re-exported so nothing that
// reached them through this module has to move.
export { hashPlan, buildPrompt };

const DATA = process.env.DATA_DIR || '/data';
const COACH_DIR = path.join(DATA, 'coach');

// Ten minutes by default: a thinking model can take several, and the answer streams (#1035), so
// the wait is a live connection. A local model on a small CPU box can need more still.
// COACH_JOB_TIMEOUT_MS overrides, never below one minute.
export const TIMEOUT_MS = Math.max(60000, +process.env.COACH_JOB_TIMEOUT_MS || 10 * 60000);
const MAX_CONCURRENT = 2;          // these are minutes-scale jobs on often-single-core boxes
const PENDING_DAYS = 14;           // FR-33
const HISTORY_MAX = 20;

/* ---------- per-user store ---------- */

const safe = uid => String(uid).replace(/[^a-zA-Z0-9_-]/g, '');
const userFile = uid => path.join(COACH_DIR, safe(uid) + '.json');
const EMPTY = { daily: null, current: null, pending: null, history: [] };

export function readUser(uid) {
  try { return { ...EMPTY, ...JSON.parse(fs.readFileSync(userFile(uid), 'utf8')) }; }
  catch { return { ...EMPTY }; }
}
function writeUser(uid, rec) {
  fs.mkdirSync(COACH_DIR, { recursive: true, mode: 0o700 });
  const file = userFile(uid), tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function patchUser(uid, patch) {
  const rec = { ...readUser(uid), ...patch };
  writeUser(uid, rec);
  return rec;
}
/** Consent revoked, profile deleted, "reset everything" — no server-side residue (FR-51).
 *  Today's job count is the one thing that stays: it is the spending record the daily cap
 *  reads, not the profile's data, and forgetting must not hand out a fresh cap; the record
 *  outlives the day only until the next job or forget touches it, and counts for nothing once
 *  the date has passed. A job still waiting in the queue is dropped here; one already mid-call
 *  is cancelled where the adapter can be (the HTTP ones — a spawned runtime runs to its end),
 *  and either way finishes without writing anything back (see finish). */
export function clearUser(uid) {
  const { daily, matchDaily, foodDaily } = readUser(uid);
  try { fs.unlinkSync(userFile(uid)); } catch { /* nothing to clear */ }
  const kept = {
    ...(daily?.date === todayISO() ? { daily } : {}),
    ...(matchDaily?.date === todayISO() ? { matchDaily } : {}),
    ...(foodDaily?.date === todayISO() ? { foodDaily } : {})
  };
  if (Object.keys(kept).length) writeUser(uid, { ...EMPTY, ...kept });
  const queued = queue.findIndex(j => j.uid === uid);
  if (queued >= 0) { queue.splice(queued, 1); inflight.delete(uid); }
  aborts.get(uid)?.abort();
  forgetSeq.set(uid, (forgetSeq.get(uid) || 0) + 1);
  invalidateCohort();
  for (const fn of forgetHooks) { try { fn(uid); } catch (e) { console.error('coach forget hook failed', e); } }
}
// Other lanes holding something for a profile in memory (food-jobs.js) drop it on a forget too.
const forgetHooks = [];
export function onForget(fn) { forgetHooks.push(fn); }

/** The account itself was deleted: nothing of it stays, the spending record included — there is
 *  nobody left for a cap to apply to. */
export function dropUser(uid) {
  clearUser(uid);
  try { fs.unlinkSync(userFile(uid)); } catch { /* nothing left */ }
}

/** The account is deleted: its Coach record (plans waiting for a yes, the history, the
 *  compare-with-others switch) goes with it, today's count too, and any job of its stops. */
export function removeUser(uid) {
  clearUser(uid);
  try { fs.unlinkSync(userFile(uid)); } catch { /* nothing kept */ }
}

/** Every profile with a state file — the population a cohort is drawn from. */
export function listUserIds() {
  try {
    return fs.readdirSync(DATA).filter(f => /^state-[a-zA-Z0-9_-]+\.json$/.test(f)).map(f => f.slice(6, -5));
  } catch { return []; }
}

/* ---------- "compare with others" opt-in ----------
   Held here, in the server's own per-profile record, rather than in the synced state: the
   flag decides whether this person's numbers reach other people, and a stale device syncing
   an older copy of S must not be able to flip it back on. */
export const isSharing = uid => !!readUser(uid).share;
export function setShare(uid, share) {
  patchUser(uid, { share: !!share });
  invalidateCohort();
  return !!share;
}

// A profile's state as the Coach reads it: with the shared-pool exercises its routines and
// workouts name filed among its own (core/pool-view.js has the why).
export function readState(uid) {
  let S;
  try { S = JSON.parse(fs.readFileSync(path.join(DATA, 'state-' + safe(uid) + '.json'), 'utf8')); }
  catch { return null; }
  return withPoolRows(S, readPoolRows(DATA));
}

/* ---------- caps ---------- */

const todayISO = () => new Date().toISOString().slice(0, 10);
function bumpDaily(uid) {
  const rec = readUser(uid);
  const d = todayISO();
  const daily = rec.daily?.date === d ? { date: d, count: rec.daily.count + 1 } : { date: d, count: 1 };
  patchUser(uid, { daily });
  return daily.count;
}
export function capState(uid) {
  const caps = cfgStore.load().caps || {};
  const rec = readUser(uid);
  const used = rec.daily?.date === todayISO() ? rec.daily.count : 0;
  return { used, limit: caps.perProfileDaily || 0 };
}
/* Exercise lookups (match) keep a count of their own. One is a sentence in and a few lines out
   — a fraction of a plan or a review — and somebody building a routine asks several in a row;
   charged against the Coach's own daily cap they would spend it before a single review ran. */
// A workout read from text (logtext-jobs.js) counts here too: it is the same kind of call — the
// person's own words in, an interpretation out — just a longer sentence.
export function bumpMatchDaily(uid) {
  const rec = readUser(uid);
  const d = todayISO();
  patchUser(uid, { matchDaily: rec.matchDaily?.date === d ? { date: d, count: rec.matchDaily.count + 1 } : { date: d, count: 1 } });
}
export function matchCapState(uid) {
  const caps = cfgStore.load().caps || {};
  const rec = readUser(uid);
  const used = rec.matchDaily?.date === todayISO() ? rec.matchDaily.count : 0;
  return { used, limit: caps.matchPerProfileDaily || 0 };
}
/* The food diary's calls — a plate read, a label read, a meal suggested — count on their own for
   the same reason: somebody logging a day asks several, and none of them is a plan. */
export function bumpFoodDaily(uid) {
  const rec = readUser(uid);
  const d = todayISO();
  patchUser(uid, { foodDaily: rec.foodDaily?.date === d ? { date: d, count: rec.foodDaily.count + 1 } : { date: d, count: 1 } });
}
export function foodCapState(uid) {
  const caps = cfgStore.load().caps || {};
  const rec = readUser(uid);
  const used = rec.foodDaily?.date === todayISO() ? rec.foodDaily.count : 0;
  return { used, limit: caps.foodPerProfileDaily || 0 };
}
// The instance-wide count is kept the same way in coach.json, not read off the job log: the
// log keeps its last hundred entries, and a count that stops at a hundred is not a cap.
function bumpInstanceDaily() {
  const cur = cfgStore.load().daily;
  const d = todayISO();
  cfgStore.save({ daily: cur?.date === d ? { date: d, count: cur.count + 1 } : { date: d, count: 1 } });
}
export function instanceUsedToday() {
  const daily = cfgStore.load().daily;
  return daily?.date === todayISO() ? daily.count : 0;
}

/* ---------- status ---------- */

/** What the client polls. Expiry is enforced lazily here rather than on a timer. */
export function status(uid) {
  let rec = readUser(uid);
  if (rec.pending && rec.pending.expiresAt && rec.pending.expiresAt < Date.now()) {
    rec = archive(uid, rec, 'expired');
  }
  return {
    job: rec.current ? { id: rec.current.id, kind: rec.current.kind, state: rec.current.state, startedAt: rec.current.startedAt } : null,
    pending: rec.pending || null,
    cap: capState(uid),
    // How the most recent job ended, so the chat can say "nothing to change" or "that failed"
    // in the Coach's own bubble rather than leaving a job that silently stopped appearing.
    last: lastOutcome(rec)
  };
}
function lastOutcome(rec) {
  const h = (rec.history || []).at(-1);
  return h ? { id: h.id, kind: h.kind, outcome: h.outcome, errorClass: h.errorClass || null, at: h.at, ...(h.message ? { message: h.message } : {}), ...(h.trigger === 'scheduled' ? { trigger: 'scheduled' } : {}), ...(h.reading ? { reading: h.reading } : {}) } : null;
}
function archive(uid, rec, outcome) {
  const history = [...(rec.history || []), {
    id: rec.pending?.id, kind: rec.pending?.kind, outcome, at: Date.now()
  }].slice(-HISTORY_MAX);
  return patchUser(uid, { pending: null, history });
}

/* ---------- the queue ---------- */

const queue = [];
let running = 0;
const inflight = new Set();     // uids with a job queued or running (FR-07 single-flight)
const forgetSeq = new Map();    // uid → bumped by every clearUser; a job carries the value it saw at enqueue
const aborts = new Map();       // uid → AbortController of the provider call in flight, for clearUser to pull

class CoachError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export { CoachError };

/**
 * Clamp a free-text note/refine message to the admin's configured `maxMessageLen` (issue #267).
 * The one place this is enforced — `routes.js` only applies a generous sanity ceiling before a
 * string reaches here, and `payload.js`'s own bound exists purely so a caller that skips this
 * module (coach-local.js's in-process pipeline) still has a limit. Exported so the clamp itself
 * is directly testable without walking the whole enqueue → execute pipeline.
 */
export function clampMessage(text) {
  if (!text) return null;
  const max = cfgStore.load().maxMessageLen || 1000;
  return String(text).slice(0, max);
}

// A selection from the disclosure identifies a destination, never a URL or
// credential supplied by a member. Revalidate it when a queue slot opens.
export function requestConfig(selection) {
  const cfg = cfgStore.load();
  if (selection === undefined) return cfg;
  const choice = cfgStore.manualChoices(cfg).find(p =>
    p.provider === selection?.provider && p.host === selection?.host);
  if (!choice) throw new CoachError('off', 'provider unavailable');
  return { ...cfg, provider: choice.provider };
}

export function queuedConfig(job) {
  let cfg;
  try { cfg = requestConfig(job.selection); } catch { return null; }
  if (!cfgStore.isConnected(cfg)) return null;
  if (!cfgStore.credentialFor(job.uid, cfg).ok) return null;
  return cfg;
}

/**
 * Enqueue a job. Throws CoachError with a code the routes layer maps to an HTTP status:
 * `off`, `busy`, `cap`, `consent`.
 */
export function enqueue(uid, opts) {
  if (!cfgStore.isEnabled() || !cfgStore.isConnected()) throw new CoachError('off', 'the Coach is not set up on this instance');
  if (inflight.has(uid)) throw new CoachError('busy', 'the Coach is already thinking about your training');

  const cfg = requestConfig(opts.selection);
  admit(uid, { bind: false, cfg });

  // The caps, before the bind for the same reason: a job refused for the day spends nothing.
  const caps = cfgStore.load().caps || {};
  const { used, limit } = capState(uid);
  if (limit > 0 && used >= limit) throw new CoachError('cap', 'daily limit reached');
  if (caps.instanceDaily > 0 && instanceUsedToday() >= caps.instanceDaily) throw new CoachError('cap', 'this instance has reached its daily limit');

  // Spending is what binds: a personal credential (setup token, OAuth) belongs to the first
  // profile that runs a job on it from here on; an API key binds to nobody and is shared.
  cfgStore.bindInstanceCredential(uid, cfg);

  const job = {
    id: crypto.randomBytes(8).toString('hex'),
    uid,
    provider: cfg.provider, selection: opts.selection,
    forgetSeq: forgetSeq.get(uid) || 0,
    kind: opts.kind,                                  // 'create' | 'review' | 'debrief' | 'ask' | 'adapt'
    trigger: opts.trigger || 'manual',                // 'manual' | 'scheduled'
    workoutId: opts.workoutId ? String(opts.workoutId).slice(0, 40) : null,
    intake: opts.intake || null,
    note: clampMessage(opts.note),
    refine: clampMessage(opts.refine),
    // A question's running session, sent by the phone (the server never holds `active`). Kept on
    // the in-memory job only, never in the user's file; the payload builder bounds it.
    today: (opts.kind === 'ask' || opts.kind === 'adapt') && opts.today && typeof opts.today === 'object' ? opts.today : null,
    // The phone's health summary (sleep, heart rate, steps), only sent when the person shares
    // health with the Coach. In memory like `today`; the payload builder bounds it (cleanVitals).
    vitals: (opts.kind === 'ask' || opts.kind === 'review') && opts.vitals && typeof opts.vitals === 'object' ? opts.vitals : null,
    // Library routines the app found for a question (core/routine-library.js cleanHits bounds them).
    routines: opts.kind === 'ask' && Array.isArray(opts.routines) ? opts.routines.slice(0, 8) : null,
    // An adapt job's exercise and reason, and the session it belongs to (so the phone can tell a
    // proposal for this workout from one for a workout that has ended).
    focus: opts.kind === 'adapt' && opts.focus && typeof opts.focus === 'object' ? { entry: opts.focus.entry, reason: opts.focus.reason } : null,
    activeId: opts.kind === 'adapt' && typeof opts.activeId === 'string' ? opts.activeId.slice(0, 64) : null,
    lang: payloadLib.langTag(opts.lang),              // the language the app was showing (#303)
    state: 'queued',
    startedAt: Date.now()
  };
  // The write comes first: if it throws, nothing is left held for a job that was never queued.
  patchUser(uid, { current: { id: job.id, kind: job.kind, state: 'queued', startedAt: job.startedAt } });
  inflight.add(uid);
  // Counted at enqueue, not at completion: the cap exists to bound what one profile can spend
  // of the owner's provider account, and queueing twenty jobs spends it whether or not the
  // twentieth ever finishes.
  bumpDaily(uid);
  bumpInstanceDaily();
  queue.push(job);
  pump();
  return { id: job.id };
}

/**
 * The checks every provider call has to pass before anything is spent, whichever shape the
 * call takes: consent, whose account pays, and the privilege drop. Throws CoachError; returns
 * the profile's state so the caller does not read the file twice.
 */
export function admit(uid, { lookup = false, food = false, bind = true, cfg = cfgStore.load() } = {}) {
  const S = readState(uid);
  // Consent is enforced here, server-side, not by the screen that collects it: a UI-only gate
  // is not a gate (FR-08/13).
  //
  // An exercise lookup has a go-ahead of its own (`lookupConsent`), given on the sheet that
  // sends it and covering exactly what that sheet sends: the typed words and the names of the
  // person's own exercises. It unlocks lookups and nothing else — a plan or a review reads the
  // training log, and still needs the Coach's full disclosure agreed to. The full one covers
  // the lookup too.
  //
  // The food diary has a third (`foodConsent`), and there the full one does NOT stand in: it was
  // given for the training log, and a photograph of somebody's dinner is a different thing to
  // have agreed to send.
  const agreed = food
    ? S?.coach?.foodConsent?.agreedAt
    : S?.coach?.consent?.agreedAt || (lookup && S?.coach?.lookupConsent?.agreedAt);
  if (!agreed) throw new CoachError('consent', 'the Coach needs your go-ahead first');

  // Whose account pays. In instance mode the credential binds to the first profile that spends
  // it and every other profile is refused outright — not warned. A warning would move the
  // decision onto whoever clicks past it, and the decision is about spending somebody else's
  // personal subscription.
  const cred = cfgStore.credentialFor(uid, cfg);
  if (!cred.ok) {
    if (cred.reason === 'shared-account') throw new CoachError('shared', cred.message);
    throw new CoachError('off', 'this profile has no provider account connected');
  }
  const refusal = privilegeRefusal(adapterFor(cfg.provider));
  if (refusal) throw new CoachError('unprivileged', refusal);
  if (bind) cfgStore.bindInstanceCredential(uid, cfg);
  return S;
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length) {
    const job = queue.shift();
    running++;
    execute(job)
      .catch(e => { console.error('coach job crashed', job.id, e); finish(job, { outcome: 'failed', errorClass: 'internal' }); })
      .catch(e => console.error('coach finish failed', job.id, e)) // a failed bookkeeping write must not become an unhandled rejection
      .finally(() => { running--; inflight.delete(job.uid); pump(); slotFreed(); });
  }
}

/* One budget of concurrent provider calls for the whole process, whichever lane they come
   through: the food diary's jobs (food-jobs.js) take and return slots here, so a plate being
   read and a plan being written cannot together put four models on a two-core box. */
export function acquireSlot() {
  if (running >= MAX_CONCURRENT) return false;
  running++;
  return true;
}
// A slot handed back by any lane can be the one another lane is waiting for: the Coach's queue
// first, then every lane that asked to be told (food-jobs.js, logtext-jobs.js) — each of them
// only ever pumped itself, so two photos being read could leave a workout read queued forever.
export function releaseSlot() { running = Math.max(0, running - 1); pump(); slotFreed(); }
const slotHooks = [];
export function onSlotFree(fn) { slotHooks.push(fn); }
function slotFreed() { for (const fn of slotHooks) { try { fn(); } catch (e) { console.error('coach slot hook failed', e); } } }

/* Why an answer was rejected, for the admin card. "Couldn't use" with no reason left people
   guessing whether the model, the key or the app was at fault. The validator's own lines say
   which rule broke; quoted values are cut out, because they can carry a routine name or other
   words from the person's plan, and the instance log carries outcomes, not content (FR-12/42). */
export function whyUnusable(errors) {
  if (!Array.isArray(errors) || !errors.length) return null;
  return errors.slice(0, 3).map(e => String(e).replace(/"[^"]*"/g, '"…"')).join('; ').slice(0, 300);
}

function finish(job, result) {
  // One short line for the person, one detailed line for whoever runs the box. The class is
  // what the app translates; `message` is the same thing in words, for a client that does not
  // know the class yet and for the admin card. `detail` is the provider's own (redacted by the
  // pipeline) account of what it refused, and it never leaves the server: it names models,
  // plans and endpoints, which is the owner's business and not a lifter's.
  const message = result.outcome === 'failed' ? userMessageFor(result.errorClass, result.detail) : null;
  if (result.outcome === 'failed' && result.errorClass !== 'forgotten') {
    console.warn(`coach job ${job.id} (${job.kind}) failed [${result.errorClass || 'internal'}]${result.detail ? ': ' + result.detail : ''}`);
  }
  cfgStore.logJob({
    at: new Date().toISOString(), uid: job.uid, provider: job.provider, kind: job.kind, trigger: job.trigger,
    outcome: result.outcome, errorClass: result.errorClass || null,
    ms: Date.now() - job.startedAt, detail: result.detail || null, message
  });
  // Forgotten while it ran: the record is gone and stays gone, and nobody is notified. The
  // job still ran and still spent, which is why the instance log above keeps its line.
  if ((forgetSeq.get(job.uid) || 0) !== job.forgetSeq) return;
  const rec = readUser(job.uid);
  const history = [...(rec.history || []), {
    id: job.id, kind: job.kind, trigger: job.trigger, outcome: result.outcome,
    errorClass: result.errorClass || null, at: Date.now(),
    // The short line lives beside the class, so the chat can say something specific even when
    // the client has no translated line for a class it has not seen before.
    ...(message ? { message } : {}),
    // "Nothing to change" is an answer with a reason attached, and throwing the reason away
    // leaves the user with a job that finished and nothing to show for it. It lives here, in
    // the profile's own file — deliberately not in `detail`, which goes to the instance log
    // the admin card renders, and which carries counts and outcomes only (FR-12/42).
    ...(result.reading ? { reading: String(result.reading).slice(0, 4000) } : {})
  }].slice(-HISTORY_MAX);
  writeUser(job.uid, {
    ...rec,
    current: null,
    pending: result.pending !== undefined ? result.pending : rec.pending,
    history
  });
  if (result.outcome === 'ready' && onProposal) {
    try { onProposal(job.uid, result.pending, job); } catch (e) { console.error('coach notify failed', e); }
  }
}

// Set by server.js so a finished job can raise a push notification without this module
// importing the web-push plumbing (and dragging it into every test that touches the queue).
let onProposal = null;
export function setProposalHook(fn) { onProposal = fn; }

/* ---------- execution ---------- */

async function execute(job) {
  patchUser(job.uid, { current: { id: job.id, kind: job.kind, state: 'running', startedAt: job.startedAt } });

  const S = readState(job.uid);
  if (!S) return finish(job, { outcome: 'failed', errorClass: 'nostate' });
  // Checked again here, not only at enqueue: a job can wait behind two others, and consent
  // withdrawn or the Coach switched off in the meantime means no payload leaves for it.
  if (!S.coach?.consent?.agreedAt) return finish(job, { outcome: 'failed', errorClass: 'consent' });
  if (!cfgStore.isEnabled()) return finish(job, { outcome: 'failed', errorClass: 'off' });

  const cfg = queuedConfig(job);
  if (!cfg) return finish(job, { outcome: 'failed', errorClass: 'off' });
  const adapter = adapterFor(cfg.provider);
  if (!adapter) return finish(job, { outcome: 'failed', errorClass: 'off' });
  // Recheck the runtime privilege gate after waiting for a slot.
  const refusal = privilegeRefusal(adapter);
  if (refusal) return finish(job, { outcome: 'failed', errorClass: 'unprivileged', detail: refusal });

  if (cfg.provider !== job.provider) return finish(job, { outcome: 'failed', errorClass: 'off' });

  if (job.kind === 'debrief' && !payloadLib.findWorkout(S, job.workoutId)) {
    return finish(job, { outcome: 'failed', errorClass: 'noworkout' });
  }

  const pendingCreate = job.refine ? readUser(job.uid).pending : null;
  // Web research: a chat question, with the owner allowing it, a provider that has a search tool,
  // and the person having switched it on for themselves.
  const useWeb = job.kind === 'ask' && !!cfg.web && !!cfgStore.providerMeta(cfg).web && S.coach?.web === true;
  const payload = payloadLib.build(S, {
    handle: handleFor(job.uid),
    kind: job.kind,
    intake: job.intake,
    note: job.note,
    refine: job.refine,
    previous: pendingCreate?.bundle || null,
    workoutId: job.workoutId,
    today: job.today,
    focus: job.focus,
    vitals: job.vitals,
    routines: job.routines,
    web: useWeb,
    // The app says which language it is in. A scheduled review has no app behind it: a profile
    // that never picked a language then gets the instance's DEFAULT_LANG, like its screens do.
    lang: job.lang || (S.langAuto === true ? payloadLib.langTag(process.env.DEFAULT_LANG) : null),
    // The room's medians ride along on a review or a debrief when the admin allows it and
    // this person opted in; null otherwise, and the payload then carries no `cohort` at all.
    cohort: (job.kind === 'review' || job.kind === 'debrief') ? cohortForPayload(job.uid) : null
  });
  // The payload is paid for with the instance's key, and it is built from state the client
  // wrote. The builder bounds each field; a payload that is still bigger than any real training
  // history makes is refused here, before a provider is called, rather than sent and billed.
  const size = JSON.stringify(payload).length;
  if (size > payloadLib.MAX_PAYLOAD_CHARS) {
    return finish(job, { outcome: 'failed', errorClass: 'toolarge', detail: `payload of ${Math.round(size / 1000)}k characters` });
  }

  // An HTTPS provider has no child process, so no directory for one to live in either.
  const jobDir = adapter.spawns === false ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'coach-'));
  const env = cfgStore.jobEnv(jobDir || os.tmpdir(), cfgStore.credentialFor(job.uid, cfg), cfg);
  const ctl = new AbortController();
  aborts.set(job.uid, ctl);
  try {
    const ids = jobDir && unprivilegedIds();
    if (ids) shareJobDir(jobDir, ids);

    const attempt = await runPipeline({
      adapter, cfg, kind: job.kind, payload, model: cfgStore.modelFor(cfg), timeoutMs: TIMEOUT_MS,
      // The HTTP adapters take the fetch and the abort signal they are given; the runtime
      // adapters ignore both.
      invokeOpts: { jobDir, env, fetch: fetchFor(TIMEOUT_MS, cfg), signal: ctl.signal, maxTokens: cfg.maxOutputTokens, ...(useWeb ? { web: true } : {}) }
    });
    if (!attempt.ok) {
      // Cancelled by a forget, not failed by the provider: the log must not blame the job budget.
      const errorClass = ctl.signal.aborted ? 'forgotten' : attempt.errorClass;
      return finish(job, { outcome: 'failed', errorClass, detail: attempt.detail || whyUnusable(attempt.errors) });
    }
    if (attempt.nochange) {
      return finish(job, { outcome: 'nochange', pending: null, detail: null, reading: attempt.reading });
    }
    // A question whose answer is a plan or a change-set (core/ask-actions.js) waits as that kind.
    const kind = attempt.kind || job.kind;
    const pending = {
      id: job.id,
      kind,
      createdAt: Date.now(),
      expiresAt: Date.now() + PENDING_DAYS * 86400000,
      planHash: hashPlan(payloadLib.canonicalPlan(S)),
      iteration: job.refine ? (pendingCreate?.iteration || 1) + 1 : 1,
      // Nobody asked for a scheduled one, so nobody is watching for it: a phone app has no web
      // push, and says so itself when it next comes to the foreground (lib/coach-schedule.js).
      ...(job.trigger === 'scheduled' ? { trigger: 'scheduled' } : {}),
      // A debrief names the session it read, so the card can show it after the fact.
      ...(job.kind === 'debrief' ? { workout: payloadLib.workoutMeta(S, job.workoutId) } : {}),
      ...(kind === 'ask' || kind === 'adapt' ? { prev: waitingProposal(readUser(job.uid).pending) } : {}),
      ...(kind !== job.kind ? { from: job.kind } : {}),
      ...(job.kind === 'adapt' ? { activeId: job.activeId, focus: payload.focus } : {}),
      ...attempt.result
    };
    return finish(job, { outcome: 'ready', pending });
  } finally {
    aborts.delete(job.uid);
    if (jobDir) removeJobDir(jobDir, unprivilegedIds());
  }
}

/* ---------- exercise lookup ("describe it in your own words") ----------
   Not a job. A plan or a review is minutes of work whose result has to outlive the request, so
   it goes through the queue and waits in `pending`. A lookup is a sentence, answered while the
   picker is still open, and worth nothing once it closes — so it is one awaited call: nothing
   queued, nothing stored, nothing to poll. It is still a provider call on somebody's account,
   so it passes the same gates (admit) and has a cap of its own. */

// Under the 60 seconds nginx — the bundled one, and most proxies in front of it — gives an
// upstream by default: past that the client would see the proxy's 504 instead of this answer.
export const MATCH_TIMEOUT_MS = 50000;
const matching = new Set();     // uids with a lookup in flight

/**
 * Interpret `text` and resolve it against the catalogue and the profile's own exercises.
 * Throws CoachError for the refusals the routes layer maps to a status (`off`, `empty`, `busy`,
 * `consent`, `shared`, `unprivileged`, `cap`) and for a call that ran and failed (`timeout`,
 * `auth`, `provider`, `missing`, `unusable`).
 */
export async function match(uid, text, selection) {
  if (!cfgStore.isEnabled() || !cfgStore.isConnected()) throw new CoachError('off', 'the Coach is not set up on this instance');
  const asked = cleanText(text);
  if (!asked) throw new CoachError('empty', 'nothing to look up');
  if (matching.has(uid)) throw new CoachError('busy', 'a lookup is already running');
  const cfg = requestConfig(selection);
  const S = admit(uid, { lookup: true, cfg });

  const caps = cfgStore.load().caps || {};
  const { used, limit } = matchCapState(uid);
  if (limit > 0 && used >= limit) throw new CoachError('cap', 'daily limit reached');
  // A spent instance cap stops lookups too, though they do not count towards it: the owner
  // said "no more today", and a lookup is still their account.
  if (caps.instanceDaily > 0 && instanceUsedToday() >= caps.instanceDaily) throw new CoachError('cap', 'this instance has reached its daily limit');

  const adapter = adapterFor(cfg.provider);
  if (!adapter) throw new CoachError('off', 'the Coach is not set up on this instance');
  bumpMatchDaily(uid);

  matching.add(uid);
  const startedAt = Date.now();
  const log = (outcome, errorClass, detail) => cfgStore.logJob({
    at: new Date().toISOString(), uid, provider: cfg.provider, kind: 'match', trigger: 'manual',
    outcome, errorClass: errorClass || null, ms: Date.now() - startedAt, detail: detail || null
  });
  const jobDir = adapter.spawns === false ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'coach-'));
  try {
    const env = cfgStore.jobEnv(jobDir || os.tmpdir(), cfgStore.credentialFor(uid, cfg), cfg);
    const ids = jobDir && unprivilegedIds();
    if (ids) shareJobDir(jobDir, ids);
    const attempt = await runPipeline({
      adapter, cfg, kind: 'match', payload: buildMatchPayload(S, asked),
      model: cfgStore.modelFor(cfg), timeoutMs: MATCH_TIMEOUT_MS,
      invokeOpts: {
        jobDir, env, fetch: fetchFor(MATCH_TIMEOUT_MS, cfg),
        // A retry shares the original deadline, inside the proxy's 60s window.
        ...(cfg.provider === 'gemini' ? { signal: AbortSignal.timeout(MATCH_TIMEOUT_MS) } : {})
      }
    });
    if (!attempt.ok) {
      // Never log the prompt or raw answer. For a failed validation the
      // parser's fixed error messages tell the admin what could not be read.
      const detail = cfg.provider === 'gemini' && attempt.errorClass === 'unusable'
        ? attempt.errors?.[0] : attempt.detail;
      log('failed', attempt.errorClass, detail);
      throw new CoachError(attempt.errorClass || 'provider', 'the lookup failed');
    }
    log('ready');
    // Resolved against the whole pool, not just the rows this profile already uses: "the sled
    // thing Ann added" should find it. Only the payload above went to the provider.
    return { items: resolveMatch(attempt.result.items, withPoolRows(S, readPoolRows(DATA), { all: true })), cap: matchCapState(uid) };
  } finally {
    matching.delete(uid);
    if (jobDir) removeJobDir(jobDir, unprivilegedIds());
  }
}

/* ---------- decisions ---------- */

/** The client has applied (or discarded) the pending proposal. Record it and clear. */
export function resolvePending(uid, { id = null, accepted = [], rejected = [], dismissed = false } = {}) {
  const rec = readUser(uid);
  // A decision names the proposal it is about: a late or resent one must not settle the next.
  if (!rec.pending || (id && rec.pending.id !== id)) return { ok: true };
  const history = [...(rec.history || []), {
    id: rec.pending.id, kind: rec.pending.kind,
    outcome: dismissed ? 'dismissed' : 'applied',
    accepted: accepted.length, rejected: rejected.length, at: Date.now()
  }].slice(-HISTORY_MAX);
  // A read answer gives back the proposal it was asked beside (core/pending.js).
  const back = rec.pending.kind === 'ask' || rec.pending.kind === 'adapt' ? waitingProposal(rec.pending.prev) : null;
  writeUser(uid, { ...rec, pending: back, history });
  return { ok: true };
}


/* ---------- admin test + boot recovery ---------- */

/** A2's "Test the Coach": the real adapter, a trivial round-trip, no user data anywhere near it. */
/* Give the unprivileged `coach` user its job directory without locking this process out of it.
 *
 * The obvious move is chown(jobDir, coach) — and it breaks the spawn outright. libuv chdir()s
 * into cwd BEFORE it drops to the child's uid, so the parent still has to be able to enter the
 * directory it just gave away; mkdtemp creates 0700, and a container started with `drop: [ALL]`
 * has no CAP_DAC_OVERRIDE for root to ignore that with. The child never starts and node reports
 * EACCES, which the Agent SDK renders as "the native binary failed to launch … does not match
 * this system's libc" — a guess, and a misleading one.
 *
 * So the directory stays owned by this process and `coach` reaches it through the group: 0770
 * with the coach gid. The child can write, the parent can still chdir and still clean up
 * afterwards, and nobody else on the container can read it. chmod before chown, while this
 * process is still the owner — CAP_FOWNER is not in the capability set either.
 */
function shareJobDir(jobDir, ids) {
  fs.chmodSync(jobDir, 0o770);
  fs.chownSync(jobDir, process.getuid ? process.getuid() : 0, ids.gid);
}

/* Remove a job directory whose contents belong to somebody else.
 *
 * The child writes as `coach` and its own directories come out 0700/0755 coach-owned — this
 * process cannot unlink inside them without CAP_DAC_OVERRIDE, which is the same capability the
 * handover above is written to avoid needing. Left to `fs.rmSync` it throws EACCES from a
 * `finally`, turning a completed run into a failed one.
 *
 * So the child's user clears its own files, and this process removes the directory it still
 * owns. Best effort throughout: a leaked temp directory is a worse outcome than a failed job
 * only in the sense that it is not one.
 */
function removeJobDir(jobDir, ids) {
  if (ids) {
    try {
      const mine = fs.readdirSync(jobDir).map(n => path.join(jobDir, n));
      // argv array, no shell — the same rule the provider spawn follows, and these paths are
      // this module's own mkdtemp output rather than anything a user chose.
      if (mine.length) spawnSync('/bin/rm', ['-rf', ...mine], { uid: ids.uid, gid: ids.gid, stdio: 'ignore' });
    } catch { /* fall through: the removal below is still worth attempting */ }
  }
  try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch { /* leaked, not fatal */ }
}

/** A job directory handed to the unprivileged user, and taken back: for the other lanes. */
export function prepareJobDir(jobDir) {
  const ids = jobDir && unprivilegedIds();
  if (ids) shareJobDir(jobDir, ids);
}
export function cleanJobDir(jobDir) { if (jobDir) removeJobDir(jobDir, unprivilegedIds()); }

export async function testRun(cfg = cfgStore.load()) {
  const adapter = adapterFor(cfg.provider);
  if (!adapter) return { ok: false, error: 'no provider configured' };
  // The same gate as enqueue: this spawns the runtime a job would, and without the drop the
  // child runs as this process and can read ./data.
  const refusal = privilegeRefusal(adapter);
  if (refusal) return { ok: false, error: refusal };
  const jobDir = adapter.spawns === false ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'coach-test-'));
  try {
    // No user asked for this, so there is no profile whose account is being spent. In instance
    // mode that is the bound profile's credential — the one the round-trip is meant to prove —
    // and in per-profile mode it is nobody's, which is the honest answer: an admin cannot test
    // a credential that belongs to a profile.
    const env = cfgStore.jobEnv(jobDir || os.tmpdir(), cfgStore.credentialFor(cfgStore.boundUidFor(cfg), cfg), cfg);
    const ids = jobDir && unprivilegedIds();
    if (ids) shareJobDir(jobDir, ids);
    const check = await adapter.check(cfg, env, { fetch: fetchFor(20000, cfg) });
    if (!check.ok) return { ok: false, error: check.error || 'the provider runtime could not be run' };
    const r = await adapter.invoke({
      cfg, jobDir, env, model: cfgStore.modelFor(cfg), timeoutMs: 90000, fetch: fetchFor(90000, cfg),
      prompt: 'Reply with exactly this JSON object and nothing else: {"coach_contract":1,"ok":true}'
    });
    if (r.timedOut) return { ok: false, version: check.version, error: 'the provider did not answer in time' };
    if (r.code !== 0) {
      const err = (r.stderr || r.text || '').trim();
      return { ok: false, version: check.version, error: err.slice(0, 300) || 'the provider runtime exited with an error' };
    }
    const parsed = extractJSON(r.text);
    if (parsed.error || !parsed.value?.ok) {
      return { ok: false, version: check.version, error: 'the provider answered, but not in the expected shape' };
    }
    return { ok: true, version: check.version };
  } finally {
    if (jobDir) removeJobDir(jobDir, unprivilegedIds());
  }
}

/**
 * A job that was running when the process died is not coming back. Say so plainly and let the
 * user retry, rather than leaving a spinner that never resolves or silently re-running work
 * that may already have cost them a provider call.
 */
export function recoverOnBoot() {
  let n = 0;
  try {
    for (const f of fs.readdirSync(COACH_DIR)) {
      if (!f.endsWith('.json')) continue;
      const uid = f.replace(/\.json$/, '');
      const rec = readUser(uid);
      if (!rec.current) continue;
      writeUser(uid, {
        ...rec, current: null,
        history: [...(rec.history || []), { id: rec.current.id, kind: rec.current.kind, outcome: 'failed', errorClass: 'restart', at: Date.now() }].slice(-HISTORY_MAX)
      });
      n++;
    }
  } catch { /* no coach dir yet */ }
  if (n) console.log(`coach: cleared ${n} job(s) interrupted by restart`);
  return n;
}
