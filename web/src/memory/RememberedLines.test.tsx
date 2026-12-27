// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { deleteMemory, putMemory } from '../api'
import { notify } from '../ui/Toasts'
import { render } from '../ui/testingDom'
import { forgetLine, noteRemembered, saveLine } from './lines'
import { RememberedLines } from './RememberedLines'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  putMemory: vi.fn(async (id: string, line: object) => ({ id, ...line, at: '' })),
  deleteMemory: vi.fn(async () => {}),
}))

vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))

const tea = { id: 'tea', text: 'Likes tea' }

it('changes and forgets a line in every chat that shows it', async () => {
  const onError = vi.fn()
  const { host, button } = await render(
    <>
      <RememberedLines lines={[tea, { id: 'car', text: 'Has a car', forgotten: true }]} onError={onError} />
      <RememberedLines lines={[tea]} onError={onError} />
    </>,
  )
  const lines = () => [...host.querySelectorAll('li')].map((line) => line.textContent)
  expect(lines()).toEqual(['Remembered: Likes tea', 'Forgot: Has a car', 'Remembered: Likes tea'])
  const change = async (text: string, key: string) => {
    await act(async () => button(`Change “Likes tea”`).click())
    const field = host.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  }
  await change('Likes coffee', 'Escape')
  expect(putMemory).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(button('Change “Likes tea”'))

  vi.mocked(putMemory).mockRejectedValueOnce(new Error('No connection'))
  await change('Likes coffee', 'Enter')
  expect(onError).toHaveBeenCalledWith('No connection')
  expect(host.querySelector('input')!.value).toBe('Likes coffee')
  await act(async () =>
    host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  )
  expect(lines()).toEqual(['Remembered: Likes coffee', 'Forgot: Has a car', 'Remembered: Likes coffee'])

  await act(async () => button('Forget “Likes coffee”').click())
  expect(deleteMemory).toHaveBeenCalledWith('tea')
  expect(lines()).toEqual(['Forgot: Has a car'])
  const [, undo] = vi.mocked(notify).mock.lastCall!
  await act(async () => undo!())
  expect(putMemory).toHaveBeenLastCalledWith('tea', { text: 'Likes coffee', details: '' })
  expect(lines()).toEqual(['Remembered: Likes coffee', 'Forgot: Has a car', 'Remembered: Likes coffee'])
})

it('shows what the server says now, but lets nothing older change what came later', async () => {
  const at = (minute: number) => new Date(2026, 0, 1, 12, minute).toISOString()
  /** The history with the answer of the first minute. */
  const history = (asked: number) => ({ at: at(1), asked: Date.parse(at(asked)) })
  // Changes can come within the same millisecond.
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at(5)))
  const old = { id: 'pet', text: 'Has a cat' }
  const { host } = await render(<RememberedLines lines={[old]} onError={vi.fn()} />)
  const text = () => host.querySelector('li')?.textContent
  await act(() => saveLine('pet', { text: 'Has a dog' }))
  await act(async () => noteRemembered([old], history(5)))
  expect(text()).toBe('Remembered: Has a dog')
  await act(() => forgetLine('pet', { text: 'Has a dog' }))
  await act(async () => noteRemembered([old], history(5)))
  expect(text()).toBeUndefined()
  // Another device changed the line that this answer had saved.
  await act(async () => noteRemembered([{ ...old, text: 'Has two cats' }], history(9)))
  expect(text()).toBe('Remembered: Has two cats')
  await act(async () => noteRemembered([{ ...old, forgotten: true }], history(10)))
  expect(text()).toBe('Remembered: Has two cats')
})
