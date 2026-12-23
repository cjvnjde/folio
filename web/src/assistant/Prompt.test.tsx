// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { act, createRef, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import { Composer } from './Composer'
import { file, note, workspace } from './testing'
import { render } from './testingDom'

const input = createRef<HTMLElement>()

async function prompt() {
  const doc = note('hello world')
  const { options, book } = workspace(doc, [doc, file('Plan.md'), file('Trip.md')])
  const submit = vi.spyOn(book, 'submit').mockResolvedValue()
  book.follow(doc)
  function Chat() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return (
      <Composer
        {...{ book, page, doc, options, input }}
        insertPassage={createRef()}
        expanded={false}
        expand={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const shown = await render(<Chat />)
  await act(async () => input.current!.focus())
  return {
    ...shown,
    book,
    submit,
    /** Takes the chat off the page and brings it back, as when it moves to the side. */
    async reopen(between: () => void) {
      await shown.update(null)
      between()
      await shown.update(<Chat />)
      await act(async () => input.current!.focus())
    },
    draft: () => book.get(doc.id).drafts.prompt,
    offered: () => [...shown.host.querySelectorAll('[role="option"] > span')].map((o) => o.textContent),
    type: (text: string) =>
      act(async () => {
        const view = EditorView.findFromDOM(input.current!)!
        const { from, to } = view.state.selection.main
        const insert = () => view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' })
        const handled = view.state
          .facet(EditorView.inputHandler)
          .some((handler) => handler(view, from, to, text, insert))
        if (!handled) view.dispatch(insert())
      }),
    field: () => input.current!.textContent,
    press: (key: string, modifiers: KeyboardEventInit = {}) =>
      act(async () => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
        document.activeElement!.dispatchEvent(event)
      }),
  }
}

it('names a file that is chosen after an "@" and sends it along', async () => {
  const { type, press, offered, draft, submit } = await prompt()
  await type('Compare @pl')
  expect(offered()).toEqual(['Plan.md'])
  await press('Enter')
  expect(draft().text).toBe('Compare @Plan.md ')
  expect(submit).not.toHaveBeenCalled()
  await press('Enter')
  expect(submit).toHaveBeenCalledWith(expect.anything(), undefined, { autoIds: ['Plan.md'], linkIds: [] })
})

it('sends a prompt with an "@" that names nothing', async () => {
  const { type, press, submit } = await prompt()
  await type('Write to me@home or @nobody')
  await press('Enter')
  expect(submit).toHaveBeenCalled()
})

it('starts a line with Shift+Enter, and with Enter in a code block', async () => {
  const { type, press, draft, submit } = await prompt()
  await type('one')
  await press('Enter', { shiftKey: true })
  await type('```\ncode')
  await press('Enter')
  expect(draft().text).toBe('one\n```\ncode\n')
  expect(submit).not.toHaveBeenCalled()
  await press('Enter', { ctrlKey: true })
  expect(submit).toHaveBeenCalled()
})

it('chooses a model with the keyboard and keeps the prompt', async () => {
  const { type, press, draft, offered, button } = await prompt()
  await type('Hello')
  await act(async () => button('Change model').click())
  expect(offered()).toEqual(['server', 'other', 'fast'])
  await press('ArrowDown')
  await press('Enter')
  expect(draft()).toMatchObject({ text: 'Hello', model: 'other' })
  expect(offered()).toEqual([])
})

it('can still undo after the chat was moved while a quoted passage changed its place', async () => {
  const { type, press, draft, book, ...chat } = await prompt()
  book.prompt('page', { passages: [{ id: 1, from: 6, to: 11, quote: 'world' }] })
  await type('first')
  await press('Enter', { shiftKey: true })
  await type('second')
  await chat.reopen(() => book.follow(note('Oh, hello world')))
  expect(draft()).toMatchObject({ text: 'first\nsecond', passages: [{ from: 10 }] })
  await press('z', { ctrlKey: true })
  expect(draft().text).not.toContain('second')
  expect(draft().text).toContain('first')
})

it('finds a command in the prompt field after a "/" and gives the prompt back', async () => {
  const { type, press, draft, offered, field } = await prompt()
  await type('Hello ')
  await type('/')
  expect(offered()).toContain('From vault')
  await type('mod')
  expect(offered()).toEqual(['Model'])
  expect(field()).toBe('/mod')
  expect(draft().text).toBe('Hello ')
  await press('Enter')
  await type('oth')
  await press('Enter')
  expect(draft()).toMatchObject({ text: 'Hello ', model: 'other' })
  expect(field()).toBe('Hello ')
})

it('takes a "/" inside a word as text', async () => {
  const { type, draft, offered } = await prompt()
  await type('and')
  await type('/')
  expect(draft().text).toBe('and/')
  expect(offered()).toEqual([])
})
