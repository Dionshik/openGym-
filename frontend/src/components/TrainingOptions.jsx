import { useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { exerciseNameText, fmtNum } from '../lib/format.ts'
import { EXIDX, allExercises, isAssisted, loggedAssisted, searchExercises, exOr } from '../lib/exercises.ts'
import { exerciseCode } from '../lib/exercise-codes.js'
import { loadModeOf, limbs, loadFields, templateRows } from '../lib/training-targets.js'
import { workoutVolume, setLabel } from '../lib/history.ts'
import { isWarmupRow, isSideSet, hasCompletedWork } from '../lib/workout-model.ts'
import { exactRoutine, saveSessionAsRoutine } from '../lib/session-routines.js'
import { cleanFolder, foldersOf } from '../lib/routine-folders.js'
import { Button } from './ui.jsx'
import LineChart from './LineChart.jsx'
import './training-options.css'

export function ExerciseCode({ id }) {
  const toast = useUI(s => s.toast)
  const code = exerciseCode(id)
  return <button type="button" className="exercise-code" aria-label={t('Copy') + ' ' + code}
    onClick={async event => {
      event.stopPropagation()
      try { await navigator.clipboard.writeText(code); toast(t('Copied')) }
      catch { toast(code) }
    }}>{code}</button>
}

const modeNames = () => ({ regular: t('Standard load'), paired: t('Both arms together'), alternating: t('One side at a time') })
export function LoadControls({ value, change, targets = false, unit }) {
  const mode = loadModeOf(value)
  const goals = value.sideTargets
  const side = k => goals?.[k] || { w: value.weight || 0, r: Math.max(1, Math.ceil((value.reps || 10) / 2)) }
  const choose = next => {
    const split = next === 'alternating'
    const patch = { ...value, loadMode: next, side: split || undefined, sideTargets: undefined,
      dbLoad: next === 'paired' ? 'each' : value.loadMode === 'paired' ? undefined : value.dbLoad }
    if (split && targets) {
      patch.reps = (value.reps || 10) * 2
    } else if (targets && mode === 'alternating') patch.reps = side('L').r
    change(patch)
  }
  const setGoal = (k, field, number) => {
    const next = { L: side('L'), R: side('R') }
    next[k] = { ...next[k], [field]: number }
    change({ ...value, side: true, loadMode: 'alternating', sideTargets: next,
      weight: Math.max(next.L.w, next.R.w), reps: next.L.r + next.R.r })
  }
  return <div className="training-fields">
    <label>{t('Weight direction')}
      <select className="input" value={value.assisted == null ? 'auto' : String(value.assisted)}
        onChange={e => change({ ...value, assisted: e.target.value === 'auto' ? undefined : e.target.value === 'true' })}>
        <option value="auto">{t('Automatic')}</option>
        <option value="false">{t('Standard load')}</option>
        <option value="true">{t('Assistance · less is harder')}</option>
      </select>
    </label>
    <label>{t('Execution')}
      <select className="input" data-load-mode value={mode} onChange={e => choose(e.target.value)}>
        {Object.entries(modeNames()).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </label>
    {mode === 'paired' && <label>{t('Weight entry')}
      <select className="input" value={value.dbLoad || 'each'} onChange={e => change({ ...value, dbLoad: e.target.value })}>
        <option value="each">{t('Weight per lever')}</option><option value="total">{t('Total weight')}</option>
      </select>
    </label>}
    {targets && mode === 'alternating' && <>
      {limbs.map(k => <div key={k} className="training-side">
        <b>{k === 'L' ? t('Left') : t('Right')}</b>
        <label>{unit}<input className="input" type="number" step="any" min="0" max="10000" value={side(k).w}
          onChange={e => setGoal(k, 'w', Math.min(10000, Math.max(0, +e.target.value)))} /></label>
        <label>{t('Reps')}<input className="input" type="number" min="1" max="1000" value={side(k).r}
          onChange={e => setGoal(k, 'r', Math.max(1, Math.min(1000, Math.round(+e.target.value))))} /></label>
      </div>)}
      <button className="chip" type="button" onClick={() => change({ ...value, sideTargets: { L: side('L'), R: side('L') },
        weight: side('L').w, reps: side('L').r * 2 })}>{t('Copy left to right')}</button>
    </>}
  </div>
}

export function VariantFields({ value, change, name, onPick }) {
  const S = useStore(s => s.S)
  const suggestions = useMemo(() => {
    if (!value.parentId || !name.trim()) return []
    return searchExercises(allExercises(S), name).filter(e => e.id !== value.id).slice(0, 3)
  }, [value.parentId, value.id, name, S])
  if (!value.parentId) return null
  return <div className="training-fields">
    {Object.entries({ grip: t('Grip'), width: t('Grip width'), position: t('Body position'), angle: t('Angle') }).map(([k, label]) =>
      <label key={k}>{label}<input className="input" maxLength={60} value={value.variant?.[k] || ''}
        onChange={e => change({ ...value, variant: { ...value.variant, [k]: e.target.value } })} /></label>)}
    {suggestions.length > 0 && <div><small>{t('Already in the library')}</small>
      {suggestions.map(ex => <button className="item tap-main" type="button" key={ex.id} onClick={() => onPick(ex)}>{exerciseNameText(ex)}</button>)}
    </div>}
  </div>
}

export function ExerciseOptions({ ex, onVariant, onPick }) {
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const root = ex.parentId || ex.id
  const family = allExercises(S).filter(e => e.id === root || e.parentId === root)
  const pref = S.loadPrefs?.[ex.id] || ex
  const change = value => update(s => {
    const legacyAssisted = loggedAssisted({ id: ex.id })
    s.loadPrefs ||= {}
    s.loadPrefs[ex.id] = { ...loadFields(value), legacyAssisted, _ts: Date.now() }
    if (isAssisted(ex.id) !== (value.assisted ?? isAssisted({ eq: ex.eq, n: ex.n }))) delete s.exWeights?.[ex.id]
  })
  return <>
    <ExerciseCode id={ex.id} />
    {ex.bp !== 'cardio' && <details className="training-details"><summary>{t('Load settings')}</summary>
      <LoadControls value={pref} change={change} />
      <small>{t('Changes apply to new sessions only.')}</small>
    </details>}
    <Button icon="plus" onClick={onVariant}>{t('Create variant')}</Button>
    {family.length > 1 && <details className="training-details"><summary>{t('Variant comparison')}</summary>
      <FamilyStats S={S} family={family} onPick={onPick} />
    </details>}
  </>
}

function FamilyStats({ S, family, onPick }) {
  const ids = new Set(family.map(e => e.id))
  const rows = new Map()
  let volume = 0, count = 0
  for (const w of S.workouts) {
    const entries = w.entries.filter(e => ids.has(e.id) && e.sets.some(hasCompletedWork))
    if (!entries.length) continue
    count++
    volume += workoutVolume({ entries })
    for (const id of new Set(entries.map(e => e.id))) {
      const e = entries.filter(x => x.id === id).at(-1)
      const last = e.sets.findLast(s => hasCompletedWork(s) && !isWarmupRow(s))
      rows.set(id, { count: (rows.get(id)?.count || 0) + 1, last: last && setLabel(id, last, e.target) })
    }
  }
  return <><p>{t('Workouts')} · {count} · {t('Volume')} {fmtNum(volume)} {S.unit}</p>
    {family.map(e => <button key={e.id} className="item tap-main" type="button" onClick={() => onPick(e)}>
      <span className="grow">{exerciseNameText(e)}</span><span>{rows.get(e.id)?.last} · {rows.get(e.id)?.count || 0}</span>
    </button>)}</>
}

export function LoadReadout({ entry, last, S }) {
  const row = entry.sets.find(s => !isWarmupRow(s) && !s.done) || entry.sets.findLast(s => !isWarmupRow(s))
  if (!row) return null
  const prev = last?.sets?.at(-1)
  if (row.sides && prev?.sides) {
    return <div className="load-readout">{t('Previous result')} · {limbs.map(k =>
      (k === 'L' ? t('Left') : t('Right')) + ' ' + fmtNum(prev.sides[k].w) + ' ' + S.unit + ' × ' + prev.sides[k].r
    ).join(' / ')}</div>
  }
  const bw = S.active?.bw || S.bodyweight?.at(-1)?.w
  const assisted = loggedAssisted(entry)
  const diff = prev && prev.r === row.r && prev.w > 0 && row.w > 0 ? prev.w - row.w : null
  if (assisted) return <div className="load-readout">
    <b>{t('Assistance · less is harder')}</b>
    <div>{t('Counterweight')} {fmtNum(row.w || 0)} {S.unit} × {row.r}</div>
    {bw > 0 && <div>{t('Body weight')} {fmtNum(bw)} {S.unit} · {t('Estimated load')} ≈ {fmtNum(Math.max(0, bw - (row.w || 0)))} {S.unit}</div>}
    {prev?.w > 0 && <div>{t('Previous result')} {fmtNum(prev.w)} {S.unit} × {prev.r}</div>}
    {diff != null && diff !== 0 && <div>{t('Progress')} {fmtNum(Math.abs(diff))} {S.unit} {diff > 0 ? '↑' : '↓'}</div>}
  </div>
  if (entry.target?.loadMode === 'paired') {
    const each = (row.w || 0) / (entry.target.dbLoad === 'total' ? 2 : 1)
    return <div className="load-readout">{t('Weight per lever')} {fmtNum(each)} {S.unit} · {t('Total weight')} {fmtNum(each * 2)} {S.unit}</div>
  }
  return null
}

export function SideHistory({ S, id }) {
  const points = { L: [], R: [] }
  for (const w of S.workouts) for (const e of w.entries) {
    if (e.id !== id || loggedAssisted(e) !== isAssisted(id)) continue
    for (const k of limbs) {
      const row = e.sets.findLast(r => isSideSet(r) && !isWarmupRow(r) && r.sides[k].done)?.sides[k]
      if (row) points[k].push({ t: w.start || Date.parse(w.d), d: w.d, y: row.w, r: row.r })
    }
  }
  if (!points.L.length && !points.R.length) return null
  const L = points.L.at(-1), R = points.R.at(-1)
  return <div className="training-fields">
    {limbs.map(k => points[k].length > 0 && <div key={k}>
      <b>{k === 'L' ? t('Left') : t('Right')} · {fmtNum(points[k].at(-1).y)} {S.unit} × {points[k].at(-1).r}</b>
      {points[k].length > 1 && <LineChart points={points[k]} h={110} unit={S.unit} ariaLabel={k === 'L' ? t('Left') : t('Right')} />}
    </div>)}
    {L && R && L.d === R.d && <div>{t('Difference')} · {fmtNum(Math.abs(L.y - R.y))} {S.unit} · {t('Reps')} {Math.abs(L.r - R.r)}</div>}
  </div>
}

export function SavePlan({ workout, close, onSaved }) {
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const [draft, setDraft] = useState(() => exactRoutine(workout, workout.name, S.routines))
  const busy = useRef(false)
  const edit = fn => setDraft(prev => { const next = structuredClone(prev); fn(next); return next })
  const save = () => {
    if (busy.current || !draft.name.trim() || !draft.ex.length) return
    busy.current = true
    let id
    try { update(s => { id = saveSessionAsRoutine(s, workout, draft.name, { ...draft, name: draft.name.trim(), folder: cleanFolder(draft.folder) }) }) }
    catch (e) { busy.current = false; throw e }
    close()
    onSaved(id)
  }
  const valid = draft.ex.length && draft.ex.every(cfg => templateRows(cfg.plannedSets).length === cfg.plannedSets.length)
  return <><h3>{t('Save to plan')}</h3>
    <p className="small dim">{t('Create an independent routine from these exercise targets. Your workout history is kept.')}</p>
    <div className="training-fields">
      <label>{t('Name')}<input className="input" maxLength={80} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
      <label>{t('Folder')}<input className="input" list="plan-folders" value={draft.folder || ''} onChange={e => setDraft({ ...draft, folder: e.target.value })} /></label>
      <datalist id="plan-folders">{foldersOf(S.routines).map(f => <option key={f} value={f} />)}</datalist>
    </div>
    {draft.ex.map((cfg, i) => <details className="training-details" key={i} open>
      <summary>{exerciseNameText(exOr(cfg.id))} · {cfg.plannedSets.length}</summary>
      <TemplateEditor cfg={cfg} unit={S.unit} onChange={next => edit(d => {
        if (next.plannedSets.length) d.ex[i] = next
        else d.ex.splice(i, 1)
      })} />
    </details>)}
    {!draft.ex.length && <p>{t('No completed sets')}</p>}
    <Button variant="primary" disabled={!draft.name.trim() || !valid} onClick={save}>{t('Save')}</Button>
  </>
}

export function TemplateEditor({ cfg, unit, onChange }) {
  const patch = (i, k, field, value) => {
    const rows = structuredClone(cfg.plannedSets)
    if (!field) rows.splice(i, 1)
    else (k ? rows[i].sides[k] : rows[i])[field] = value
    if (field && k) {
      rows[i].w = Math.max(rows[i].sides.L.w, rows[i].sides.R.w)
      rows[i].r = rows[i].sides.L.r + rows[i].sides.R.r
    }
    const plannedSets = rows
    const work = plannedSets.filter(r => !isWarmupRow(r))
    const last = work.at(-1)
    const updated = { ...cfg, plannedSets, sets: Math.max(1, work.length) }
    if (last) {
      if (last.w != null) updated.weight = last.w
      if (last.r != null) updated.reps = last.r
      if (last.sides) updated.sideTargets = loadFields({ side: true, sideTargets: last.sides }).sideTargets
    }
    onChange(updated)
  }
  return cfg.plannedSets.map((row, i) => <div key={i} className="training-fields">
    {row.drops?.length > 0 && <small>{row.drops.map(d => fmtNum(d.w) + ' ' + unit + ' × ' + d.r).join(' → ')}</small>}
    <div className="row between"><small>{isWarmupRow(row) ? t('Warm-up') : t('Set')} {i + 1}</small>
      <button type="button" className="chip" onClick={() => patch(i)}>{t('Remove')}</button></div>
    {(row.sides ? limbs : [null]).map(k => {
      const s = k ? row.sides[k] : row
      const labels = { w: unit, r: t('Reps'), sec: t('Seconds'), min: t('Minutes'), speed: t('Speed'), m: t('Distance'), km: 'km', restSec: t('Rest') }
      return <div className="training-side" key={k || 'both'}>{k && <b>{k === 'L' ? t('Left') : t('Right')}</b>}
        {Object.entries(labels).map(([field, label]) => s[field] != null && <label key={field}>{label}
          <input type="number" className="input" min="0" step={field === 'r' ? 1 : 'any'} value={s[field]}
            onChange={e => patch(i, k, field, Math.max(0, +e.target.value))} /></label>)}</div>
    })}
  </div>)
}
