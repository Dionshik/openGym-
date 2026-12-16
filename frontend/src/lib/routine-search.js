import { exOr, normalizeStr } from './exercises.ts'
import { exerciseNameSearchText } from './i18n-core.ts'
import { exerciseAliases } from './exercise-aliases.js'
import { exerciseCode } from './exercise-codes.js'

// Match the programme and its contents together, so "Monday bench" finds a bench
// press inside Monday. No index survives an account switch or a change of language.
export function findRoutines(routines, query, aliases = {}) {
  const tokens = normalizeStr(query).trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return routines
  return routines.filter(r => {
    const words = [r.name, r.folder]
    for (const { id } of r.ex) {
      const ex = exOr(id)
      words.push(exerciseCode(id), exerciseNameSearchText(ex), ...exerciseAliases(ex, aliases))
    }
    const text = normalizeStr(words.join(' '))
    return tokens.every(token => text.includes(token))
  })
}
