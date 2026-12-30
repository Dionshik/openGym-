// A last resort for a short grocery-style list when the provider fails.
// Everything is a suggestion. Show the matched product and keep unknown fragments visible.
import { searchFoods, words } from './food-search.js'
import { GRAMS_MAX } from './nutrition.js'

const counts = new Map([
  ['один', 1], ['одна', 1], ['одно', 1], ['пара', 2], ['пару', 2],
  ['два', 2], ['две', 2], ['три', 3], ['четыре', 4], ['пять', 5],
  ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5]
])
const size = /^(?:небольш|маленьк|больш|средн)\p{L}*$|^(?:small|medium|large|штук[аи]?|шт|pieces?)$/u
const measure = /(?:^|\s)(\d+(?:[.,]\d+)?)\s*(кг|грамм(?:ов|а)?|гр|г|kg|g|мл|ml)(?=\s|$)/iu
const heading = /^(завтрак|обед|ужин|перекус|breakfast|lunch|dinner|snack)(?:\s*:\s*|\s+|$)/iu
const slots = { завтрак: 'breakfast', обед: 'lunch', ужин: 'dinner', перекус: 'snack' }

function parsePortion(part) {
  const clean = part.replace(/[()]/g, ' ').trim().replace(/["«»]/g, '').replace(/[.!?]+$/, '').trim()
  const weight = clean.match(measure)
  const tokens = clean.replace(measure, ' ').toLowerCase().match(/\d+[.,]\d+%?|[\p{L}\p{N}%]+/gu) || []
  if (tokens.some(w => ['не', 'кроме', 'no'].includes(w))) return null
  let count = 1
  if (/^\d+[.,]\d+(?:\s|$)/.test(clean) && !weight) return null
  if (counts.has(tokens[0]) || /^\d+$/.test(tokens[0])) {
    count = counts.get(tokens[0]) || Number(tokens[0])
    tokens.shift()
  }
  const name = tokens.filter(w => !size.test(w)).join(' ')
  if (name.length < 2 || count < 1 || count > 50) return null
  const unit = weight?.[2].toLowerCase()
  const grams = weight ? Math.round(Number(weight[1].replace(',', '.')) * (['kg', 'кг'].includes(unit) ? 1000 : 1)) : null
  const explicit = grams > 0 && grams <= GRAMS_MAX && !['мл', 'ml'].includes(unit) && !measure.test(clean.replace(measure, ' ')) && count === 1
  return { name, count, unit, grams, explicit }
}

export function lookup(portion, opts) {
  if (!portion || words(portion.name).some(w => ['без', 'without'].includes(w))) return null
  const { name, count, unit, grams } = portion
  const matches = searchFoods(name, opts)
  // Ordinary meal descriptions generally refer to cooked grains and chicken eggs.
  // Never override a personal product or an explicit preparation.
  const typical = /^(рис|гречка|гречку|rice|buckwheat)$/u.test(name) ? /варен|cooked/u
    : /^(яйцо|яйца|яиц|eggs?)$/u.test(name) ? /яйцо варен|boiled/u : null
  let pick = matches[0]
  if (typical && pick?.kind === 'generic') pick = matches.find(x => typical.test(words(x.n).join(' '))) || pick
  // The head of a dish may match even when a brand or condiment is absent.
  // Show the actual reference name and keep the original description beside it.
  if (!pick) {
    const [main] = words(name)
    if (main?.length >= 4) {
      const byDish = searchFoods(main, opts).filter(x => words(x.n)[0] === main)
      if (byDish.length === 1 || name.split(' ').length === 2) pick = byDish[0]
    }
  }
  if (!pick?.per100) return null
  if (['мл', 'ml'].includes(unit) && !/(чай|кофе|вода|tea|coffee|water)/iu.test(pick.n)) return null
  const g = grams ?? count * pick.g
  if (!(g > 0) || g > GRAMS_MAX) return null
  return { n: pick.n, g, ref: pick.ref, per100: pick.per100, src: 'table' }
}

export function fragments(text) {
  const list = []
  let meal
  // Mark decimal commas before splitting the list. Avoid regex lookbehind on older iPhones.
  const parts = String(text || '').slice(0, 1600).replace(/(\d),(?=\d)/g, '$1.')
    .split(/[,;+\n]|\s+(?:плюс|plus)\s+/iu)
    .flatMap(segment => {
      const chunks = []
      for (const piece of segment.split(/\s+(?:и|and)\s+/iu)) {
        const last = chunks.at(-1)
        // Keep coordinated fillings inside a dish: "с курицей и соусом".
        if (last && /(?:^|\s)с(?:о)?\s/iu.test(last) &&
            /^\p{L}+(?:ом|ем|ой|ей|ью|ами|ями)(?:\s|$)/iu.test(piece) && !measure.test(piece)) {
          chunks[chunks.length - 1] += ' и ' + piece
        } else chunks.push(piece)
      }
      return chunks
    })
  for (const raw of parts) {
    let part = raw.trim()
    const label = part.match(heading)
    if (label) {
      const key = label[1].toLowerCase()
      meal = slots[key] || key
      part = part.slice(label[0].length).trim()
    }
    if (!part) continue
    list.push({ original: part, meal, portion: parsePortion(part) })
  }
  return list
}

export function localMealDraft(text, options = {}) {
  const rows = [], missed = []
  for (const { original, meal, portion } of fragments(text)) {
    const row = rows.length < 24 && lookup(portion, options)
    if (!row) missed.push(original)
    else rows.push({ ...row, key: rows.length, meal, original })
  }
  return { rows, missed }
}

// The model can return valid JSON and still omit an item. Reconcile one row
// per fragment. A possible omission never contributes calories until confirmed.
const foodWords = s => words(s).filter(w => w.length >= 2 && /\p{L}/u.test(w) && !counts.has(w) && !size.test(w))
function same(a, b) {
  if (a === b) return true
  const prefix = Math.min(a.length, b.length) - 2
  return prefix >= 3 && a.slice(0, Math.max(4, prefix)) === b.slice(0, Math.max(4, prefix))
}

export function reconcileMeal(text, rows, options = {}) {
  const parts = fragments(text)
  if (!parts.length) return { rows, pending: [] }
  const result = rows.slice()
  const names = rows.map(r => ({ meal: r.meal, quote: words(r.quote).join(' '), tokens: foodWords(r.n) }))
  const edges = []
  parts.forEach(({ original, meal, portion }, i) => {
    const tokens = foodWords(portion?.name || original)
    const raw = words(original).join(' ')
    names.forEach((row, j) => {
      if (meal && row.meal && meal !== row.meal) return
      const exact = row.quote && row.quote === raw
      const hits = tokens.filter(w => row.tokens.some(t => same(w, t))).length
      if (exact || hits) edges.push({ i, j, score: (exact ? 100 : 0) + hits / Math.max(tokens.length, row.tokens.length, 1) })
    })
  })
  // Reserve exact quotes before weaker name matches, even for repeated foods.
  const covered = new Set(), used = new Set()
  for (const { i, j } of edges.sort((a, b) => b.score - a.score)) {
    if (covered.has(i) || used.has(j)) continue
    covered.add(i)
    used.add(j)
    const { portion, original, meal } = parts[i]
    // A stated weight refers to a whole dish. Do not copy it onto a single
    // ingredient if the model split that dish into multiple rows.
    const updateWeight = portion?.explicit && rows.length <= parts.length &&
      !/\d+\s*[xх×*]/iu.test(original)
    result[j] = { ...rows[j], original, ...(meal ? { meal } : {}), ...(updateWeight ? { g: portion.grams } : {}) }
  }
  const pending = parts.flatMap(({ original, meal, portion }, i) => {
    if (covered.has(i) || !foodWords(original).length || parts.length < 2) return []
    const pick = i < 24 ? lookup(portion, options) : null
    return [{ id: i, original, meal, query: portion?.name || original,
      grams: portion?.explicit ? portion.grams : null, pick: pick && { ...pick, original, meal } }]
  })
  return { rows: result, pending }
}
