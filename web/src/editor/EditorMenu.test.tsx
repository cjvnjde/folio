// @vitest-environment jsdom
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { sizesFor } from './render/layout'
import { openEditor } from './testing/testMount'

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

describe('the focus after the menu', () => {
  const run = (action: () => unknown) =>
    act(async () => {
      action()
      // The menu closes in the next frame.
      for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame)
    })
  const press = (key: string, ctrlKey = false) =>
    run(() =>
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true })),
    )
  async function openMenu(text: string, target: string, focused = false) {
    const editor = await openEditor(text)
    const { contentDOM } = editor.view
    // jsdom has no layout.
    Object.defineProperty(contentDOM, 'clientWidth', { value: 700 })
    if (focused) await run(() => editor.view.focus())
    const click = new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true })
    await run(() => contentDOM.querySelector(target)!.dispatchEvent(click))
    const items = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
    const pick = (name: string) => run(() => items.find((item) => item.textContent.trim() === name)!.click())
    return { ...editor, pick }
  }
  const table = '| A | B |\n| --- | --- |\n| 1 | 2 |\n\nText'

  it('goes to the note, also when the right click took it out of there', async () => {
    const { view, close } = await openMenu(table, '.fr-table')
    expect(view.hasFocus).toBe(false)
    await press('Escape')
    expect(view.hasFocus).toBe(true)
    await close()
  })
  it('lets undo take back a size that was chosen there', async () => {
    const { view, pick, close } = await openMenu(table, '.fr-table')
    const size = () => sizesFor.get(view)!.get(0, 'table')
    await pick('Full width')
    expect(size()?.fullWidth).toBe(true)
    await press('z', true)
    expect(size()).toBeUndefined()
    await close()
  })
  it('goes to the note with its text selected and not its properties, as with the shortcut', async () => {
    const { view, pick, close } = await openMenu('---\nstatus: x\n---\nText', '.cm-line', true)
    const selected = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)
    await pick('Select all')
    expect(selected()).toBe('Text')
    await run(() => view.dispatch({ selection: { anchor: view.state.doc.length } }))
    await press('a', true)
    expect(selected()).toBe('Text')
    await close()
  })
  it('stays in the search field', async () => {
    const { view, pick, close } = await openMenu('Text', '.cm-line', true)
    await pick('Find in note')
    expect(document.activeElement).toBe(view.dom.querySelector('.cm-panels input'))
    await close()
  })
})
