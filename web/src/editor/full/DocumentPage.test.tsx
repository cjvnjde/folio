// @vitest-environment jsdom
import '../testing/testDom'
import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { DocumentView, Entry } from '../../api'
import { type } from '../../ui/testing'
import { coverOf, setFullBar } from '../parts/fullView'
import { workspace, type Workspace } from '../text/presentation'
import { keepPlace } from './keptPlace'
import { openFile } from './openFile'

const word: DocumentView = {
  format: 'docx',
  parts: [
    { name: 'Minutes', level: 1, html: '<h1>Minutes</h1><p>In the library.</p>' },
    { name: 'Autumn trip', level: 2, html: '<h2>Autumn trip</h2><p>With heavy <b>rain</b>, we wait.</p>' },
  ],
}
const slides: DocumentView = {
  format: 'pptx',
  parts: [
    { name: 'Edelweiss', html: '<ul><li>White hairs</li></ul>', notes: '<p>Ask about gardens.</p>' },
    { name: 'Gentian', html: '<ul><li>Closes when rain comes</li></ul>', hidden: true },
  ],
}
const book: DocumentView = {
  format: 'epub',
  parts: [
    { name: 'Domestication', html: '<h1>Domestication</h1><p>Rain and sun.</p>' },
    { name: 'Nature', html: '<h1>Nature</h1><p>More rain.</p>' },
  ],
}
const sheets: DocumentView = {
  format: 'xlsx',
  parts: [
    {
      name: 'Trips',
      columns: ['A', 'B'],
      rows: [
        { number: 1, cells: ['Trail', 'Weather'] },
        { number: 7, cells: ['Ridge', 'Rain'] },
      ],
    },
    { name: 'Costs' },
  ],
}

let nextID = 0
/** Opens a file over a note, on a page that is `wide` pixels wide. */
async function open(name: string, answer: DocumentView | number, { wide = 1200 } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(wide)
  const fetched = vi.fn(async () =>
    typeof answer === 'number'
      ? Response.json({ error: 'This file is damaged, so Folio can’t show it.' }, { status: answer })
      : Response.json(answer),
  )
  vi.stubGlobal('fetch', fetched)
  const onFilePassage = vi.fn()
  const onError = vi.fn()
  const assetURL = async (id: string) => id
  let props = { entries: [] as Entry[], assetURL, comments: true, onFilePassage, onError }
  const bar = document.body.appendChild(document.createElement('div'))
  setFullBar(bar)
  const note = new EditorView({
    parent: document.body,
    extensions: workspace.of({ props: () => props } as unknown as Workspace),
  })
  const id = `${name}-${nextID++}`
  const entry: Entry = { kind: 'asset', id, path: name, revision: 1, hash: '1', size: 9 }
  await act(() => openFile(note, entry))
  onTestFinished(async () => {
    await act(() => coverOf(note)!.leave())
    note.destroy()
    act(() => setFullBar(null))
    bar.remove()
    vi.restoreAllMocks()
  })
  const page = coverOf(note)!
  const { element } = page
  await vi.waitFor(() => act(async () => expect(element.textContent).not.toMatch(/^(?:Opening…)?$/)))
  const button = (name: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"], button[title="${name}"]`)
  return {
    id,
    page,
    element,
    fetched,
    onFilePassage,
    onError,
    button,
    /** The file has other content, such as from another device. */
    replace: async (next: DocumentView | number) => {
      fetched.mockImplementation(async () =>
        typeof next === 'number'
          ? Response.json({ error: 'This file is damaged.' }, { status: next })
          : Response.json(next),
      )
      const revision = (props.entries[0]?.revision ?? 1) + 1
      props = { ...props, entries: [{ ...entry, revision, hash: String(revision) }] }
      await act(async () => page.changed())
    },
    /** The text of the cell that is chosen. */
    cell: () => element.querySelector('[role=grid] [aria-selected=true]')?.textContent,
    text: () => element.querySelector('.doc-text')!.textContent,
    status: () => bar.querySelector('[role=status]')!.textContent,
    find: async (words: string) => {
      act(() => page.find!())
      await act(async () => type(bar.querySelector('input')!, words))
    },
    press: (key: string) =>
      act(async () => void element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))),
  }
}

