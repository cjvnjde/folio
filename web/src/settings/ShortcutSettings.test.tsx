// @vitest-environment jsdom
import { act, useState } from 'react'
import { expect, it, vi } from 'vitest'
import type { Shortcuts } from '../ui/commands'
import { render, type } from '../ui/testing'
import { ShortcutSettings } from './ShortcutSettings'

function open(start: Shortcuts = {}) {
  const change = vi.fn<(shortcuts: Shortcuts) => void>()
  function Page() {
    const [shortcuts, setShortcuts] = useState(start)
    change.mockImplementation(setShortcuts)
    return <ShortcutSettings shortcuts={shortcuts} change={change} />
  }
  const { host } = render(<Page />)
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent) === name)
  const row = (name: string) =>
    [...host.querySelectorAll('li')].find(
      (li) => li.querySelector('.shortcut-row > span')!.textContent === name,
    )!
  return {
    host,
    change,
    button,
    click: (name: string) => act(async () => button(name)!.click()),
    /** What a row shows: its keys. */
    keys: (name: string) => [...row(name).querySelectorAll('.shortcut-keys')].map((b) => b.textContent),
    /** Presses keys where the focus is. */
    async press(key: string, held: KeyboardEventInit = { ctrlKey: true }) {
      const keyCode = /^[a-z]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0
      const event = new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true, ...held })
      await act(async () => void document.activeElement!.dispatchEvent(event))
      return event.defaultPrevented
    },
    answer: () => host.querySelector('[role=alert]')?.textContent,
  }
}

it('changes the keys of a command, and goes back', async () => {
  const page = open()
  await page.click('Chat: Ctrl+J')
  expect(page.keys('Chat')).toEqual(['Press keys…'])
  await page.press('Control')
  await page.press('d')
  expect(page.change).toHaveBeenCalledExactlyOnceWith({ chat: ['Mod-d'] })
  expect(page.keys('Chat')).toEqual(['Ctrl+D'])
  await page.click('Chat: back to Ctrl+J')
  expect(page.change).toHaveBeenLastCalledWith({})
  expect(page.button('Chat: back to Ctrl+J')).toBeUndefined()
  expect(document.activeElement).toBe(page.button('Chat: Ctrl+J'))
})

it('stops with Escape, which does not close the settings', async () => {
  const page = open()
  await page.click('Search: Ctrl+O')
  expect(page.keys('Search')).toEqual(['Ctrl+K', 'Press keys…', 'Ctrl+Shift+F'])
  expect(await page.press('Escape', {})).toBe(true)
  expect(page.keys('Search')).toEqual(['Ctrl+K', 'Ctrl+O', 'Ctrl+Shift+F'])
  expect(page.change).not.toHaveBeenCalled()
})

it('says why keys are not possible, and waits for others', async () => {
  const page = open()
  await page.click('Chat: Ctrl+J')
  await page.press('w')
  expect(page.answer()).toBe('The browser or the system has Ctrl+W for itself.')
  expect(page.keys('Chat')).toEqual(['Press keys…'])
  await page.press('d')
  expect(page.keys('Chat')).toEqual(['Ctrl+D'])
})

it('asks before it takes the keys of another command', async () => {
  const page = open()
  await page.click('Chat: Ctrl+J')
  await page.press('o')
  expect(page.answer()).toBe('Ctrl+O is used by Search.')
  await page.click('Cancel')
  expect(page.change).not.toHaveBeenCalled()
  expect(page.keys('Chat')).toEqual(['Ctrl+J'])
  await page.click('Chat: Ctrl+J')
  await page.press('o')
  expect(document.activeElement).toBe(page.button('Use it here'))
  await page.click('Use it here')
  expect(page.keys('Chat')).toEqual(['Ctrl+O'])
  expect(page.keys('Search')).toEqual(['Ctrl+K', 'Ctrl+Shift+F'])
})

it('asks as well when the original keys belong to another command by now', async () => {
  const page = open({ chat: ['Mod-d'], sidebar: ['Mod-j'] })
  await page.click('Chat: back to Ctrl+J')
  expect(page.answer()).toBe('Ctrl+J is used by Sidebar.')
  await page.click('Use it here')
  expect(page.change).toHaveBeenLastCalledWith({ sidebar: [] })
  expect(page.keys('Sidebar')).toEqual(['None'])
  await page.click('Sidebar: none')
  await page.press('F6', {})
  expect(page.keys('Sidebar')).toEqual(['F6'])
})

it('finds the pressed keys of a command also when Shift changes what they type', async () => {
  const page = open()
  const field = page.host.querySelector('input')!
  act(() => field.focus())
  expect(await page.press('&', { ctrlKey: true, shiftKey: true, keyCode: 55 })).toBe(true)
  expect(field.value).toBe('Ctrl+Shift+7')
  expect(page.keys('Numbered list')).toEqual(['Ctrl+Shift+7'])
})

it('finds commands by name or by their keys, typed or pressed', async () => {
  const page = open()
  const rows = () => [...page.host.querySelectorAll('.shortcut-row > span')].map((name) => name.textContent)
  const field = page.host.querySelector('input')!
  type(field, 'match')
  expect(rows()).toEqual(['Next match', 'Previous match'])
  type(field, 'nothing')
  expect(page.host.textContent).toBe('No matching commands')
  expect(page.host.querySelector('[role=status]')).not.toBeNull()
  act(() => field.focus())
  expect(await page.press('j')).toBe(true)
  expect([field.value, rows()]).toEqual(['Ctrl+J', ['Chat']])
  // The keys of the field itself still work.
  expect(await page.press('a')).toBe(false)
})
