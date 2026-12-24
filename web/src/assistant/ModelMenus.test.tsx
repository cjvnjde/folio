// @vitest-environment jsdom
import { act, createRef, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import { ModelMenus } from './ModelMenus'
import { workspace } from './testing'
import { render } from './testingDom'

async function menus(session: object = {}) {
  const { doc, options, book } = workspace(undefined, undefined, session)
  const input = createRef<HTMLElement>()
  function Row() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return <ModelMenus {...{ book, page, doc, options, input }} onMenu={vi.fn()} />
  }
  const { host, button } = await render(<Row />)
  // A menu that was closed stays on the page until the next frame.
  const items = () => [...document.querySelectorAll<HTMLElement>('[data-open] > [role=menuitem]')]
  return {
    shown: () => [...host.querySelectorAll('button')].map((b) => b.textContent),
    draft: () => book.get(doc.id).drafts.prompt,
    write: (text: string) => act(async () => book.prompt(doc.id, { text })),
    /** Opens a menu, gives its entries and chooses one. */
    choose: async (menu: string, name: string) => {
      await act(async () => button(menu).click())
      const names = items().map((item) => item.textContent)
      await act(async () =>
        items()
          .find((item) => item.textContent === name)!
          .click(),
      )
      return names
    },
  }
}

it('shows the model and the thinking level, also when they are the defaults', async () => {
  const { shown } = await menus()
  expect(shown()).toEqual(['server', 'Default'])
})

it('changes them for the next prompt and keeps its text', async () => {
  const { shown, draft, write, choose } = await menus()
  await write('Hello')
  expect(await choose('Change model', 'other')).toEqual(['server', 'other', 'fast'])
  expect(await choose('Change effort', 'high')).toEqual(['Default', 'low', 'high'])
  expect(shown()).toEqual(['other', 'high'])
  expect(draft()).toMatchObject({ text: 'Hello', model: 'other', reasoningEffort: 'high' })
  // This one has no levels.
  await choose('Change model', 'fast')
  expect(shown()).toEqual(['fast'])
})

it('shows nothing without a model', async () => {
  const { shown } = await menus({ ai: { configured: true, model: '', models: {} } })
  expect(shown()).toEqual([])
})
