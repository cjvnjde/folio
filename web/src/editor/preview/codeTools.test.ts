// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { collapsed, shownSections } from '../folding/folds'
import { openNote, settled } from '../testing/testNote'

// What was opened is remembered.
beforeEach(() => localStorage.clear())

it.each([
  ['a list', '- item\n\n  ```js\n  if (a) {\n    b()\n\n  }\n  ```', 'if (a) {\n  b()\n\n}'],
  ['a callout', '> [!note]\n> ```\n> one\n>\n> > two\n> ```', 'one\n\n> two'],
  ['the note', 'text\n\n```\n  one\r\n\ttwo\n```', '  one\r\n\ttwo'],
  ['a block without its end', '- ```\n  one\n  two', 'one\ntwo'],
  ['an empty block', '```\n```', ''],
])('copies the code in %s without the marks around it', async (_, source, code) => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
  const { view } = await openNote(source)
  await settled()
  view.scrollDOM.querySelector<HTMLElement>('[title="Copy code"]')!.click()
  await settled()
  expect(writeText).toHaveBeenCalledWith(code)
})

it('gives each block of code one toolbar, and none to what is drawn', async () => {
  const onMediaComment = vi.fn()
  const { view } = await openNote('```js\none\n```\n\n> ```\n> two\n> ```\n\n```mermaid\npie\n```', {
    onMediaComment,
  })
  await settled()
  const comments = view.scrollDOM.querySelectorAll<HTMLElement>('.folio-code-layer .fr-comment')
  expect(comments).toHaveLength(2)
  comments[1].click()
  expect(onMediaComment.mock.lastCall![0].quote).toContain('two')
  // The buttons follow their block when the text before it changes.
  view.dispatch({ changes: { from: 0, insert: 'new\n\n' } })
  await settled()
  view.scrollDOM.querySelector<HTMLElement>('.folio-code-layer .fr-comment')!.click()
  expect(onMediaComment.mock.lastCall![0].quote).toBe('```js\none\n```')
})

const long = (count: number) =>
  `\`\`\`js\n${Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n')}\n\`\`\``

it('opens long code with the bar at its end, and makes it short again', async () => {
  const { view } = await openNote(`${long(78)}\n\n${long(20)}\n`)
  await settled()
  const [bar, none] = view.scrollDOM.querySelectorAll<HTMLElement>('.folio-code-size')
  expect(none.hidden).toBe(true)
  expect(bar.textContent).toBe('Show all 78 lines')
  expect(bar.getAttribute('aria-expanded')).toBe('false')
  bar.click()
  await settled()
  expect(bar.textContent).toBe('Show less')
  expect(bar.getAttribute('aria-expanded')).toBe('true')
  expect(collapsed(view.state)).toEqual([])
  // A caret in the lines that go stays in the code, where it can be seen.
  view.dispatch({ selection: { anchor: view.state.doc.line(60).from } })
  bar.click()
  await settled()
  expect(collapsed(view.state)).toHaveLength(1)
  expect(view.state.selection.main.head).toBe(view.state.doc.line(2).to)
})

it('copies all of long code while it is short', async () => {
  const writeText = vi.fn(async (_: string) => {})
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
  const { view } = await openNote(long(78))
  await settled()
  view.scrollDOM.querySelector<HTMLElement>('[title="Copy code"]')!.click()
  await settled()
  expect(writeText.mock.lastCall![0].split('\n')).toHaveLength(78)
  expect(collapsed(view.state)).toHaveLength(1)
})

it('shows all of long code on paper', async () => {
  const { view } = await openNote(long(78))
  const open = () => shownSections(view.state).map((shown) => shown.open)
  expect(open()).toEqual([false])
  window.dispatchEvent(new Event('beforeprint'))
  expect(open()).toEqual([true])
  window.dispatchEvent(new Event('afterprint'))
  expect(open()).toEqual([false])
})

it.each([
  ['down from its last visible line', 'ArrowDown', 16, false],
  ['up from the line below it', 'ArrowUp', 81, false],
  ['up from the block of code below it', 'ArrowUp', 84, false],
  ['down with a selection', 'ArrowDown', 16, true],
])('opens long code for an arrow key that goes %s', async (_, key, line, shiftKey) => {
  const { view } = await openNote(`${long(78)}\n${line === 84 ? '```\none\ntwo\n```' : '\ntext'}`)
  await settled()
  const press = (at: number) => {
    view.dispatch({ selection: { anchor: view.state.doc.line(at).from } })
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
    )
  }
  press(key === 'ArrowDown' ? 15 : view.state.doc.lines)
  expect(collapsed(view.state)).toHaveLength(1)
  press(line === 84 ? 82 : line)
  expect(collapsed(view.state)).toEqual([])
})
