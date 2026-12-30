import { expect, it } from 'vitest'
import { FOODS } from './foods-data.js'
import { localMealDraft, reconcileMeal } from './food-text.js'

const parse = (text, own = []) => localMealDraft(text, { generic: FOODS, own, lang: 'ru' })
const sentence = 'йогурт чудо, чай плюс две небольшие зефирки'

it('separates three foods, preserves the brand as input and counts the two servings', () => {
  const { rows, missed } = parse(sentence)
  expect(missed).toEqual([])
  expect(rows).toHaveLength(3)
  expect(rows[0]).toMatchObject({ original: 'йогурт чудо', n: 'Йогурт фруктовый', g: 150 })
  expect(rows[1]).toMatchObject({ n: 'Чай чёрный', g: 250 })
  expect(rows[2]).toMatchObject({ original: 'две небольшие зефирки', g: 60, ref: 'g:u167995' })
})

it('uses saved product values before a generic estimate', () => {
  const own = [{ id: 'my', n: 'Йогурт', brand: 'Чудо', k: 88, p: 2, f: 3, c: 12, sv: 115 }]
  expect(parse(sentence, own).rows[0]).toMatchObject({ ref: 'o:my', g: 115, per100: { k: 88 } })
})

it('respects written quantities, decimal commas and meal labels', () => {
  const { rows } = parse('Завтрак: чай,2 зефирки; Обед: рис 0,15 кг плюс чай 200 мл')
  expect(rows.map(r => [r.meal, r.g])).toEqual([['breakfast', 250], ['breakfast', 60], ['lunch', 150], ['lunch', 200]])
  expect(rows[2].n).toContain('варёный')
})

it('reports unknown, negated and invalid portions instead of logging them', () => {
  const { rows, missed } = parse('чай, не рис, xyzzy, 0 яблок, йогурт 0 г')
  expect(rows).toHaveLength(1)
  expect(missed).toEqual(['не рис', 'xyzzy', '0 яблок', 'йогурт 0 г'])
})

const lunch = 'пицца с мясом (200 г), йогурт греческий, шаурма 340 г острая с курицей и кетчунезом'
const options = { generic: FOODS, lang: 'ru' }

it('keeps fillings together and recognises parenthesised and mid-sentence weights', () => {
  const { rows, missed } = parse(lunch)
  expect(missed).toEqual([])
  expect(rows.map(r => [r.ref, r.g])).toEqual([['g:u172095', 200], ['g:u171312', 150], ['g:s-shaurma', 340]])
  expect(rows[2].original).toContain('и кетчунезом')
})

it('surfaces each possible omission without counting it, keeping a stated weight over a model estimate', () => {
  const complete = [{ n: 'Пицца мясная', g: 170 }, { n: 'Греческий йогурт', g: 135 }, { n: 'Шаурма куриная', g: 230 }]
  for (const skip of [0, 1, 2]) {
    const checked = reconcileMeal(lunch, complete.filter((_, i) => i !== skip), options)
    expect(checked.pending.map(p => p.pick.g)).toEqual([[200, 150, 340][skip]])
    expect(checked.rows).toHaveLength(2)
  }
  const done = reconcileMeal(lunch, complete, options)
  expect(done.rows.map(r => r.g)).toEqual([200, 135, 340])
  expect(done.pending).toEqual([])
  expect(complete[0].g).toBe(170)
})

it('works with translated answers, separate meals, unknown brands and missing drinks', () => {
  const checked = reconcileMeal('Завтрак: чай; Обед: чай, Фрумбус 42 г', [
    { n: 'Tea', meal: 'lunch', quote: 'чай' }
  ], options)
  expect(checked.pending.map(p => p.original)).toEqual(['чай', 'Фрумбус 42 г'])
  expect(checked.pending[0].meal).toBe('breakfast')
  expect(checked.pending[1]).toMatchObject({ pick: null, grams: 42, query: 'фрумбус' })
  const partial = reconcileMeal(sentence, [{ n: 'Йогурт Чудо' }, { n: 'Зефир' }], options)
  expect(partial.pending.map(p => p.original)).toEqual(['чай'])
})

it('does not apply the total weight of a single dish to a separate ingredient', () => {
  const { rows } = reconcileMeal('каша 300 г', [{ n: 'Каша', g: 250 }, { n: 'Молоко', g: 50 }], options)
  expect(rows.map(r => r.g)).toEqual([250, 50])
})
