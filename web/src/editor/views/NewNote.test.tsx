// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render, type } from '../../ui/testing'
import { NewNote } from './NewNote'

function opened(add: (name: string) => Promise<boolean>) {
  const { host } = render(<NewNote where="in Done" add={add} />)
  act(() => host.querySelector('button')!.click())
  const field = host.querySelector('input')!
  const enter = () => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => void field.dispatchEvent(event))
    return event
  }
  return { host, field, enter }
}

it('keeps the name when Escape only drops the word that an input method suggests', () => {
  const { field, host } = opened(vi.fn())
  type(field, '山')
  const escape = (init: KeyboardEventInit) =>
    act(
      () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init })),
    )
  escape({ isComposing: true })
  expect(host.querySelector('input')).toBe(field)
  escape({})
  expect(host.querySelector('input')).toBeNull()
})

it('makes one note for each name, however long that takes', async () => {
  const answers: ((worked: boolean) => void)[] = []
  const add = vi.fn((_name: string) => new Promise<boolean>((done) => answers.push(done)))
  const { field, enter } = opened(add)
  type(field, 'Alps')
  expect(enter().defaultPrevented).toBe(true)
  // The key was held, or pressed twice.
  enter()
  expect(add.mock.calls).toEqual([['Alps']])

  // The next name can be typed meanwhile.
  type(field, 'Rome')
  await act(async () => answers[0](true))
  expect(field.value).toBe('Rome')
  enter()
  expect(add).toHaveBeenLastCalledWith('Rome')

  // A name that didn't work comes back, to be corrected.
  await act(async () => answers[1](false))
  expect(field.value).toBe('Rome')
})
