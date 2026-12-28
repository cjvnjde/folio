// @vitest-environment jsdom
import '../testing/testDom'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from '../../ui/testing'
import { TypingTools } from './TypingTools'
import type { EditorHandle } from '../types'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
})
afterEach(() => void vi.useRealTimers())

const insertBlock = vi.fn()
const inText = vi.fn(() => true)
const editor = {
  current: {
    blockType: () => 'text',
    inText,
    watchReading: () => () => {},
    insertBlock,
  } as unknown as EditorHandle,
}

function show(passage?: { formats: []; cancel: () => void }) {
  insertBlock.mockClear()
  const { host } = render(<TypingTools editor={editor} typing passage={passage} />)
  const button = (name: string) => host.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!
  const names = (selector: string) =>
    [...host.querySelectorAll(`${selector} button`)].map((element) => element.ariaLabel)
  const touch = (type: string, name: string, clientX = 0) =>
    act(() => {
      const at = { bubbles: true, cancelable: true, clientX, isPrimary: true, pointerType: 'touch' }
      button(name).dispatchEvent(new PointerEvent(type, at))
    })
  const wait = (time: number) => void act(() => vi.advanceTimersByTime(time))
  const hold = (name: string) => {
    touch('pointerdown', name)
    wait(600)
    touch('pointerup', name)
  }
  return { hold, touch, wait, pinned: () => names('.typing-pins'), listed: () => names('.typing-list') }
}

it('pins a tool that is held to the right, and puts it back', () => {
  const { hold, pinned, listed } = show()
  const all = listed()
  hold('Voice note')
  expect(pinned()).toEqual(['Voice note'])
  expect(listed()).toEqual(all.filter((name) => name !== 'Voice note'))
  // Another visit has it too.
  expect(show().pinned()).toEqual(['Voice note'])
  hold('Voice note')
  expect(pinned()).toEqual([])
  expect(listed()).toEqual(all)
  expect(show().pinned()).toEqual([])
})

it('uses a tool that is tapped, not one that was held', () => {
  const { hold, touch, wait, pinned } = show()
  hold('Flowchart')
  touch('click', 'Flowchart')
  expect(insertBlock).not.toHaveBeenCalled()
  touch('pointerdown', 'Flowchart')
  wait(100)
  touch('pointerup', 'Flowchart')
  touch('click', 'Flowchart')
  wait(600)
  expect(insertBlock).toHaveBeenCalledExactlyOnceWith('flowchart')
  expect(pinned()).toEqual(['Flowchart'])
})

it('pins nothing during a swipe', () => {
  const { touch, wait, pinned } = show()
  touch('pointerdown', 'Table')
  touch('pointermove', 'Table', 30)
  wait(600)
  touch('pointerdown', 'Table')
  touch('pointercancel', 'Table')
  wait(600)
  expect(pinned()).toEqual([])
})

it('follows the long press of the phone, once', () => {
  const { touch, wait, pinned } = show()
  touch('pointerdown', 'Table')
  wait(400)
  touch('contextmenu', 'Table')
  expect(pinned()).toEqual(['Table'])
  wait(600)
  expect(pinned()).toEqual(['Table'])
})

it('keeps the last three pins', () => {
  const { hold, pinned, listed } = show()
  for (const name of ['Table', 'Canvas', 'Voice note', 'Chart']) hold(name)
  expect(pinned()).toEqual(['Canvas', 'Voice note', 'Chart'])
  expect(listed()).toContain('Table')
})

it('has other pins for selected text', () => {
  const passage = { formats: [] as [], cancel() {} }
  show().hold('Voice note')
  const { hold, pinned } = show(passage)
  expect(pinned()).toEqual([])
  hold('Link')
  expect(show(passage).pinned()).toEqual(['Link'])
  expect(show().pinned()).toEqual(['Voice note'])
})

it('offers no blocks while a field of the note is written', () => {
  const { touch } = show()
  const table = () => document.querySelector('button[aria-label="Table"]')!
  inText.mockReturnValue(false)
  act(() => void document.dispatchEvent(new FocusEvent('focusin')))
  expect(table().ariaDisabled).toBe('true')
  touch('click', 'Table')
  expect(insertBlock).not.toHaveBeenCalled()
  inText.mockReturnValue(true)
  act(() => void document.dispatchEvent(new FocusEvent('focusin')))
  touch('click', 'Table')
  expect(insertBlock).toHaveBeenCalledOnce()
})

it('has a line with what the assistant does, which leads to its chat', () => {
  const open = vi.fn()
  const chat = vi.fn()
  const { host, rerender } = render(
    <TypingTools {...{ editor, chat }} typing work={{ line: 'Thinking', open }} />,
  )
  const status = () => host.querySelector('[role=status]')?.ariaLabel
  expect(status()).toBeUndefined()
  act(() => host.querySelector<HTMLElement>('[title="Open chat"]')!.click())
  expect(open).toHaveBeenCalledOnce()
  expect(chat).not.toHaveBeenCalled()
  rerender(<TypingTools {...{ editor, chat }} typing news />)
  expect(host.textContent).not.toContain('Thinking')
  expect(status()).toBe('New answer')
})