it('shows a Word file as one text, with its headings in a menu', async () => {
  const { text, button, status, find } = await open('Minutes.docx', word)
  expect(text()).toContain('In the library.')
  expect(text()).toContain('With heavy rain, we wait.')
  expect(button('Contents')).not.toBeNull()
  await find('heavy rain')
  expect(status()).toBe('1 / 1')
  await find('snow')
  expect(status()).toBe('No matches')
})

it('shows one slide at a time beside the others, or all of them on a narrow page', async () => {
  const { text, element, press, find, status } = await open('Plants.pptx', slides)
  expect(element.querySelectorAll('.doc-thumb')).toHaveLength(2)
  expect(text()).toContain('Ask about gardens.')
  expect(text()).not.toContain('Gentian')
  await press('ArrowDown')
  expect(text()).toContain('Gentian')
  expect(text()).toContain('Hidden when the slides are shown')
  // There is no third one.
  await press('ArrowDown')
  expect(text()).toContain('Gentian')
  await find('gardens')
  expect([status(), text().includes('Edelweiss')]).toEqual(['1 / 1', true])
})

it('has the slides below each other on a narrow page', async () => {
  const { text, element } = await open('Plants.pptx', slides, { wide: 390 })
  expect(element.querySelector('.doc-side')).toBeNull()
  expect(text()).toContain('Edelweiss')
  expect(text()).toContain('Gentian')
})

it('goes through the chapters of a book, and to the words that something leads to', async () => {
  const { text, page, element, find, status } = await open('Origin.epub', book)
  expect(text()).toContain('Rain and sun.')
  expect(text()).not.toContain('More rain.')
  const next = element.querySelector<HTMLButtonElement>('.doc-turn button')!
  expect(next.textContent.trim()).toBe('Nature')
  await act(async () => next.click())
  expect(text()).toContain('More rain.')
  await act(async () => page.show({ page: 1, words: 'sun' }))
  expect(text()).toContain('Rain and sun.')
  // It goes on from the chapter that shows.
  await act(async () => page.show({ page: 2 }))
  await find('rain')
  expect(status()).toBe('2 / 2')
})

it('shows a sheet with the numbers of its rows, and gives a cell to the chat', async () => {
  const { id, page, element, find, status, onFilePassage } = await open('Trips.xlsx', sheets)
  expect(element.querySelector('[role=grid]')!.textContent).toContain('7')
  await find('rain')
  expect(status()).toBe('1 / 1')
  expect(page.quote!()).toBe(true)
  expect(onFilePassage).toHaveBeenCalledExactlyOnceWith({
    from: 0,
    to: 0,
    file: id,
    quote: 'Rain',
    page: 1,
    place: 'sheet Trips, cell B7',
  })
  const costs = [...element.querySelectorAll('button')].find((one) => one.textContent === 'Costs')!
  await act(async () => costs.click())
  expect(element.textContent).toContain('This sheet is empty.')
})

it('says why a file does not show, and tries again once that can be different', async () => {
  const { element, fetched } = await open('Broken.docx', 422)
  expect(element.textContent).toContain('This file is damaged')
  fetched.mockImplementation(async () => Response.json(word))
  await act(async () => void dispatchEvent(new Event('online')))
  await vi.waitFor(() => act(async () => expect(element.textContent).toContain('In the library.')))
})

it('searches from the page that it is sent to, also when a search began somewhere else', async () => {
  const { text, page, find, status } = await open('Origin.epub', book)
  await act(async () => page.show({ page: 2, find: 'rain' }))
  expect([status(), text().includes('More rain.')]).toEqual(['2 / 2', true])
  await act(async () => page.show({ page: 1 }))
  await find('sun')
  await act(async () => page.show({ page: 2, find: 'rain' }))
  expect([status(), text().includes('More rain.')]).toEqual(['2 / 2', true])
})

