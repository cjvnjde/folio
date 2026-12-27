import { expect, it } from 'vitest'
import { step, type Arrow } from './steps'

it('goes through groups with rows of their own', () => {
  // Ten and twenty items, four in a row: rows start at 0, 4, 8 and at 10, 14, 18, 22, 26.
  const go = (from: number, arrow: Arrow) => step(from, arrow, [10, 20], 4)
  expect(go(1, 'ArrowDown')).toBe(5)
  // The last row of the first group is short.
  expect(go(7, 'ArrowDown')).toBe(9)
  expect(go(9, 'ArrowDown')).toBe(11)
  expect(go(13, 'ArrowUp')).toBe(9)
  expect(go(10, 'ArrowUp')).toBe(8)
  expect(go(15, 'ArrowUp')).toBe(11)
  expect(go(2, 'ArrowUp')).toBe(0)
  expect(go(28, 'ArrowDown')).toBe(29)
  expect(go(9, 'ArrowRight')).toBe(10)
  expect(go(29, 'ArrowRight')).toBe(29)
  expect(go(0, 'ArrowLeft')).toBe(0)
  // Without icons of the owner there is one group.
  expect(step(1, 'ArrowDown', [0, 20], 4)).toBe(5)
})
