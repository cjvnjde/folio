// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { act, createRef } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { SourceRange } from '../markdown/passages'
import Assistant from './Assistant'
import { run } from './run'
import { note, workspace } from './testing'
import { render } from './testingDom'
import type { AssistantHandle, AssistantProps } from './types'

vi.mock('./run', async (original) => ({ ...(await original<typeof import('./run')>()), run: vi.fn() }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
}))
beforeEach(() => {
  vi.useFakeTimers()
  return () => vi.useRealTimers()
})

const hello: SourceRange = { from: 0, to: 5, quote: 'hello' }
const world: SourceRange = { from: 6, to: 11, quote: 'world' }
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms))

async function assistant() {
  const { doc, options, vault } = workspace()
  const comments = document.body.appendChild(document.createElement('div'))
  const handle = createRef<AssistantHandle>()
  const element = (changes: Partial<AssistantProps>) => (
    <Assistant {...options} commentsHost={comments} {...changes} ref={handle} />
  )
  const { host, update } = await render(element({}))
  return {
    host,
    comments,
    handle,
    /** Selects a passage, or shows the note with another text. */
    show: (selection: SourceRange | null, text = doc.text, changes: Partial<AssistantProps> = {}) =>
      update(
        element({ selection, rect: new DOMRect(), vault: { ...options.vault, doc: note(text) }, ...changes }),
      ),
    toolbar: () => host.querySelector('[aria-label="Passage actions"]'),
    /** Writes into the open comment. */
    type: (text: string) =>
      act(async () => {
        const field = comments.querySelector('textarea')!
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }),
    vault,
    unsent: options.onUnsent,
  }
}

it('offers actions for a passage once it stays selected', async () => {
  const { show, toolbar } = await assistant()
  await show(hello)
  await wait(100)
  await show(world)
  await wait(100)
  expect(toolbar()).toBeNull()
  await wait(100)
  expect(toolbar()).not.toBeNull()
  await show(null)
  expect(toolbar()).toBeNull()
})

it('keeps the actions while they change the style of the selected text', async () => {
  const { show, toolbar } = await assistant()
  await show(hello)
  await wait(200)
  await show({ from: 2, to: 7, quote: 'hello' }, '**hello** world')
  expect(toolbar()).not.toBeNull()
})

it('drops an empty comment when something else is clicked, but not one with text', async () => {
  const { comments, handle, host, type } = await assistant()
  const cards = () => comments.querySelectorAll('.ai-card').length
  const clickNote = () =>
    act(async () => void host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  await act(async () => handle.current!.comment(hello))
  expect(cards()).toBe(1)
  await clickNote()
  expect(cards()).toBe(0)
  await act(async () => handle.current!.comment(hello))
  await type('Why?')
  await clickNote()
  expect(cards()).toBe(1)
})

it('tells about an unsent comment once it is no longer beside the note', async () => {
  const { handle, host, show, type, unsent } = await assistant()
  await act(async () => handle.current!.comment(hello))
  expect(unsent).toHaveBeenLastCalledWith(0)
  await type('Why?')
  expect(unsent).toHaveBeenLastCalledWith(1)
  await show(null, undefined, { commentsHost: null })
  expect(unsent).toHaveBeenLastCalledWith(0)
  await act(async () => void host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(unsent).toHaveBeenLastCalledWith(1)
})

it('changes the panel only once a touch is a tap, and another comment only with its click', async () => {
  const { comments, handle, host, type } = await assistant()
  const cards = () => [...comments.querySelectorAll('.ai-card')]
  const open = () => cards().map((card) => card.classList.contains('is-active'))
  const press = (target: Element, type: string, pointerType = 'mouse') =>
    act(async () => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType })))
  await act(async () => handle.current!.comment(hello))
  await press(host, 'pointerdown', 'touch')
  expect(open()).toEqual([true])
  await press(host, 'mousedown')
  expect(open()).toEqual([])

  await act(async () => handle.current!.comment(hello))
  await type('Why?')
  await act(async () => handle.current!.comment(world))
  expect(open()).toEqual([false, true])
  await press(cards()[0], 'pointerdown')
  await press(cards()[0], 'mousedown')
  expect(open()).toEqual([false, true])
  // The other one is empty, so it goes.
  await press(cards()[0], 'click')
  expect(open()).toEqual([true])
})

it('tells in the minimized chat that an answer waits, and opens it from there', async () => {
  const { host, show } = await assistant()
  let answer!: (result: Awaited<ReturnType<typeof run>>) => void
  vi.mocked(run).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const button = (name: string) => host.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!
  const status = () => host.querySelector('.ai-bubble [role=status]')?.ariaLabel
  const field = EditorView.findFromDOM(host.querySelector<HTMLElement>('[aria-label="Message"]')!)!
  await act(async () => field.dispatch(field.state.replaceSelection('What is this?')))
  await act(async () => button('Send to AI').click())
  await show(null, undefined, { minimized: true })
  expect(status()).toBe('Working')
  await act(async () => answer({ done: true, reply: 'A greeting.' }))
  expect(status()).toBe('New answer')
  await act(async () => button('Show chat').click())
  await show(null)
  expect(host.textContent).toContain('A greeting.')
  await show(null, undefined, { minimized: true })
  expect(status()).toBeUndefined()
})

it('is ready to write in the chat of a note that was opened from a list', async () => {
  const { handle, show } = await assistant()
  const panel = document.body.appendChild(document.createElement('div'))
  const field = () => panel.querySelector('[aria-label="Message"]')
  await act(async () => handle.current!.showConversation('page', 'chat'))
  expect(document.activeElement).toBe(document.body)
  // The panel comes after the note.
  await show(null, undefined, { chatHost: panel })
  expect(field()).not.toBeNull()
  expect(document.activeElement).toBe(field())
  await act(async () => (document.activeElement as HTMLElement).blur())
  await show(null, 'hello there', { chatHost: panel })
  expect(document.activeElement).toBe(document.body)
})
