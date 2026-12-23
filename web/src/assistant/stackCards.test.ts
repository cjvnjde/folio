import { expect, it } from 'vitest'
import { stackCards } from './stackCards'

const card = (y: number | undefined, height = 50) => ({ y, height })

it('puts a card beside its passage, or below the card before it', () => {
  expect(stackCards([card(10), card(20), card(200)], -1, 500)).toEqual([10, 68, 200])
})

it('hides a card whose passage is not in view or that has no room', () => {
  expect(stackCards([card(undefined), card(-51), card(-20), card(500)], -1, 500)).toEqual([
    null,
    null,
    0,
    null,
  ])
})

it('keeps the selected card at its passage and hides the ones it would cover', () => {
  expect(stackCards([card(10), card(60), card(70), card(80)], 2, 500)).toEqual([10, null, 70, 128])
})

it('keeps the selected card in the margin when its passage is not in view', () => {
  expect(stackCards([card(900)], 0, 500)).toEqual([450])
  expect(stackCards([card(undefined)], 0, 500)).toEqual([0])
  expect(stackCards([card(100, 800)], 0, 500)).toEqual([0])
})