it('goes to one of several words that were searched for, when nothing has them together', async () => {
  const trips = await open('Trips.xlsx', sheets)
  await act(async () => trips.page.show({ page: 1, words: 'rain ridge', searched: true }))
  expect(trips.cell()).toBe('Rain')
  // They can be a quote too, and then only a cell with all of them counts.
  await act(async () => trips.page.show({ page: 2 }))
  await act(async () => trips.page.show({ page: 1, words: 'snow ridge' }))
  expect(trips.cell()).toBeUndefined()
})

it('goes on to a smaller sheet while a cell is chosen', async () => {
  const more = [...sheets.parts, { name: 'Notes', columns: ['A'], rows: [{ number: 1, cells: ['No rain'] }] }]
  const { page, cell, find, status, element } = await open('Trips.xlsx', { ...sheets, parts: more })
  await find('rain')
  expect([status(), cell()]).toEqual(['1 / 2', 'Rain'])
  const next = document.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!
  await act(async () => next.click())
  expect([status(), cell()]).toEqual(['2 / 2', 'No rain'])
  await act(async () => page.show({ page: 2 }))
  expect(element.textContent).toContain('This sheet is empty.')
})

it('goes to a cell by its name alone, and to the sheet that a place names', async () => {
  const { page, cell, element } = await open('Trips.xlsx', sheets)
  await act(async () => page.show({ page: 1, place: 'B7' }))
  expect(cell()).toBe('Rain')
  await act(async () => page.show({ page: 2 }))
  expect(element.textContent).toContain('This sheet is empty.')
  await act(async () => page.show({ place: 'sheet Trips, cell A7' }))
  expect(cell()).toBe('Ridge')
  await act(async () => page.show({ place: 'A1' }))
  expect(cell()).toBe('Trail')
})

it('leaves the keyboard to the chat when the file gets new content', async () => {
  const { element, text, replace } = await open('Minutes.docx', word)
  const chat = document.body.appendChild(document.createElement('textarea'))
  onTestFinished(() => chat.remove())
  const now = (words: string) => ({ ...word, parts: [{ name: words, level: 1, html: `<p>${words}</p>` }] })
  expect(element.contains(document.activeElement)).toBe(true)
  await replace(now('Second'))
  await vi.waitFor(() => act(async () => expect(text()).toBe('Second')))
  // Nobody took it from what was there before.
  expect(element.contains(document.activeElement)).toBe(true)
  chat.focus()
  await replace(now('Third'))
  await vi.waitFor(() => act(async () => expect(text()).toBe('Third')))
  expect(document.activeElement).toBe(chat)
})

it('says that new content cannot be shown, but not that the server has yet to get it', async () => {
  const { text, replace, onError, fetched } = await open('Minutes.docx', word)
  await replace(404)
  await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(2))
  await act(async () => {})
  expect(onError).not.toHaveBeenCalled()
  await replace(422)
  await vi.waitFor(() => expect(onError).toHaveBeenCalledExactlyOnceWith('This file is damaged.'))
  expect(text()).toContain('In the library.')
})

it('stays where someone reads when the search opens', async () => {
  const { page, element } = await open('Origin.epub', book)
  await act(async () => page.show({ page: 2 }))
  const main = element.querySelector('.doc-main')!
  main.scrollTop = 500
  await act(async () => page.find!())
  expect(main.scrollTop).toBe(500)
})

it('has the slide where it was left in sight in the list beside it', async () => {
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
  keepPlace(`Plants.pptx-${nextID}`, 2, 0)
  const { text } = await open('Plants.pptx', slides)
  expect(text()).toContain('Gentian')
  const seen = scrolled.mock.contexts.map((element) => (element as Element).ariaLabel)
  expect(seen).toContain('Slide 2: Gentian')
})
