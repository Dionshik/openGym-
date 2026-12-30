import { words, barcodeOf } from './food-search.js'
import { fragments, lookup } from './food-text.js'
import { per100 } from './nutrition-tools.js'
import { GRAMS_MAX } from './nutrition.js'

const normal = value => words(String(value || '').replace(/(\d)[.,](?=\d)/g, '$1d')).sort().join(' ')
const canonical = code => barcodeOf(code)?.padStart(14, '0')
const queryOf = part => part.portion?.name || part.original

// Require an unambiguous exact match, including any brand and variant.
// A fuzzy hit can suggest a product in search but must never override a label.
export function exactProduct(query, products) {
  const code = canonical(query)
  const q = normal(query)
  if (!q) return null
  const hits = products.filter(f => {
    if (!f?.n || f.x) return false
    if (code) return canonical(f.code) === code
    if (f.query && normal(f.query) === q) return true
    if (!f.brand || words(f.brand).every(w => words(f.n).includes(w))) return normal(f.n) === q
    return normal(f.n + ' ' + f.brand) === q
  })
  return hits.length === 1 ? hits[0] : null
}

export function portionRow(part, food) {
  const p = part.portion
  const g = p?.explicit ? p.grams : (p?.count || 1) * (food.sv || 100)
  if (!(g > 0) || g > GRAMS_MAX) return null
  const display = food.brand && !normal(food.n).includes(normal(food.brand)) ? food.n + ' · ' + food.brand : food.n
  return { n: display, per100: per100(food), g, meal: part.meal, original: part.original,
    src: food.src || 'own', ref: food.id ? 'o:' + food.id : null, product: food }
}

export function savedMeal(text, own) {
  const parts = fragments(text)
  if (!parts.length || parts.length > 24) return null
  const rows = []
  for (const part of parts) {
    const food = exactProduct(queryOf(part), own)
    const row = food && portionRow(part, food)
    if (!row) return null
    rows.push({ ...row, key: rows.length })
  }
  return rows
}

// Resolve a list serially: the server permits one food job per person.
// Only an explicit search invokes the network. A repeated name in this
// request shares its lookup but still produces a separate weighed entry.
export async function searchProducts(text, { own, generic, lang, off, gemini, sources, signal, progress, single = false }) {
  const parts = single ? [{ original: text, portion: { name: text, count: 1 } }] : fragments(text)
  const rows = [], pending = [], memo = new Map()
  let issue = null
  const check = () => { if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' }) }
  for (const [id, part] of parts.entries()) {
    check()
    const query = queryOf(part)
    const code = barcodeOf(query)
    const key = normal(query)
    const saved = exactProduct(query, own)
    const local = !saved && !code && lookup(part.portion, { generic, lang })
    let food = saved || memo.get(key)
    if (!food && !memo.has(key) && memo.size < 6 && query.length >= 2 && query.length <= 120) {
      progress?.(query)
      if (off && query.length <= 60) {
        try {
          const hits = await off(query, code)
          const match = exactProduct(query, hits)
          if (match && !match.partial) food = { ...match, query, src: 'off', confidence: 'exact' }
        } catch { /* OFF misses, timeouts and throttling can all fall through. */ }
      }
      check()
      if (!food && gemini && (sources || !local) && !['quota', 'cap', 'auth', 'off'].includes(issue?.code)) {
        try {
          const result = await gemini(query)
          check()
          if (result.searchFailed) issue = { code: 'search' }
          const found = result.food
          if (found && (!code || found.src === 'web') && (found.src === 'web' || !local)) food = { ...found, confidence: found.src === 'web' ? 'review' : 'approx', query, ...(code ? { code } : {}) }
        } catch (e) {
          if (e.code === 'cancelled') throw e
          issue = e
        }
      }
      memo.set(key, food || null)
    }
    check()
    const row = food ? portionRow(part, food) : local && { ...local, original: part.original, meal: part.meal,
      product: { n: local.n, ...local.per100, sv: generic.find(f => 'g:' + f[0] === local.ref)?.[8] || 100, confidence: 'approx', src: 'table', query } }
    if (row && rows.length < 24) rows.push({ ...row, key: rows.length })
    else pending.push({ id, original: part.original, query, meal: part.meal, grams: part.portion?.explicit ? part.portion.grams : null })
  }
  return { rows, pending, issue }
}

// One user-supplied label, in kcal/protein/fat/carbs order per 100 g.
// Reject ambiguous rows (package size, kJ, multiple servings) instead of
// silently picking the first four numbers from a paragraph.
export function labelNumbers(text) {
  const raw = String(text || '').toLowerCase().trim().replace(/^кбжу\s*:?\s*/u, '')
  const labels = raw.match(/(?:белки|жиры|углеводы|protein|fat|carbs|[бжуpfc])(?!\p{L})/gu)
  if (labels && !['бжу', 'pfc'].includes(labels.map(word => word[0]).join(''))) return null
  const clean = raw
    .replace(/(?:на|per)\s*100\s*(?:г|g)(?!\p{L})/gu, ' ')
    .replace(/(?:ккал|kcal|белки|жиры|углеводы|protein|fat|carbs|[бжуpfcгg])(?=\s|[:=;,.\/]|$)/gu, ' ')
    .replace(/(\d),(?=\d)/g, '$1.')
  const parts = clean.split(/[\s;/,:=|·]+/).filter(Boolean)
  if (parts.length !== 4 || !parts.every(v => /^\d+(?:\.\d+)?$/.test(v))) return null
  const [k, p, f, c] = parts.map(Number)
  if (k > 900 || p + f + c > 100) return null
  return { k: Math.round(k), p, f, c }
}
