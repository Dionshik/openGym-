import { hasCompletedWork, isSideSet, isWarmupRow, syncSideAggregate } from './workout-model.ts'

export const limbs = ['L', 'R']
export const loadModeOf = cfg => cfg?.loadMode === 'paired' ? 'paired' : cfg?.side || cfg?.loadMode === 'alternating' ? 'alternating' : 'regular'

export function loadFields(cfg) {
  const fields = {}
  if (typeof cfg?.assisted === 'boolean') fields.assisted = cfg.assisted
  if (['regular', 'alternating', 'paired'].includes(cfg?.loadMode)) fields.loadMode = cfg.loadMode
  if (fields.loadMode === 'paired') fields.dbLoad = cfg.dbLoad === 'total' ? 'total' : 'each'
  if (fields.loadMode === 'alternating' || (cfg?.side && !fields.loadMode)) {
    fields.side = true
    if (limbs.every(k => validSide(cfg.sideTargets?.[k]))) {
      fields.sideTargets = Object.fromEntries(limbs.map(k => [k, sideTarget(cfg.sideTargets[k])]))
    }
  }
  return fields
}
const validSide = side => Number.isFinite(side?.w) && side.w >= 0 && side.w <= 10000 &&
  Number.isInteger(side.r) && side.r > 0 && side.r <= 1000
const sideTarget = side => ({ w: side.w, r: side.r })

export function namedVariant(ex) {
  const result = {}
  if (typeof ex?.parentId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(ex.parentId) && ex.parentId !== ex.id) result.parentId = ex.parentId
  const fields = ['grip', 'width', 'position', 'angle'].flatMap(key => {
    const v = ex?.variant?.[key]
    return typeof v === 'string' && v.trim() ? [[key, v.trim().slice(0, 60)]] : []
  })
  if (fields.length) result.variant = Object.fromEntries(fields)
  return result
}

// Template rows contain prescriptions only. Never copy completion, effort, sensor data or media.
function cleanRow(row) {
  if (!row || typeof row !== 'object') return null
  const out = { done: false }
  for (const k of ['w', 'r', 'm', 'km', 'min', 'sec', 'speed', 'incline', 'level', 'restSec', 'repHold']) {
    if (Number.isFinite(row[k]) && row[k] >= (k === 'incline' ? -100 : 0) && row[k] <= 100000) out[k] = row[k]
  }
  if (!(out.r || out.m || out.min || out.sec)) return null
  if (out.r && (!Number.isInteger(out.r) || out.r > 2000)) return null
  if (isWarmupRow(row)) Object.assign(out, { phase: 'warmup', warmup: true })
  if (limbs.includes(row.side)) out.side = row.side
  if (['dropset', 'restpause', 'failure'].includes(row.type)) out.type = row.type
  for (const k of ['failure', 'act', 'cluster']) if (row[k] === true) out[k] = true
  if (Array.isArray(row.drops)) out.drops = row.drops.filter(validSide).slice(0, 40).map(sideTarget)
  if (Array.isArray(row.clusters)) out.clusters = row.clusters.slice(0, 40).filter(c => c?.r > 0 && c.r <= 1000)
    .map(c => ({ r: Number(c.r), restSec: Math.min(3600, Math.max(0, Number(c.restSec) || 0)) }))
  if (Array.isArray(row.bands)) out.bands = row.bands.filter(k => typeof k === 'string').slice(0, 20)
  return out
}

export function templateRows(rows, completedOnly = false) {
  if (!Array.isArray(rows)) return []
  return rows.flatMap(row => {
    if (!row || (completedOnly && !hasCompletedWork(row))) return []
    if (!isSideSet(row)) return cleanRow(row) || []
    const sides = {}
    for (const k of limbs) {
      const side = row.sides[k]
      sides[k] = (!completedOnly || side.done) && cleanRow(side) || { w: 0, r: 0, done: false }
    }
    if (!sides.L.r && !sides.R.r) return []
    return syncSideAggregate({ ...cleanRow(row), sides })
  })
}

export function applySideGoals(rows, goals) {
  if (!goals) return rows
  return rows.map(row => {
    if (!isSideSet(row) || isWarmupRow(row)) return row
    const sides = { ...row.sides }
    for (const k of limbs) if (!sides[k].done) sides[k] = { ...sides[k], ...sideTarget(goals[k]) }
    return syncSideAggregate({ ...row, sides })
  })
}

export function bothReached(row, cfg) {
  if (!isSideSet(row)) return !cfg?.sideTargets
  return limbs.every(k => {
    const side = row.sides[k]
    const goal = cfg?.sideTargets?.[k]
    if (!goal) return side.done && side.r >= (cfg?.reps || 0) / 2
    return side.done && side.r >= goal.r && (cfg.assisted ? side.w <= goal.w : side.w >= goal.w)
  })
}

export function nextSides(cfg, last, plan) {
  const goals = loadFields(cfg).sideTargets
  if (!goals) return null
  const previous = loadFields(last?.target).sideTargets
  if (!previous || !last.sets?.length || ['off', 'first', 'reset'].includes(plan.kind)) return goals
  if (last.planned?.weight != null && cfg.weight !== last.planned.weight) return goals
  const row = last.sets.at(-1)
  if (!isSideSet(row)) return goals
  const passed = last.sets.length >= (last.target.sets || 1) && last.sets.every(s => bothReached(s, last.target))
  if (!passed) return previous
  const delta = Number.isFinite(plan.weight) ? plan.weight - row.w : 0
  return Object.fromEntries(limbs.map(k => [k, { w: Math.max(0, row.sides[k].w + delta), r: goals[k].r }]))
}
