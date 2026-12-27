// @vitest-environment jsdom
import type { EditorView } from '@codemirror/view'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openEditor, pressKey } from '../testing/testMount'
import type { EditorProps } from '../types'

const mac = /Mac/.test(navigator.platform)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  // jsdom forgets that the window has the focus when a focused element goes.
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const type = (view: EditorView, insert: string) => {
  const { head } = view.state.selection.main
  view.dispatch({
    changes: { from: head, insert },
    selection: { anchor: head + insert.length },
    userEvent: 'input.type',
  })
}
const run = (action: () => unknown) => act(async () => void action())
const pale = (view: EditorView) => view.contentDOM.querySelector('.folio-next-words')?.textContent ?? ''

/** A note with the caret at the last bar of the text, and a model that has these words. */
async function open(text: string, words: string | (() => Promise<string>) = ' and more', source = false) {
  const nextWords = vi.fn<NonNullable<EditorProps['nextWords']>>(async () =>
    typeof words === 'string' ? words : words(),
  )
  const caret = text.lastIndexOf('|')
  const editor = await openEditor(text.slice(0, caret) + text.slice(caret + 1), { nextWords, source })
  const wait = (time = 500) => act(() => vi.advanceTimersByTimeAsync(time))
  await run(() => {
    editor.view.focus()
    editor.view.dispatch({ selection: { anchor: caret } })
  })
  const write = async (text: string) => {
    await run(() => type(editor.view, text))
    await wait()
  }
  return { ...editor, nextWords, wait, write, pale: () => pale(editor.view) }
}

it('shows how the text could go on when someone stops writing', async () => {
  const { view, nextWords, wait, pale, saved, close } = await open('One|\n\nEnd')
  await wait()
  expect(nextWords).not.toHaveBeenCalled()
  await run(() => type(view, ' t'))
  await wait(400)
  await run(() => type(view, 'wo'))
  await wait(400)
  expect(nextWords).not.toHaveBeenCalled()
  await wait(100)
  expect(nextWords.mock.calls.map(([before, after]) => [before, after])).toEqual([['One two', '\n\nEnd']])
  expect(pale()).toBe(' and more')
  expect(saved()).toBe('One two\n\nEnd')
  await close()
})

it('takes the words with Tab, as one step to undo', async () => {
  const { view, write, pale, saved, close } = await open('- One|')
  await write(' two')
  await run(() => pressKey(view, 'Tab'))
  expect(saved()).toBe('- One two and more')
  expect(pale()).toBe('')
  expect(view.state.selection.main.head).toBe(18)
  await run(() => pressKey(view, 'z', mac ? { metaKey: true } : { ctrlKey: true }))
  expect(saved()).toBe('- One two')
  await close()
})

it('takes one word, and all of them with a click', async () => {
  const { view, write, pale, saved, close } = await open('One|', ' and so on')
  await write(' two')
  await run(() => pressKey(view, 'ArrowRight', mac ? { altKey: true } : { ctrlKey: true }))
  expect([saved(), pale()]).toEqual(['One two and', ' so on'])
  await run(() => view.contentDOM.querySelector<HTMLElement>('.folio-next-words')!.click())
  expect([saved(), pale()]).toEqual(['One two and so on', ''])
  await close()
})

it('keeps the rest while someone types what stands there', async () => {
  const { view, nextWords, wait, write, pale, close } = await open('One|')
  await write(' two')
  await run(() => type(view, ' '))
  await run(() => type(view, 'a'))
  expect(pale()).toBe('nd more')
  await wait()
  expect(nextWords).toHaveBeenCalledTimes(1)
  await run(() => type(view, 'x'))
  expect(pale()).toBe('')
  await wait()
  expect(nextWords).toHaveBeenCalledTimes(2)
  await close()
})

it('hides them with Escape, and when the caret or the text changes', async () => {
  const { view, wait, write, pale, receive, close } = await open('One|')
  await write(' two')
  await run(() => pressKey(view, 'Escape'))
  await wait()
  expect(pale()).toBe('')
  for (const change of [
    () => run(() => view.dispatch({ selection: { anchor: 0 } })),
    () => receive('Zero ' + view.state.doc.toString()),
    () => run(() => view.dispatch({ changes: { from: 0, to: 1 }, userEvent: 'delete.backward' })),
    () => run(() => view.contentDOM.blur()),
  ]) {
    await run(() => {
      view.focus()
      view.dispatch({ selection: { anchor: view.state.doc.length } })
    })
    await write('!')
    expect(pale()).toBe(' and more')
    await change()
    await wait(50)
    expect(pale()).toBe('')
  }
  await close()
})

it('drops words that come too late', async () => {
  let answer = (_: string) => {}
  const { view, nextWords, wait, write, pale, close } = await open(
    'One|',
    () => new Promise((resolve) => (answer = resolve)),
  )
  await write(' two')
  const late = answer
  await run(() => type(view, ' three'))
  expect(nextWords.mock.calls[0][2].aborted).toBe(true)
  await run(() => late(' late'))
  expect(pale()).toBe('')
  await wait()
  await run(() => answer(' four'))
  expect(pale()).toBe(' four')
  await close()
})

it.each([
  ['in the middle of a line', 'One| two', 'x'],
  ['in an empty line', 'One\n\n|', ' '],
  ['after a mark without words', '-|', ' '],
  ['in a block of code', '```js\nlet a|\n```', 'x'],
  ['in an equation', '$$\nx|\n$$', 'x'],
  ['in the properties', '---\ntitle: a|\n---\n', 'x'],
  ['in a table', '| a | b |\n| - | - |\n| c | d|', 'x'],
])('asks for nothing %s', async (_, text, typed) => {
  const { view, nextWords, wait, close } = await open(text, '', true)
  await run(() => type(view, typed))
  await wait()
  expect(nextWords).not.toHaveBeenCalled()
  await close()
})

it('sends only what is near, without the properties and without half a word', async () => {
  const words = Array.from({ length: 1000 }, (_, index) => `word${index}`).join(' ')
  const { nextWords, write, close } = await open(`---\nsecret: 1\n---\n${words}|\n\n${words}`)
  await write('!')
  const [before, after] = nextWords.mock.calls[0]
  expect(before.length).toBeLessThanOrEqual(2000)
  expect(before).toMatch(/^ word\d+ .* word999!$/)
  expect(after.length).toBeLessThanOrEqual(500)
  expect(after).toMatch(/^\n\nword0 .* word\d+ $/)
  await close()
  const short = await open('---\nsecret: 1\n---\nOne|')
  await short.write('!')
  expect(short.nextWords.mock.calls[0][0].trim()).toBe('One!')
  await short.close()
})

it('rests for a minute after an error', async () => {
  const { nextWords, wait, write, close } = await open('One|', () => Promise.reject(new Error('No credit')))
  await write(' two')
  await write(' three')
  expect(nextWords).toHaveBeenCalledTimes(1)
  await wait(60_000)
  await write(' four')
  expect(nextWords).toHaveBeenCalledTimes(2)
  await close()
})

it('leaves Tab, Escape and the arrows alone without words', async () => {
  const { view, write, saved, close } = await open('- One\n- Two|', '')
  await write('!')
  await run(() => pressKey(view, 'Tab'))
  expect(saved()).toBe('- One\n  - Two!')
  await close()
})
