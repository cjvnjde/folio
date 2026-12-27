// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest'
import { keepColor, lastColors, toHex } from './colors'

beforeEach(() => localStorage.clear())

it.each([
  ['#1D7874', '#1d7874'],
  [' ef7a45 ', '#ef7a45'],
  ['#abc', '#aabbcc'],
  ['#abcd', undefined],
  ['red', undefined],
  ['', undefined],
])('reads %j as %s', (typed, color) => expect(toHex(typed)).toBe(color))

it('keeps the last six own colors, which only move for a new one', () => {
  const colors = ['#000001', '#000002', '#000003', '#000004', '#000005', '#000006', '#000007']
  colors.forEach(keepColor)
  expect(lastColors()).toEqual(colors.toReversed().slice(0, 6))
  keepColor('#000003')
  expect(lastColors()).toEqual(colors.toReversed().slice(0, 6))
})

it('shows the colors of a picture first, without the ones that are always there', () => {
  keepColor('#000001')
  keepColor('#000002')
  expect(lastColors(['#e5383b', '#000001', '#00000a'])).toEqual(['#000001', '#00000a', '#000002'])
})

it('does without colors that it can not read', () => {
  localStorage.setItem('folio.pictureColors', '["#000001", 5, "url(#x)"]')
  expect(lastColors()).toEqual(['#000001'])
  localStorage.setItem('folio.pictureColors', '{"a": 1}')
  expect(lastColors()).toEqual([])
})
