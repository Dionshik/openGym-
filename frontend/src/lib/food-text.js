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

function lookup(part, opts) {
  const clean = part.replace(/["«»]/g, '').replace(/[.!?]+$/, '').trim()
  const weight = clean.match(measure)
  const tokens = words(clean.replace(measure, ' '))
  if (tokens.some(w => ['не', 'без', 'кроме', 'without', 'no'].includes(w))) return null
  let count = 1
  if (/^\d+[.,]\d+/.test(clean) && !weight) return null
  if (counts.has(tokens[0]) || /^\d+$/.test(tokens[0])) {
    count = counts.get(tokens[0]) || Number(tokens[0])
    tokens.shift()
  }
  const name = tokens.filter(w => !size.test(w)).join(' ')
  if (name.length < 2 || count < 1 || count > 50) return null
  const matches = searchFoods(name, opts)
  // Ordinary meal descriptions generally refer to cooked grains and chicken eggs.
  // Never override a personal product or an explicit preparation.
  const typical = /^(рис|гречка|гречку|rice|buckwheat)$/u.test(name) ? /варен|cooked/u
    : /^(яйцо|яйца|яиц|eggs?)$/u.test(name) ? /яйцо варен|boiled/u : null
  let pick = matches[0]
  if (typical && pick?.kind === 'generic') pick = matches.find(x => typical.test(words(x.n).join(' '))) || pick
  // A brand missing from the list can still have a generic equivalent.
  // Show its actual catalogue name so it cannot pass for the exact pack.
  if (!pick && name.split(' ').length === 2) {
    const [main] = name.split(' ')
    if (main.length >= 4) pick = searchFoods(main, opts).find(x => words(x.n).includes(main))
  }
  if (!pick?.per100) return null
  const unit = weight?.[2].toLowerCase()
  if (['мл', 'ml'].includes(unit) && !/(чай|кофе|вода|tea|coffee|water)/iu.test(pick.n)) return null
  const g = weight ? Math.round(Number(weight[1].replace(',', '.')) * (['kg', 'кг'].includes(unit) ? 1000 : 1))
    : count * pick.g
  if (!(g > 0) || g > GRAMS_MAX) return null
  return { n: pick.n, g, ref: pick.ref, per100: pick.per100, src: 'table' }
}

export function localMealDraft(text, options = {}) {
  const rows = [], missed = []
  let meal
  // Mark decimal commas before splitting the list. Avoid regex lookbehind on older iPhones.
  const parts = String(text || '').slice(0, 1600).replace(/(\d),(?=\d)/g, '$1.')
    .split(/[,;+\n]|\s+(?:плюс|и|plus|and)\s+/iu)
  for (const raw of parts) {
    let part = raw.trim()
    const label = part.match(heading)
    if (label) {
      const key = label[1].toLowerCase()
      meal = slots[key] || key
      part = part.slice(label[0].length).trim()
    }
    if (!part) continue
    const row = rows.length < 24 && lookup(part, options)
    if (!row) missed.push(part)
    else rows.push({ ...row, key: rows.length, meal, original: part })
  }
  return { rows, missed }
}
