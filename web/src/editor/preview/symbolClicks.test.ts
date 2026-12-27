// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { openEditor } from '../testing/testMount'
import { show } from '../testing/testState'

/** A note with a symbol in it, and what happens to its caret while the mouse is on that. */
async function mouse(text: string, symbol: string, given = {}) {
  const editor = await openEditor(text, given)
  onTestFinished(editor.close)
  const { view, host } = editor
  await editor.do(() => view.dispatch({ selection: { anchor: text.length } }))
  const send = (type: string, init: MouseEventInit = {}, target = host.querySelector(symbol) ?? document) =>
    editor.do(() => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        detail: 1,
        ...init,
      })
      target.dispatchEvent(event)
    })
  return { view, host, send, text: () => show(view.state) }
}

describe('a click on the mark of a list item', () => {
  it.each([
    ['a number', '1. one\n2. two', '.folio-number', '1. ‸one\n2. two'],
    ['a wide number', '10. ten\n\nx', '.folio-number', '10. ‸ten\n\nx'],
    ['a bullet', '- one\n- two', '.folio-bullet', '- ‸one\n- two'],
    ['a nested number', 'x\n\n- [ ] one\n  1. two\n\nx', '.folio-number', 'x\n\n- [ ] one\n  1. ‸two\n\nx'],
    ['a number in a quote', '> 1. one\n\nx', '.folio-number', '> 1. ‸one\n\nx'],
    ['the number of an empty item', '1. \n\nx', '.folio-number', '1. ‸\n\nx'],
  ])(
    'puts the caret before the text when %s is pressed, and leaves it there',
    async (_, text, mark, after) => {
      const { send, text: now } = await mouse(text, mark)
      await send('mousedown')
      expect(now()).toBe(after)
      // A hand is never quite still.
      await send('mousemove')
      expect(now()).toBe(after)
      await send('mouseup')
      await send('click')
      expect(now()).toBe(after)
    },
  )
  it('puts the caret there after a tap, which has no press', async () => {
    const { send, text } = await mouse('1. one\n2. two', '.folio-number')
    await send('click')
    expect(text()).toBe('1. ‸one\n2. two')
  })
  it('selects from the text on with a drag, Shift or more clicks', async () => {
    const note = '1. one two\n2. three'
    const drag = await mouse(note, '.folio-number')
    vi.spyOn(drag.view, 'posAtCoords').mockReturnValue(note.length - 2)
    await drag.send('mousedown')
    await drag.send('mousemove', {}, document)
    await drag.send('mouseup')
    expect(drag.text()).toBe('1. ‸one two\n2. thr‸ee')

    const shift = await mouse(note, '.folio-number')
    await shift.send('mousedown', { shiftKey: true })
    expect(shift.text()).toBe('1. ‸one two\n2. three‸')

    const twice = await mouse(note, '.folio-number')
    await twice.send('mousedown', { detail: 2 })
    expect(twice.text()).toBe('1. ‸one‸ two\n2. three')

    const thrice = await mouse(note, '.folio-number')
    await thrice.send('mousedown', { detail: 3 })
    expect(thrice.text()).toBe('1. ‸one two‸\n2. three')
  })
})

it('shows the Markdown of a symbol with the press', async () => {
  const bullet = await mouse('- one\n- two', '.folio-bullet', { revealMarkup: true })
  await bullet.send('mousedown')
  expect(bullet.text()).toBe('‸- one\n- two')
})

it.each([
  ['a line across the page', 'one\n\n***\n\ntwo', '.folio-rule', 'one\n\n‸***\n\ntwo'],
  ['a comment', 'one %%two%% three', '.folio-comment', 'one ‸%%two%% three'],
])(
  'selects nothing when the pointer moves a little on %s, which is drawn anew',
  async (_, note, symbol, after) => {
    const { view, host, send, text } = await mouse(note, symbol)
    const pressed = host.querySelector(symbol)!
    vi.spyOn(pressed, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 90, 20))
    vi.spyOn(view, 'posAtCoords').mockReturnValue(note.length)
    await send('mousedown', { clientX: 80, clientY: 20 })
    expect(pressed.isConnected).toBe(false)
    await send('mousemove', { clientX: 82, clientY: 21 }, document)
    expect(text()).toBe(after)
    await send('mousemove', { clientX: 82, clientY: 40 }, document)
    expect(text()).toBe(after + '‸')
    await send('mouseup')
  },
)
