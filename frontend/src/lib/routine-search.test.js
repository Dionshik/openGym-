import { expect, it } from 'vitest'
import { findRoutines } from './routine-search.js'
import { exerciseCode } from './exercise-codes.js'

const routines = [
  { id: 'a', name: 'Пятница', folder: 'Тяжёлые дни', ex: [{ id: '0025' }] },
  { id: 'b', name: 'Лёгкая', ex: [{ id: 'c123abc' }] },
  { id: 'c', name: 'Заготовка', ex: [] },
]
const ids = (q, aliases) => findRoutines(routines, q, aliases).map(r => r.id)

it('matches programme, folder and exercise tokens together, including empty routines', () => {
  expect(ids(' ПЯТ  bench тяжелые ')).toEqual(['a'])
  expect(ids('легк')).toEqual(['b'])
  expect(ids('заготовка')).toEqual(['c'])
  expect(ids('   ')).toEqual(['a', 'b', 'c'])
})

it('searches exercise codes and only the active user’s aliases', () => {
  expect(ids('#0025')).toEqual(['a'])
  expect(ids(exerciseCode('c123abc').toLowerCase())).toEqual(['b'])
  expect(ids('гр7', { '0025': ['ГР7'] })).toEqual(['a'])
  expect(ids('гр7', { c123abc: ['гр7'] })).toEqual(['b'])
  expect(ids('гр7')).toEqual([])
})
