import { allExercises } from './exercises.ts'
import { codeMatches } from './exercise-codes.js'
import { dateFromText, setsFromText, readSet, unitFromText } from '../../../api/coach/core/logtext-parse.js'

const sidePrefix = /^(л(?:евая)?|l(?:eft)?|п(?:равая)?|r(?:ight)?)\s*[:=]?\s+(?=\d)/iu
const paired = /(?:на\s+(?:сторону|руку|рычаг)|per\s+(?:side|arm|lever))/iu
const counter = /(?:противовес(?:ом)?|counterweight|assistance)/iu
const parseRows = s => setsFromText(s).map(readSet).filter(Boolean)

export function detailedLines(text, today) {
  const lines = String(text).split(/[\n;]+/).map(x => x.trim()).filter(Boolean)
  const date = dateFromText(lines[0] || '', today)
  if (date?.whole) lines.shift()
  else if (date?.firstRest) lines[0] = date.firstRest
  const groups = []
  for (const line of lines) {
    const prefix = sidePrefix.exec(line)
    if (prefix && groups.length) {
      const row = groups.at(-1)
      const key = /^[лl]/iu.test(prefix[1]) ? 'L' : 'R'
      row.limbs ||= { L: [], R: [] }
      row.limbs[key].push(...parseRows(line.slice(prefix[0].length)))
      row.loadMode = 'alternating'
      continue
    }
    const assisted = counter.test(line)
    const pair = paired.test(line)
    const cleaned = line.replace(counter, ' ').replace(paired, ' ').replace(/\s+по\s+(?=\d)/iu, ' ').replace(/кг/giu, 'kg').trim()
    const parts = /^(.+?)\s+(\d.*)$/u.exec(cleaned)
    const name = (parts?.[1] || cleaned).replace(/[:,-]+$/, '').trim()
    const sets = parts ? parseRows(parts[2]) : []
    groups.push({ line, cleaned, name, sets, ...(assisted ? { assisted: true } : {}),
      ...(pair ? { loadMode: 'paired', dbLoad: /(?:суммарно|total)/iu.test(line) ? 'total' : 'each' } : {}) })
  }
  for (const row of groups) if (row.limbs) {
    const { L, R } = row.limbs
    row.sets = Array.from({ length: Math.max(L.length, R.length) }, (_, i) => ({
      reps: (L[i]?.reps || 0) + (R[i]?.reps || 0),
      weight: Math.max(L[i]?.weight || 0, R[i]?.weight || 0),
      sides: { L: L[i] || null, R: R[i] || null }
    }))
  }
  return { date: date?.iso, groups }
}

// Resolve explicit ids and aliases before any model call. Unknown free text stays together
// so a model can still read dates, durations and several exercises on a single line.
export async function readWithCodes(S, text, today, ask) {
  const { groups, date } = detailedLines(text, today)
  const list = allExercises(S)
  const local = groups.map(g => {
    const hits = codeMatches(list, g.name, S.exAliases)
    if (!hits.length && !g.name.startsWith('#')) return null
    return { ...g, said: g.name, names: [], matches: hits.map(e => ({ id: e.id, score: 1 })),
      explicit: true, exact: hits.length === 1 }
  })
  const remote = groups.filter((_, i) => !local[i])
  const special = groups.some(g => g.loadMode || g.assisted)
  if (!special && !local.some(Boolean)) return ask(text)
  const input = remote.map(g => g.limbs ? g.name : g.cleaned)
  const result = input.length ? await ask(input.join('\n')) : {}
  const answers = [...(result.items || [])]
  const aligned = answers.length === remote.length
  const items = local.map((hit, i) => {
    if (hit) return hit
    const g = groups[i]
    const at = answers.findIndex(a => a.said?.toLowerCase().trim() === g.name.toLowerCase())
    const answer = (at >= 0 ? answers.splice(at, 1)[0] : aligned ? answers.shift() : null)
      || { said: g.name, matches: [], names: [g.name], sets: g.sets, create: { name: g.name } }
    if (!g.loadMode && !g.assisted) return answer
    return { ...answer, said: g.name, loadMode: g.loadMode, dbLoad: g.dbLoad, assisted: g.assisted,
      sets: g.sets.length ? g.sets : answer.sets }
  })
  return { ...result, date: date || result.date, unit: unitFromText(text) || result.unit, items: [...items, ...answers] }
}
