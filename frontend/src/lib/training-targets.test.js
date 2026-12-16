import { afterEach, expect, it, vi } from 'vitest'
import { buildPlannedEntry, buildSessionEntry } from './session-start.js'
import { workoutVolume, bestWeightFor } from './history.ts'
import { readSession, sessionsFor } from './progression.ts'
import { sessionPrs } from './finish-workout.ts'
import { registerLoadPreferences, searchExercises, CATALOGUE } from './exercises.ts'
import { exactRoutine, saveSessionAsRoutine } from './session-routines.js'
import { parsePlan, buildPlanBundle } from './plan-share.js'
import { readTypedWorkout, typedWorkoutInput } from './typed-workout.js'
import { buildLoggedWorkout } from './log-workout.ts'
import { readWithCodes } from './training-text.js'
import { exerciseCode } from './exercise-codes.js'
import { initialChoices, entriesFromDraft } from './workout-draft.js'
import { mergeStates } from './sync-merge.ts'

const id = '0025'
const profile = () => ({ workouts: [], routines: [], unit: 'kg', week: {}, exWeights: {}, customEx: [] })
const row = (w, r = 10) => ({ w, r, done: true })
const date = '2026-12-14'
const current = '2026-12-16'
const entry = { id, target: { side: true, mode: 'reps', sets: 1, reps: 18, weight: 30, loadMode: 'alternating',
  sideTargets: { L: { w: 25, r: 10 }, R: { w: 30, r: 8 } } },
  sets: [{ ...row(30, 18), sides: { L: row(25), R: row(30, 8) } }] }
afterEach(() => registerLoadPreferences({}))

it('preserves the meaning of older weights on changing assistance direction', () => {
  const S = profile()
  S.loadPrefs = { [id]: { assisted: true, legacyAssisted: false, _ts: 1 } }
  registerLoadPreferences(S.loadPrefs)
  S.workouts = [{ d: date, entries: [{ id, sets: [row(15)] }] }, { d: date, entries: [{ id, target: { assisted: true, sets: 1, reps: 10, weight: 35 }, sets: [row(35)] }] }]
  expect(bestWeightFor(S, id)).toBe(35)
  expect(sessionsFor(S, id)).toHaveLength(1)
  expect(sessionPrs(S, [{ id, sets: [row(30)], target: { assisted: true } }]).prs).toEqual([id])
  const result = buildPlannedEntry(S, { id, sets: 1, reps: 10, weight: 35, prog: 'linear', inc: 5 }, {})
  expect(result.target.assisted).toBe(true)
  expect(result.sets[0].w).toBe(30)
  expect(S.workouts[0].entries[0].target).toBeUndefined()
})

it('counts two levers, one total and each completed side only once', () => {
  const volume = (w, dbLoad) => workoutVolume({ entries: [{ id, target: { loadMode: 'paired', dbLoad }, sets: [row(w)] }] })
  expect(volume(30, 'each')).toBe(600)
  expect(volume(60, 'total')).toBe(600)
  expect(workoutVolume({ entries: [entry] })).toBe(490)
  const partial = structuredClone(entry)
  partial.sets[0].sides.R.done = false
  expect(workoutVolume({ entries: [partial] })).toBe(250)
})

it('progresses asymmetric targets together and never lets stronger reps cover the other hand', () => {
  const S = profile()
  const cfg = { ...entry.target, id, inc: 5, prog: 'linear' }
  S.workouts.push({ d: date, entries: [structuredClone(entry)] })
  const next = () => buildPlannedEntry(S, cfg, {}).sets[0].sides
  expect(next()).toMatchObject({ L: { w: 30, r: 10 }, R: { w: 35, r: 8 } })
  const last = S.workouts[0].entries[0]
  last.sets[0].sides.L.r = 9
  last.sets[0].sides.R.r = 9
  expect(readSession(last, cfg).ok).toBe(false)
  expect(next()).toMatchObject({ L: { w: 25 }, R: { w: 30 } })
  expect(buildSessionEntry(S, id, cfg, null).sets[0].sides).toMatchObject({ L: { w: 25 }, R: { w: 30 } })
})

it('round trips a freestyle session through an independent plan without completion or personal data', () => {
  const S = profile()
  const session = { d: date, entries: [{ id, sg: 'g', sets: [
    { ...row(40, 15), phase: 'warmup' }, { ...row(80), at: 22, note: 'private' },
    row(85, 8), { ...row(90, 6), type: 'dropset', drops: [{ w: 50, r: 5 }] }, { w: 99, done: false }
  ] }, { ...entry, id: '0652', sg: 'g' }] }
  const plan = exactRoutine(session, 'Test')
  saveSessionAsRoutine(S, session, 'Test', plan)
  saveSessionAsRoutine(S, session, 'Test', plan)
  expect(S.routines).toHaveLength(1)
  const imported = parsePlan(buildPlanBundle(S, 'Test')).routines[0]
  const [a, b] = imported.ex
  expect(a.sg).toBe(b.sg)
  expect(a.sg).toBeTruthy()
  const first = buildPlannedEntry(S, a, imported)
  expect(first.sets.map(r => [r.w, r.r])).toEqual([[40, 15], [80, 10], [85, 8], [90, 6]])
  expect(first.sets.every(r => !r.done)).toBe(true)
  expect(first.sets[3].drops).toEqual([{ w: 50, r: 5 }])
  expect(JSON.stringify(imported)).not.toContain('private')
  expect(buildPlannedEntry(S, b, imported).sets[0].sides.R).toMatchObject({ w: 30, r: 8, done: false })
  expect(session.entries[0].sets[0].done).toBe(true)
})

