import { expect, it } from 'vitest'
import { emptyNutrition, addEntry, entryFrom, editEntry, dayTotals, rollUp, loggedDays, mergeNutrition, quickEntry, saveFood } from './nutrition.js'
import { favoriteFoods, recipeValues, waterOn, diaryReport, fitIdeas } from './nutrition-tools.js'
import { searchFoods } from './food-search.js'

const d = '2026-10-10'
const per100 = { k: 150, p: 12, f: 10, c: 3 }

it('uses the cooked yield and keeps the total independent of evaporation', () => {
  const rows = [{ n: 'Eggs', g: 200, per100 }, { n: 'Milk', g: 200, per100: { k: 60, p: 3, f: 3, c: 5 } }]
  const meal = recipeValues(rows, 300)
  expect(meal.total).toEqual({ k: 420, p: 30, f: 26, c: 16 })
  expect(meal.per100).toEqual({ k: 140, p: 10, f: 8.7, c: 5.3 })
  expect(recipeValues(rows, 0)).toBeNull()
  expect(recipeValues(rows, 10)).toBeNull()
  expect(recipeValues([{ ...rows[0], g: NaN }], 300)).toBeNull()
})

it('moves portions without rounding drift and looks up a saved product by UPC or EAN', () => {
  const nut = emptyNutrition()
  const e = entryFrom({ n: 'Eggs', ...per100 }, 3, { d })
  addEntry(nut, e)
  editEntry(nut, e.id, { g: 100, d: '2026-10-09', m: 2 })
  expect(dayTotals(nut, d).n).toBe(0)
  expect(e).toMatchObject({ ...per100, m: 2 })
  const own = [{ id: 'egg', n: 'Eggs', code: '0123456789012', ...per100 }]
  expect(searchFoods('123456789012', { own })[0].ref).toBe('o:egg')
})

it('uses the current recipe in favorites while logged portions retain the original nutrition', () => {
  const nut = emptyNutrition()
  const dish = saveFood(nut, { id: 'a', n: 'Eggs', ...per100, recipe: { ingredients: [{ n: 'Egg', g: 100, per100 }], yieldG: 100 } })
  addEntry(nut, entryFrom(dish, 100, { d }))
  nut.favorites.push({ id: 'o:a', t: 1, item: { n: 'Eggs' } })
  saveFood(nut, { ...dish, k: 200 })
  expect(favoriteFoods(nut)[0].per100.k).toBe(200)
  expect(dayTotals(nut, d).k).toBe(150)
  expect(favoriteFoods(mergeNutrition(nut, { favorites: [{ id: 'o:a', t: 2, x: true }] }))).toEqual([])
})

it('merges offline water events and removals, folds totals only once and keeps them out of calorie averages', () => {
  const a = emptyNutrition(), b = emptyNutrition()
  const glass = { d, ml: 250, t: 1, id: 'a' }
  a.drinks.push(glass, { ...glass, id: 'b' })
  b.drinks.push({ ...glass, x: true, t: 2 }, { ...glass, id: 'c', ml: 500 })
  b.waterGoal = { ml: 2100, t: 3 }
  const both = mergeNutrition(a, b)
  expect(waterOn(both, d)).toBe(750)
  expect(both.waterGoal.ml).toBe(2100)
  const folded = rollUp(both, '2027-03-01')
  expect(folded.drinks).toHaveLength(0)
  expect(waterOn(mergeNutrition(folded, a), d)).toBe(750)
  expect(waterOn(mergeNutrition(rollUp(emptyNutrition(), '2027-03-01'), a), d)).toBe(500)
  expect(loggedDays(folded)).toEqual([])
})

it('reports only recorded days in range, keeping workout and rest averages separate', () => {
  const nut = emptyNutrition()
  for (const [day, k] of [[d, 1700], ['2026-10-04', 1900], ['2026-10-03', 800]]) addEntry(nut, quickEntry({ k }, { d: day }))
  const stats = diaryReport({ workouts: [{ d }, { d }], bodyweight: [{ d, w: 70 }] }, nut, d, 7, 2000)
  expect(stats).toMatchObject({ averages: { k: 1800 }, training: 1700, rest: 1900, percent: 90, weights: [{ d, w: 70 }] })
})

it('resizes an oversized suggestion, recomputes energy and hides an outdated reason', () => {
  const ideas = [{ why: '300 kcal', k: 300, items: [{ n: 'Eggs', g: 200, per100 }] }]
  const [fit] = fitIdeas(ideas, { k: 151, p: 12, f: 10, c: 3 })
  expect(fit).toMatchObject({ ...per100, why: '', items: [{ g: 100 }] })
  expect(fitIdeas(ideas, { k: 0 })).toEqual([])
})
