// @vitest-environment jsdom
import { act } from 'react'
import { expect, it } from 'vitest'
import { openEditor } from './testMount'

it('leaves a field and a right-click with Shift to the browser, which can correct a word', async () => {
  const { view, close } = await openEditor('---\nstatus: bokked\n---\nHelo there')
  const rightClick = async (target: string, shiftKey = false) => {
    const event = new MouseEvent('contextmenu', { button: 2, shiftKey, bubbles: true, cancelable: true })
    await act(async () => view.contentDOM.querySelector(target)!.dispatchEvent(event))
    return event.defaultPrevented
  }
  const menu = () => document.querySelector('[aria-label="Editor actions"]')
  await act(async () => view.contentDOM.querySelector<HTMLElement>('.folio-properties button')!.click())
  expect(await rightClick('[aria-label="Property value"]')).toBe(false)
  expect(await rightClick('.cm-line', true)).toBe(false)
  expect(menu()).toBeNull()
  expect(await rightClick('.cm-line')).toBe(true)
  expect(menu()!.textContent).toContain('Select all')
  await close()
})
