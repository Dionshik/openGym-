// Asking the AI to read a typed-out workout, and waiting for it.
//
// On a server the request starts a job and returns at once; the answer is collected by polling
// (api/coach/logtext-jobs.js has the why — a whole session can take a local model longer than a
// proxy waits). The demo answers with the app's own search and a phone with its own key runs
// the same pipeline itself, as the rest of the Coach does. Either way the caller gets the
// resolved draft or an Error with `code` set to the failure class.

import { serverDraft, draftFailure as fail } from './coach-draft.js'
import { DEMO } from './demo.js'
import { MOBILE } from './mobile.js'
import { t } from './i18n.js'
import { todayISO } from './format.ts'
import { useStore } from '../store/useStore.js'
import { lookupErrorText, lookupSelection } from './coach-api.js'

const LOCAL = () => MOBILE && useStore.getState().coachLocal?.mode === 'byok'

/**
 * @param {string} text
 * @param {{ signal?:AbortSignal, onWait?:(ms:number)=>void }} [opts]
 * @returns {{ items:object[], date:string|null, start:string|null, minutes:number|null, unit:string|null }}
 */
export async function readWorkoutText(text, { signal, onWait } = {}) {
  const today = todayISO()
  // Whatever path answers, a reading the person cancelled is never handed back as a draft.
  const kept = r => { if (signal?.aborted) throw fail('cancelled'); return r }
  if (DEMO) return kept(await (await import('./coach-demo.js')).demoLogText(text, today))
  if (LOCAL()) return kept(await (await import('./coach-local.js')).localLogText(useStore.getState().S, text, today, { signal }))

  const selection = await lookupSelection(false, signal)
  return serverDraft('/api/coach/logtext', { selection, text: String(text || ''), today }, { signal, onWait })
}

// The classes a typed-out workout can fail with that the lookup's wording does not cover.
const LOGTEXT_ERRORS = {
  empty: 'Describe the workout first.',
  busy: 'Still reading the last one — give it a moment.',
  network: 'No connection — reading a workout needs the server.',
  restart: 'The server restarted while reading — try again.',
  expired: 'The answer waited too long and was cleared — read it again.'
}

/** The line a person sees for a failed read. */
export function workoutTextError(e) {
  const cls = e?.code || 'internal'
  if (LOGTEXT_ERRORS[cls]) return t(LOGTEXT_ERRORS[cls])
  return lookupErrorText(e)
}
