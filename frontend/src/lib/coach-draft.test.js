import { expect, it, vi, beforeEach, afterEach } from 'vitest'

const state = vi.hoisted(() => ({ user: { id: 'one' } }))
vi.mock('../store/useStore.js', () => ({ useStore: { getState: () => state } }))
vi.mock('./api.js', () => ({ api: vi.fn() }))
import { api } from './api.js'
import { serverDraft, requestCode } from './coach-draft.js'

const load = (kind = 'meal', signal) => serverDraft('/api/coach/' + (kind === 'logtext' ? kind : 'food'), { kind }, { signal })
beforeEach(() => {
  vi.useFakeTimers()
  state.user = { id: 'one' }
  api.mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => vi.useRealTimers())

it('keeps network errors, gateway timeouts, session and quota failures distinct', () => {
  expect(requestCode({})).toBe('network')
  expect(requestCode({ code: 'timeout' })).toBe('timeout')
  expect(requestCode({ status: 504 })).toBe('timeout')
  expect(requestCode({ status: 401 })).toBe('session')
  expect(requestCode({ status: 429 })).toBe('quota')
  expect(requestCode({ status: 429, data: { code: 'cap' } })).toBe('cap')
  expect(requestCode({ status: 502, data: { code: 'unusable' } })).toBe('unusable')
})

it('rejects malformed starts without polling an undefined ID', async () => {
  await expect(load()).rejects.toMatchObject({ code: 'unusable' })
  expect(api).toHaveBeenCalledTimes(1)
})

for (const kind of ['meal', 'label', 'suggest', 'logtext']) {
  it('rejects a bad ' + kind + ' result instead of showing an empty draft', async () => {
    api.mockResolvedValueOnce({ job: { id: 'one' } }).mockResolvedValueOnce({ state: 'done', result: {} })
    const test = expect(load(kind)).rejects.toMatchObject({ code: 'unusable' })
    await vi.advanceTimersByTimeAsync(2000)
    await test
  })
}

it('does not publish the result of an in-flight poll after cancellation', async () => {
  const ctl = new AbortController()
  api.mockResolvedValueOnce({ job: { id: 'one' } }).mockImplementationOnce(async () => {
    ctl.abort()
    return { state: 'done', result: { items: [] } }
  })
  const test = expect(load('meal', ctl.signal)).rejects.toMatchObject({ code: 'cancelled' })
  await vi.advanceTimersByTimeAsync(2000)
  await test
  expect(api.mock.calls.at(-1)[0]).toBe('/api/coach/food/cancel')
})

it('a profile change stops the old request without sending the new user any job data', async () => {
  api.mockResolvedValueOnce({ job: { id: 'one' } })
  const test = expect(load()).rejects.toMatchObject({ code: 'cancelled' })
  state.user = { id: 'two' }
  await vi.advanceTimersByTimeAsync(2000)
  await test
  expect(api).toHaveBeenCalledTimes(1)
})

it('only polls again after a network interruption, never repeats a paid start', async () => {
  api.mockResolvedValueOnce({ job: { id: 'one' } }).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ state: 'done', result: { ideas: [] } })
  const result = load('suggest')
  await vi.advanceTimersByTimeAsync(4000)
  expect(await result).toEqual({ ideas: [] })
  expect(api.mock.calls.map(([url]) => url)).toEqual(['/api/coach/food', '/api/coach/food/job?id=one', '/api/coach/food/job?id=one'])
})