it('resolves codes and Cyrillic aliases locally and asks about collisions', async () => {
  const S = { ...profile(), exAliases: { '0025': ['ЖЛ'], '0652': ['ПШ', 'ГР7'] } }
  const ask = vi.fn()
  const out = await readWithCodes(S, '14.12.2026\n#0025 80×10, 85×8\nгр7 3×8', current, ask)
  expect(ask).not.toHaveBeenCalled()
  expect(out.date).toBe(date)
  expect(initialChoices(out.items, S).map(x => x.id)).toEqual(['0025', '0652'])
  S.exAliases['0025'].push('ПШ')
  const ambiguous = await readWithCodes(S, 'пш 3×8', current, ask)
  expect(initialChoices(ambiguous.items, S)[0].status).toBe('ask')
  expect(new Set(CATALOGUE.map(e => exerciseCode(e.id))).size).toBe(CATALOGUE.length)
  expect(searchExercises(CATALOGUE, '#0025').map(e => e.id)).toEqual(['0025'])
})

it('keeps hand data in both text flows and publishes no personal aliases', async () => {
  const S = { ...profile(), exAliases: { '0025': ['Тяга'], '0652': ['Гравитрон'] } }
  const text = 'Тяга\nЛ 25×10\nП 30×8\nГравитрон 3×10 противовес 25 кг'
  const out = await readWithCodes(S, text, current, vi.fn())
  const entries = entriesFromDraft(S, out.items, initialChoices(out.items, S))
  expect(workoutVolume({ entries: entries.slice(0, 1) })).toBe(490)
  expect(entries[1].target.assisted).toBe(true)
  const typed = typedWorkoutInput(S, readTypedWorkout(text))
  expect(typed.ready).toBe(true)
  const saved = buildLoggedWorkout(S, { ...typed.input, date, durationMin: 30 }, { now: Date.parse(current) })
  expect(saved.workout.entries[0].sets[0].sides.R.w).toBe(30)
  expect(saved.workout.entries[1].target.assisted).toBe(true)
  const sync = mergeStates({ ...S, loadPrefs: { [id]: { assisted: true, _ts: 15 } } }, { ...S, loadPrefs: { [id]: { assisted: false, _ts: 9 } } })
  expect(sync.loadPrefs[id].assisted).toBe(true)
})

it('keeps individual rest, cardio, distance and unchecked limbs out of completed volume on replay', () => {
  const side = structuredClone(entry)
  side.sets[0].sides.R.done = false
  side.sets[0].done = false
  const w = { entries: [side,
    { id: 'time', target: { mode: 'time' }, setRests: [50], sets: [{ sec: 35, done: true }] },
    { id: 'bike', target: { mode: 'cardio' }, sets: [{ min: 8, speed: 20, done: true }] },
    { id: 'carry', target: { mode: 'distance' }, sets: [{ w: 60, m: 40, done: true }] }] }
  const plan = exactRoutine(w)
  const rows = plan.ex.map(cfg => buildPlannedEntry(profile(), cfg, plan).sets[0])
  expect(rows[0].sides.L).toMatchObject({ w: 25, r: 10, done: false })
  expect(rows[0].sides.R).toMatchObject({ w: 0, r: 0, done: false })
  expect(rows[1]).toMatchObject({ sec: 35, restSec: 50, done: false })
  expect(rows[2]).toMatchObject({ min: 8, speed: 20, done: false })
  expect(rows[3]).toMatchObject({ w: 60, m: 40, done: false })
})

it('parses a pair, a counterweight and asymmetric multiline sets before the provider', async () => {
  const text = 'Жим хаммер 3×10 по 30 кг на сторону\nГравитрон 3×10 противовес 25 кг\nТяга одной рукой\nЛ 25×10, 25×10, 25×8\nП 30×10, 30×8, 30×8'
  const out = await readWithCodes(profile(), text, current, async () => ({ items: [] }))
  expect(out.items[0]).toMatchObject({ loadMode: 'paired', dbLoad: 'each', sets: Array(3).fill({ weight: 30, reps: 10 }) })
  expect(out.items[1]).toMatchObject({ assisted: true, sets: Array(3).fill({ weight: 25, reps: 10 }) })
  expect(out.items[2].sets[1].sides).toMatchObject({ L: { weight: 25, reps: 10 }, R: { weight: 30, reps: 8 } })
})
