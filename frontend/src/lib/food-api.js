// Asking the AI about food, and waiting for it.
//
// On a server the request starts a job and returns at once; the answer is collected by polling
// (api/coach/food-jobs.js has the why — a local vision model outlasts any proxy's patience).
// The demo answers from a script and a phone with its own key runs the same pipeline itself,
// exactly as the rest of the Coach does (see coach-api.js). Either way the caller gets the
// validated result or an Error with `code` set to the failure class.

import { serverDraft, draftFailure as fail } from './coach-draft.js'
import { DEMO } from './demo.js'
import { MOBILE } from './mobile.js'
import { t } from './i18n.js'
import { useStore } from '../store/useStore.js'
import { lookupSelection, JOB_ERRORS } from './coach-api.js'
import { emptyCoach } from './coach.js'
import { FOOD_CONSENT_VERSION, hasFoodConsent, FOOD_ERRORS } from './food-ai.js'

export async function agreeFood() {
  const S = useStore.getState().S
  if (DEMO || hasFoodConsent(S)) return
  useStore.getState().update(s => { s.coach = { ...(s.coach || emptyCoach()), foodConsent: { agreedAt: new Date().toISOString(), version: FOOD_CONSENT_VERSION } } })
  await useStore.getState().pushState()
}

const LOCAL = () => MOBILE && useStore.getState().coachLocal?.mode === 'byok'

/**
 * @param {{ kind:'meal'|'label'|'suggest'|'product'|'reference', caption?:string, image?:string, context?:object }} req
 * @param {{ signal?:AbortSignal, onWait?:(ms:number)=>void }} [opts]  `onWait` ticks while a job runs
 * @returns the kind's result: { items, note } | { food, note } | { ideas }
 */
export async function runFood(req, { signal, onWait } = {}) {
  if (signal?.aborted) throw fail('cancelled')
  const body = { ...req, lang: useStore.getState().S.lang || 'en' }
  if (body.kind === 'reference' || body.kind === 'product') {
    if (DEMO || LOCAL() || !useStore.getState().config?.coach?.foodGemini) throw fail('off')
    return serverDraft('/api/coach/food', body, { signal, onWait })
  }
  if (DEMO) return (await import('./coach-demo.js')).demoFood(body)
  if (LOCAL()) return (await import('./coach-local.js')).localFood(useStore.getState().S, body, { signal })

  body.selection = await lookupSelection(!!body.image, signal)
  return serverDraft('/api/coach/food', body, { signal, onWait })
}

/** The line a person sees for a failed food request; a provider's own words (a phone with its
 *  own key, where the person is the operator) follow on the next line. */
export function foodErrorText(e) {
  const code = e?.code
  const base = Object.hasOwn(FOOD_ERRORS, code) ? t(FOOD_ERRORS[code])
    : Object.hasOwn(JOB_ERRORS, code) ? JOB_ERRORS[code] : t(FOOD_ERRORS.internal)
  const why = LOCAL() && e?.detail ? String(e.detail).trim().slice(0, 300) : ''
  return why ? `${base}\n${why}` : base
}
