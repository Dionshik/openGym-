// Food and workout text use the same start/poll/cancel protocol. Only GET is
// retried: a lost response to POST may already have consumed the daily quota.
import { api } from './api.js'
import { useStore } from '../store/useStore.js'

const POLL_MS = 2000
const MAX_WAIT_MS = 30 * 60000
export const draftFailure = code => Object.assign(new Error(code), { code })
export function requestCode(e) {
  if (e?.data?.code) return e.data.code
  if (e?.code === 'timeout' || e?.status === 504) return 'timeout'
  if (e?.code === 'bad-response') return 'unusable'
  if (e?.status === 401) return 'session'
  if (e?.status === 429) return 'quota'
  if (e?.status === 502 || e?.status === 503) return 'outage'
  return e?.status ? 'internal' : 'network'
}

const pause = signal => new Promise(resolve => {
  if (signal?.aborted) return resolve()
  const finish = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', finish)
    resolve()
  }
  const timer = setTimeout(finish, POLL_MS)
  signal?.addEventListener('abort', finish, { once: true })
})

function validResult(kind, result) {
  if (!result || typeof result !== 'object') return false
  if (kind === 'reference') return !!result.text && Array.isArray(result.sources) && result.sources.length > 0
  if (kind === 'product' || kind === 'label') return Object.hasOwn(result, 'food')
  if (kind === 'suggest') return Array.isArray(result.ideas)
  return Array.isArray(result.items)
}

export async function serverDraft(path, body, { signal, onWait }) {
  const uid = useStore.getState().user?.id
  const changed = () => useStore.getState().user?.id !== uid
  if (signal?.aborted) throw draftFailure('cancelled')
  let id
  try { id = (await api(path, { method: 'POST', body: JSON.stringify(body) }))?.job?.id }
  catch (e) { throw draftFailure(signal?.aborted || changed() ? 'cancelled' : requestCode(e)) }
  if (!id || typeof id !== 'string') throw draftFailure('unusable')
  const stop = code => {
    if (!changed()) api(path + '/cancel', { method: 'POST', body: JSON.stringify({ id }) }).catch(() => {})
    throw draftFailure(code)
  }
  const started = Date.now()
  const check = () => {
    if (changed() || signal?.aborted) stop('cancelled')
    if (Date.now() - started > MAX_WAIT_MS) stop('timeout')
  }
  let misses = 0
  for (;;) {
    await pause(signal)
    check()
    let s
    try { s = await api(path + '/job?id=' + encodeURIComponent(id)); misses = 0 }
    catch (e) {
      check()
      const code = requestCode(e)
      if (++misses > 15 || !['network', 'timeout', 'outage'].includes(code)) throw draftFailure(code)
      continue
    }
    check()
    if (s?.state === 'failed') throw draftFailure(s.code || 'provider')
    if (s?.state === 'done') {
      if (!validResult(body.kind, s.result)) throw draftFailure('unusable')
      return s.result
    }
    if (!['running', 'queued'].includes(s?.state)) throw draftFailure('unusable')
    onWait?.(Date.now() - started)
  }
}
