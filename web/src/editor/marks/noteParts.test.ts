// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { markParts } from '../parts/partMarks'
import { openEditor } from '../testing/testMount'
import { settled } from '../testing/testNote'

const rows = ['| A | B |', '| - | - |', '|  | 2 |', '| 3 | 4 |'].join('\n')
const text = `intro\n\n${rows}\n\nafter`
const inCell = 500

afterEach(() => {
  markParts('note', [])
  vi.restoreAllMocks()
})

it.each([
  ['above a table', `intro\n\n${rows}`, 0],
  ['in an empty cell', '|  | 2 |\n| 3 | 4 |', 0],
  ['in a cell', '2 |\n| 3', 1],
])('puts the number of a part that starts %s at its start', async (_, quote, atTable) => {
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
    const { startContainer: start } = this
    const x = (start instanceof Element ? start : start.parentElement)?.closest('td, th') ? inCell : 10
    return (this.toString() ? [new DOMRect(x, 20, 5, 5)] : []) as unknown as DOMRectList
  })
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { view, close } = await openEditor(text)
  await act(settled) // The table is drawn.
  const from = text.indexOf(quote)
  await act(async () => {
    markParts('note', [{ id: 1, from, to: from + quote.length, quote }])
    await settled()
  })
  const numbers = [...view.dom.querySelectorAll<HTMLElement>('.folio-part-layer > *')]
  expect(numbers.filter(({ style }) => style.left === `${inCell}px`)).toHaveLength(atTable)
  expect(error).not.toHaveBeenCalled()
  await close()
})
