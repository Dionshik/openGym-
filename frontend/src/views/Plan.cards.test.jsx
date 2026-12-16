// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import Plan, { PLAN_VIEW_KEY } from './Plan.jsx'
import { startOrPreview } from '../components/StartSheets.jsx'
import { routineFromWorkoutSheet } from '../components/RoutineFromWorkout.jsx'

const nav = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => nav }))
vi.mock('../components/StartSheets.jsx', () => ({ startOrPreview: vi.fn() }))
vi.mock('../components/RoutineFromWorkout.jsx', () => ({ routineFromWorkoutSheet: vi.fn() }))
vi.mock('../sheets.jsx', () => ({}))

let host, root
const click = el => act(() => el.click())
const get = selector => host.querySelector(selector)
const byText = label => [...host.querySelectorAll('button')].find(el => el.textContent === label)
const mount = extra => {
  const S = structuredClone(DEF)
  S.routines = [
    { id: 'a', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 10, weight: 28 }] },
    { id: 'b', name: 'Pull', folder: 'Archive', ex: [{ id: '0652', sets: 2, reps: 8 }] },
    { id: 'c', name: 'Empty', ex: [] },
  ]
  useStore.setState({ S: Object.assign(S, extra), user: null })
  act(() => root.render(<Plan />))
}
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem(PLAN_VIEW_KEY, 'routines')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

it('opens details without starting or editing, then uses the shared start flow', () => {
  mount()
  click(get('.routine-more'))
  expect(get('.routine-details li').textContent).toContain('3 × 10')
  expect(get('.routine-details li').textContent).toContain('28 kg')
  expect(get('.routine-more').getAttribute('aria-expanded')).toBe('true')
  expect(startOrPreview).not.toHaveBeenCalled()
  expect(nav).not.toHaveBeenCalled()
  click(byText('Add to favourites'))
  expect(get('[data-favs] .tt').textContent).toBe('Push')
  click(get('.routine-launch'))
  expect(startOrPreview).toHaveBeenCalledExactlyOnceWith(['a'])
  click(get('[aria-label="Empty: Add exercise"]'))
  expect(nav).toHaveBeenCalledWith('/plan/r/c')
})

it('shows matches inside a folded archive and restores it when the search clears', () => {
  mount()
  const input = get('.routine-tools input')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '#0652')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect([...host.querySelectorAll('.plan-routine .tt')].map(e => e.textContent)).toEqual(['Pull'])
  click(get('.routine-tools .clear'))
  expect(get('.plan-folder').getAttribute('aria-expanded')).toBe('false')
  expect(get('[data-folder="Archive"]')).toBeNull()
})

it('resumes instead of replacing a running workout, and hides history when empty', () => {
  mount({ active: { name: 'Live', entries: [] } })
  expect(get('[aria-label="Start Push"]')).toBeNull()
  expect(byText('From history')).toBeUndefined()
  click(byText('Resume workout'))
  expect(nav).toHaveBeenCalledWith('/workout')
  expect(startOrPreview).not.toHaveBeenCalled()
})

it('offers the existing history picker and opens the saved programme', () => {
  mount({ workouts: [{ id: 'w', name: 'Free', entries: [{ id: '0025', sets: [{ w: 30, r: 10 }] }] }] })
  click(byText('From history'))
  expect(routineFromWorkoutSheet).toHaveBeenCalledOnce()
  expect(nav).not.toHaveBeenCalled()
  routineFromWorkoutSheet.mock.calls[0][0]('saved')
  expect(nav).toHaveBeenCalledWith('/plan/r/saved')
})
