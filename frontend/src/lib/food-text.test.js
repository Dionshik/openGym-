import { expect, it } from 'vitest'
import { FOODS } from './foods-data.js'
import { localMealDraft } from './food-text.js'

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
