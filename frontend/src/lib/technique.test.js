import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./api.js', () => ({ api: vi.fn() }))
import { api } from './api.js'
import { generateIllustration } from './technique.js'

const result = { data: 'test', mime: 'image/png', mediaSource: { kind: 'ai' } }
beforeEach(() => {
  vi.useFakeTimers()
  api.mockReset().mockResolvedValueOnce({ id: 'one' })
})
afterEach(() => vi.useRealTimers())

it('recovers the same illustration job after a lost poll without starting another', async () => {
  api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ running: false, result })
  const task = generateIllustration('Test', new AbortController().signal)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await task).toEqual(result)
  expect(api.mock.calls.map(([url]) => url)).toEqual([
    '/api/illustrations/generate', '/api/illustrations/job?id=one', '/api/illustrations/job?id=one'
  ])
})

it('does not present a cancelled preview or submit when already cancelled', async () => {
  const ctl = new AbortController()
  api.mockImplementationOnce(async () => { ctl.abort(); return { result } })
  const check = () => expect(generateIllustration('Test', ctl.signal)).rejects.toThrow('Cancelled')
  const task = check()
  await vi.advanceTimersByTimeAsync(1500)
  await task
  await check()
  expect(api).toHaveBeenCalledTimes(2)
})

it.each([
  [{ running: false }, 'unusable'],
  [{ running: false, error: 'HTTP 429', code: 'quota' }, 'quota']
])('reports a finished image job without a preview', async (reply, artCode) => {
  api.mockResolvedValueOnce(reply)
  const task = expect(generateIllustration('Test', new AbortController().signal)).rejects.toMatchObject({ artCode })
  await vi.advanceTimersByTimeAsync(1500)
  await task
  expect(api).toHaveBeenCalledTimes(2)
})
