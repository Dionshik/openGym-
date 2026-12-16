import { exerciseAliases } from './exercise-aliases.js'

// The code depends only on the id. Never resolve a hash collision by order of insertion.
export function exerciseCode(id) {
  const value = String(id)
  if (/^\d+$/.test(value)) return '#' + value
  let hash = 2166136261
  for (const ch of value) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619)
  return '#X' + (hash >>> 0).toString(36).toUpperCase().padStart(7, '0')
}

export function codeMatches(list, raw, aliases) {
  const key = String(raw || '').trim().toUpperCase()
  if (!key) return []
  const byCode = key.startsWith('#')
  return list.filter(e => byCode ? exerciseCode(e.id) === key :
    exerciseAliases(e, aliases).some(a => a.toUpperCase() === key))
}
