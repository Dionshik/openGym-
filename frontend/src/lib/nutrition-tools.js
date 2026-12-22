import { dayBefore, loggedDays, myFoods, scale } from './nutrition.js'

export const per100 = ({ k, p, f, c }) => ({ k, p, f, c })
export const ownPick = food => ({
  key: 'o:' + food.id, ref: 'o:' + food.id, kind: 'own', n: food.n, sub: food.brand || '',
  per100: per100(food), g: food.sv || 100
})

// A favorite survives the recent-food window. Prefer the current recipe over its snapshot.
export function favoriteFoods(nut) {
  const own = new Map(myFoods(nut).map(f => ['o:' + f.id, ownPick(f)]))
  return nut.favorites.filter(f => !f.x && f.item?.n)
    .map(f => f.id.startsWith('o:') ? own.get(f.id) : f.item).filter(Boolean)
}

// Ingredient values are snapshots. A later change to a source product or recipe
// must not silently change the nutritional values of an already saved dish.
export function recipeValues(ingredients, cooked) {
  if (!ingredients.length || !(cooked > 0) || !Number.isFinite(cooked)) return null
  const total = { k: 0, p: 0, f: 0, c: 0 }
  for (const row of ingredients) {
    if (!row?.n || !(row.g > 0) || !Number.isFinite(row.g)) return null
    for (const key of Object.keys(total)) {
      const value = row.per100?.[key]
      if (!Number.isFinite(value) || value < 0) return null
      total[key] += value * row.g / 100
    }
  }
  if (total.p + total.f + total.c > cooked * 1.001 || total.k > cooked * 9) return null
  const result = {}
  for (const key of Object.keys(total)) {
    const precision = key === 'k' ? 1 : 10
    result[key] = Math.round(total[key] * 100 * precision / cooked) / precision
    total[key] = Math.round(total[key] * precision) / precision
  }
  return { total, per100: result }
}

export function waterOn(nut, d) {
  return nut.drinks.reduce((sum, item) => item.d === d && !item.x ? sum + item.ml : sum, nut.days[d]?.ml || 0)
}

export function diaryReport(S, nut, end, range, target) {
  const since = dayBefore(end, range - 1)
  const inside = d => d >= since && d <= end
  const days = loggedDays(nut).filter(r => inside(r.d))
  const training = new Set((S.workouts || []).map(w => w.d))
  const water = new Map()
  for (const [d, row] of Object.entries(nut.days)) if (inside(d) && row.ml) water.set(d, row.ml)
  for (const row of nut.drinks) if (!row.x && inside(row.d)) water.set(row.d, (water.get(row.d) || 0) + row.ml)
  const average = (rows, key) => rows.length ? Math.round(rows.reduce((sum, day) => sum + day[key], 0) / rows.length) : null
  const averages = {}
  for (const key of ['k', 'p', 'f', 'c']) averages[key] = average(days, key)
  return {
    days, averages, water: [...water].map(([d, ml]) => ({ d, ml })).sort((a, b) => a.d.localeCompare(b.d)),
    weights: (S.bodyweight || []).filter(r => inside(r.d) && r.w > 0).sort((a, b) => a.d.localeCompare(b.d)),
    training: average(days.filter(r => training.has(r.d)), 'k'),
    rest: average(days.filter(r => !training.has(r.d)), 'k'),
    percent: days.length && target > 0 ? Math.round(100 * averages.k / target) : null
  }
}

// Recheck AI weights against actual product values. Reduce all portions by the
// same factor if the model overshoots, then rank by the macros still available.
export function fitIdeas(ideas, left) {
  if (!(left?.k > 0)) return []
  return ideas.flatMap(idea => {
    if (!(idea.k > 0) || !idea.items.length) return []
    const ratio = idea.k > left.k ? Math.max(0, left.k - idea.items.length) / idea.k : 1
    const sum = { k: 0, p: 0, f: 0, c: 0 }
    const items = idea.items.map(row => {
      const g = Math.floor(row.g * ratio)
      const next = { ...row, g, ...scale(row.per100, g) }
      for (const key of Object.keys(sum)) sum[key] += next[key]
      return next
    })
    if (!sum.k || sum.k > left.k || items.some(x => !x.g)) return []
    for (const key of ['p', 'f', 'c']) sum[key] = Math.round(sum[key] * 10) / 10
    const score = ['p', 'f', 'c'].reduce((s, key) => {
      const budget = Math.max(0, left[key] || 0)
      return s + Math.abs(sum[key] - budget * sum.k / left.k) / Math.max(10, budget)
    }, 0)
    return [{ ...idea, items, ...sum, score, why: ratio < 1 ? '' : idea.why }]
  }).sort((a, b) => a.score - b.score)
}
