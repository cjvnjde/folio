// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { expect, it } from 'vitest'
import { render } from '../../ui/testingDom'
import { ModelMenus } from './ModelMenus'
import { workspace } from '../testing'

async function menus(session: object = {}) {
  const { doc, options, book } = workspace(undefined, undefined, session)
  function Row() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return <ModelMenus {...{ book, page, doc, options }} menu={{}} />
  }
  const { host } = await render(<Row />)
  const trigger = () => host.querySelector<HTMLButtonElement>('.ai-model-trigger')
  const open = async () => {
    await act(async () => trigger()!.click())
    return document.querySelector<HTMLElement>('.ai-model-menu')!
  }
  return {
    open,
    shown: () => [...host.querySelectorAll('button')].map((b) => b.textContent),
    draft: () => book.get(doc.id).drafts.prompt,
    write: (text: string) => act(async () => book.prompt(doc.id, { text })),
    /** Opens the unified popover, picks a model and returns the listed models. */
    chooseModel: async (name: string) => {
      const popup = await open()
      const buttons = [...popup.querySelectorAll<HTMLButtonElement>('.ai-model-list button')]
      const names = buttons.map((item) => item.textContent)
      await act(async () => buttons.find((item) => item.textContent === name)!.click())
      return names
    },
    /** Opens the unified popover, picks an effort level and returns the listed levels. */
    chooseEffort: async (name: string) => {
      const popup = await open()
      const buttons = [...popup.querySelectorAll<HTMLButtonElement>('[aria-label="Change effort"] button')]
      const names = buttons.map((item) => item.textContent)
      await act(async () => buttons.find((item) => item.textContent === name)!.click())
      // Close popover so subsequent open() calls start fresh.
      await act(async () => trigger()!.click())
      return names
    },
  }
}

it('shows only the active model in the trigger while effort is at its default', async () => {
  const { shown } = await menus()
  expect(shown()).toEqual(['server'])
})

it('names the provider only if the models are from several', async () => {
  const providers = [
    { id: 'p_1', name: 'home' },
    { id: 'p_2', name: 'cloud' },
  ]
  const ai = { configured: true, model: 'p_1::maker/small', providers }
  const one = await menus({ ai: { ...ai, models: { 'p_1::maker/small': [], 'p_1::large': [] } } })
  expect(one.shown()).toEqual(['maker/small'])
  const two = await menus({ ai: { ...ai, models: { 'p_1::maker/small': [], 'p_2::large': [] } } })
  expect(two.shown()).toEqual(['home · maker/small'])
})

it('changes model and thinking level from one popover and keeps the draft text', async () => {
  const { shown, draft, write, chooseModel, chooseEffort } = await menus()
  await write('Hello')
  expect(await chooseModel('other')).toEqual(['server', 'other', 'fast'])
  expect(await chooseEffort('high')).toEqual(['Default', 'low', 'high'])
  expect(shown()).toEqual(['otherhigh'])
  expect(draft()).toMatchObject({ text: 'Hello', model: 'other', reasoningEffort: 'high' })
  // This one has no levels, so the effort badge clears.
  await chooseModel('fast')
  expect(shown()).toEqual(['fast'])
})

it('shows nothing without a model', async () => {
  const { shown } = await menus({ ai: { configured: true, model: '', models: {} } })
  expect(shown()).toEqual([])
})

it('goes through the popover with the arrow keys, as through a menu', async () => {
  const { open } = await menus()
  const popup = await open()
  const press = (key: string) =>
    act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      )
    })
  const at = () => document.activeElement!.textContent
  await act(async () => popup.querySelector('button')!.focus())
  expect(at()).toBe('server')
  await press('ArrowDown')
  expect(at()).toBe('other')
  await press('ArrowDown')
  await press('ArrowDown')
  expect(at()).toBe('Default')
  // The levels stand side by side.
  await press('ArrowRight')
  expect(at()).toBe('low')
  await press('ArrowDown')
  expect(at()).toBe('server')
  await press('ArrowUp')
  expect(at()).toBe('low')
})
