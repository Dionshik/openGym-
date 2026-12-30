import { it, expect, vi } from 'vitest'
import { FOODS } from './foods-data.js'
import { exactProduct, savedMeal, searchProducts, labelNumbers } from './product-lookup.js'
import { saveFood, emptyNutrition, mergeNutrition, archiveFood } from './nutrition.js'
import { searchFoods } from './food-search.js'

const yogurt = { n: 'Йогурт', brand: 'Чудо', code: '0123456789012', k: 92, f: 4, p: 4, c: 10, sv: 125 }
const opts = { generic: FOODS, own: [], lang: 'ru', sources: true }
const web = { n: 'Ореховый протеин', k: 375, p: 80, f: 3, c: 7, sv: 30, link: 'https://dairy.example.org/protein', src: 'web' }

it('accepts a unique name or matching UPC and never guesses a brand, flavour or concentration', () => {
  expect(exactProduct('чудо ЙОГУРТ', [yogurt])).toBe(yogurt)
  expect(exactProduct('123456789012', [yogurt])).toBe(yogurt)
  expect(exactProduct('йогурт', [yogurt])).toBeNull()
  expect(exactProduct('йогурт чудо', [yogurt, yogurt])).toBeNull()
  expect(exactProduct('молоко 1,5%', [{ n: 'молоко 5,1%' }])).toBeNull()
})

it('tries saved, OFF, cited label, generic table, then estimates without a second request for a repeated food', async () => {
  const off = vi.fn(async q => q === 'йогурт чудо' ? [yogurt] : [])
  const gemini = vi.fn(async q => ({ food: q === 'протеин ореховый' ? web : { ...yogurt, src: 'estimate' } }))
  const text = 'гречка, йогурт чудо 110 г, протеин ореховый 45 г, чай, супчик специальный ХХХ, протеин ореховый 20 г'
  const own = [{ id: 'my', n: 'Гречка', k: 99, p: 3, f: 1, c: 20, sv: 310 }]
  const { rows } = await searchProducts(text, { ...opts, own, off, gemini })
  expect(rows.map(r => [r.src, r.g])).toEqual([['own',310],['off',110],['web',45],['table',250],['estimate',125],['web',20]])
  expect(off).toHaveBeenCalledTimes(4)
  expect(gemini).toHaveBeenCalledTimes(3)
  expect(rows[1].product.confidence).toBe('exact')
  expect(rows[2].product.link).toBe(web.link)
  expect(rows[4].product.confidence).toBe('approx')
})

it('persists links, deduplicates, finds aliases and reuses a saved product with a new serving without any network', async () => {
  const nut = emptyNutrition()
  const card = { ...web, query: 'батончик тест', confidence: 'review' }
  const a = saveFood(nut, card)
  saveFood(nut, card)
  expect(nut.foods).toHaveLength(1)
  const synced = mergeNutrition(emptyNutrition(), nut)
  const own = synced.foods
  expect(own[0]).toMatchObject({ link: web.link, confidence: 'review' })
  expect(searchFoods('батончик тест', { own })[0].ref).toBe('o:' + a.id)
  const gemini = vi.fn(), off = vi.fn()
  const text = 'Батончик тест 25 г'
  const { rows } = await searchProducts(text, { ...opts, own, off, gemini })
  expect(rows[0].g).toBe(25)
  expect(savedMeal(text, own)[0].g).toBe(25)
  expect(gemini).not.toHaveBeenCalled()
  expect(off).not.toHaveBeenCalled()
  archiveFood(synced, a.id)
  expect(savedMeal(text, own)).toBeNull()
  expect(saveFood(nut, { ...web, link: 'javascript:alert(1)' }).link).toBeUndefined()
})

it('falls back after an outage, reports unknown products and stops calling after a quota refusal', async () => {
  const gemini = vi.fn(async () => { throw Object.assign(new Error(), { code: 'quota' }) })
  const off = vi.fn(async () => { throw new Error('offline') })
  const r = await searchProducts('чай, абракадабра, чай', { ...opts, off, gemini })
  expect(r.rows).toHaveLength(2)
  expect(r.pending[0].query).toBe('абракадабра')
  expect(r.issue.code).toBe('quota')
  expect(gemini).toHaveBeenCalledTimes(1)
})

it('never sends a second lookup after cancellation or an estimate for a barcode', async () => {
  const ctl = new AbortController()
  const gemini = vi.fn(async () => ({ food: { ...web, src: 'estimate' } }))
  await expect(searchProducts('чай', { ...opts, gemini, signal: ctl.signal, off: async () => { ctl.abort(); return [] } })).rejects.toMatchObject({ code: 'cancelled' })
  expect(gemini).not.toHaveBeenCalled()
  const r = await searchProducts('0123456789012', { ...opts, single: true, gemini })
  expect(r.rows).toHaveLength(0)
})

it('accepts a single per-100 g label in the displayed order and handles decimal commas', () => {
  const values = { k: 92, p: 4.5, f: 4, c: 10 }
  expect(labelNumbers('92 / 4,5 / 4 / 10')).toEqual(values)
  expect(labelNumbers('На 100 г: 92 ккал, белки 4,5 г, жиры 4 г, углеводы 10 г')).toEqual(values)
  expect(labelNumbers('КБЖУ 92 4.5 4 10')).toEqual(values)
  expect(labelNumbers('92 kcal protein 4.5 g fat 4 g carbs 10 g')).toEqual(values)
  expect(labelNumbers('0 0 0 0')).toEqual({ k: 0, p: 0, f: 0, c: 0 })
  for (const bad of ['92 4 10', '92 4 4 10 150', '92 -1 4 10', '1000 0 0 0', '125 75 40 20', '92 ккал Ж 4 Б 4 У 10']) {
    expect(labelNumbers(bad)).toBeNull()
  }
})
