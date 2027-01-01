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
    note,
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

/** The same file with other parts. */
const withParts = (view: DocumentView, ...parts: DocumentView['parts']): DocumentView => ({ ...view, parts })
const seen = (check: () => void) => vi.waitFor(() => act(async () => check()))
/** Something beside the file that has the keyboard. */
function chatField() {
  const chat = document.body.appendChild(document.createElement('textarea'))
  onTestFinished(() => chat.remove())
  return chat
}

it('goes on with its search in new content, with the keyboard where it was', async () => {
  const { element, find, status, replace, text } = await open('Origin.epub', book)
  await find('rain')
  expect(status()).toBe('1 / 2')
  const input = document.activeElement as HTMLInputElement
  expect(input.value).toBe('rain')
  input.setSelectionRange(1, 3)
  const [first, second] = book.parts
  const rainy = { ...first, html: '<h1>Domestication</h1><p>Rain, rain and sun.</p>' }
  await replace(withParts(book, rainy, second))
  await seen(() => expect(status()).toBe('1 / 3'))
  expect(text()).toContain('Rain, rain')
  expect(document.activeElement).toBe(input)
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['rain', 1, 3])
  await replace(withParts(book, { ...first, html: '<p>Sun.</p>' }))
  await seen(() => expect(status()).toBe('No matches'))
  const chat = chatField()
  chat.focus()
  await replace(book)
  await seen(() => expect(status()).toBe('1 / 2'))
  expect(document.activeElement).toBe(chat)
  expect(element.contains(chat)).toBe(false)
})

it('stays at the match that it is at when others come before it', async () => {
  const { find, status, replace } = await open('Origin.epub', book)
  await find('rain')
  await act(async () => document.querySelector<HTMLElement>('button[aria-label="Next match"]')!.click())
  expect(status()).toBe('2 / 2')
  await replace(withParts(book, { name: 'Rain', html: '<h1>Rain</h1><p>It may rain.</p>' }, ...book.parts))
  await seen(() => expect(status()).toBe('4 / 4'))
})

it('stays in its chapter when another one comes before it, and goes to the next best when it is gone', async () => {
  const { page, text, replace } = await open('Origin.epub', book)
  await act(async () => page.show({ page: 2 }))
  const words = () => page.element.querySelector('[data-part-at] p')!
  const shown = words()
  await replace(withParts(book, { name: 'Preface', html: '<p>To the reader.</p>' }, ...book.parts))
  await seen(() => expect(page.file.page).toBe(3))
  expect(text()).toContain('More rain.')
  // Its words are the same, so what is selected in them stays selected.
  expect(words()).toBe(shown)
  await replace(withParts(book, book.parts[0]))
  await seen(() => expect(page.file.page).toBe(1))
  expect(text()).toContain('Rain and sun.')
})

it('keeps the line that someone reads in its place when the text before it grows', async () => {
  // Nothing has a size in jsdom. Here each part is as high as its text is long.
  const partAt = (element: HTMLElement) => Number(element.dataset.partAt)
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    const before = [...this.parentElement!.children].filter(
      (other) => partAt(other as HTMLElement) < partAt(this),
    )
    return before.reduce((sum, other) => sum + other.textContent.length * 10, 0)
  })
  const { element, text, replace } = await open('Minutes.docx', word)
  const main = element.querySelector('.doc-main')!
  const [minutes, trip] = word.parts
  main.scrollTop = 240
  const longer = { ...minutes, html: '<h1>Minutes</h1><p>In the library, with tea.</p>' }
  await replace(withParts(word, longer, trip))
  await seen(() => expect(text()).toContain('with tea'))
  expect(main.scrollTop).toBe(240 + ', with tea'.length * 10)
  // At the very beginning, what is new there shows too.
  main.scrollTop = 0
  await replace(withParts(word, { name: 'Summary', level: 1, html: '<h1>Summary</h1>' }, longer, trip))
  await seen(() => expect(text()).toContain('Summary'))
  expect(main.scrollTop).toBe(0)
})

const [trips, costs] = sheets.parts
/** Row 7 of the first sheet with others around it. */
const rowsOf = (...rows: [number: number, ...cells: string[]][]) => ({
  ...trips,
  rows: rows.map(([number, ...cells]) => ({ number, cells })),
})

it('shows the last content until the next one is there, and goes on after a problem', async () => {
  const { page, fetched, text, find, status, replace, onError } = await open('Origin.epub', book)
  await act(async () => page.show({ page: 2 }))
  await find('rain')
  expect(status()).toBe('2 / 2')
  // It is on its way for a while.
  let answer = (_: Response) => {}
  fetched.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
  const [first, second] = book.parts
  await replace(withParts(book, first, { ...second, html: '<p>Snow, no rain.</p>' }))
  const shows = () => [text().includes('More rain.'), status()]
  expect(shows()).toEqual([true, '2 / 2'])
  await act(async () => answer(Response.json({ error: 'This file is damaged.' }, { status: 422 })))
  await seen(() => expect(onError).toHaveBeenCalledExactlyOnceWith('This file is damaged.'))
  expect(shows()).toEqual([true, '2 / 2'])
  await replace(withParts(book, first, { ...second, html: '<p>Snow, no rain.</p>' }))
  await seen(() => expect(text()).toContain('Snow'))
  expect([page.file.page, status()]).toEqual([2, '2 / 2'])
})

it('keeps the words marked that something led to, in the part that they are in', async () => {
  const marked: string[] = []
  vi.stubGlobal(
    'Highlight',
    class {
      constructor(...ranges: Range[]) {
        marked.push(...ranges.map(String))
      }
    },
  )
  const highlights = new Map()
  vi.stubGlobal('CSS', { escape: (text: string) => text, highlights })
  onTestFinished(() => {
    vi.stubGlobal('CSS', { escape: (text: string) => text })
    vi.stubGlobal('Highlight', undefined)
  })
  const { page, text, replace } = await open('Minutes.docx', word)
  await act(async () => page.show({ words: 'heavy rain' }))
  expect(marked.splice(0)).toContain('heavy rain')
  await replace(withParts(word, { name: 'Summary', level: 1, html: '<h1>Summary</h1>' }, ...word.parts))
  await seen(() => expect(text()).toContain('Summary'))
  expect(marked.splice(0)).toContain('heavy rain')
  await replace(withParts(word, word.parts[0]))
  await seen(() => expect(text()).not.toContain('Autumn'))
  expect(marked).toEqual([])
  expect(highlights.has('doc-sought')).toBe(false)
})

it('keeps the chosen cell, also where its row moves, and the keyboard in it', async () => {
  const { page, cell, replace, element, onFilePassage } = await open('Trips.xlsx', sheets)
  await act(async () => page.show({ page: 1, place: 'B7' }))
  const grid = element.querySelector('[role=grid]')!
  expect(document.activeElement!.textContent).toBe('Rain')
  await replace(withParts(sheets, rowsOf([1, 'Trail', 'Weather'], [7, 'Ridge', 'Snow']), costs))
  await seen(() => expect(cell()).toBe('Snow'))
  expect(document.activeElement!.textContent).toBe('Snow')
  // Another row comes before it, and then none has to be there.
  await replace(
    withParts(sheets, rowsOf([1, 'Trail', 'Weather'], [3, 'Lake', 'Sun'], [7, 'Ridge', 'Fog']), costs),
  )
  await seen(() => expect(cell()).toBe('Fog'))
  expect(document.activeElement!.textContent).toBe('Fog')
  await replace(withParts(sheets, rowsOf([7, 'Ridge', 'Hail'], [8, 'Lake', 'Sun']), costs))
  await seen(() => expect(cell()).toBe('Hail'))
  expect(document.activeElement!.textContent).toBe('Hail')
  expect(element.querySelector('[role=grid]')).toBe(grid)
  expect(page.file).toMatchObject({ page: 1, selected: 'sheet Trips, cell B7' })
  page.quote!()
  expect(onFilePassage).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'Hail', page: 1 }))
})

it('moves no focus for a chosen cell while someone writes in the chat', async () => {
  const { page, cell, replace, element } = await open('Trips.xlsx', sheets)
  await act(async () => page.show({ page: 1, place: 'B7' }))
  const chat = chatField()
  chat.focus()
  await replace(
    withParts(sheets, rowsOf([1, 'Trail', 'Weather'], [3, 'Lake', 'Sun'], [7, 'Ridge', 'Fog']), costs),
  )
  await seen(() => expect(cell()).toBe('Fog'))
  expect(document.activeElement).toBe(chat)
  // Nothing has it now. The cell didn't have it either.
  chat.blur()
  await replace(sheets)
  await seen(() => expect(cell()).toBe('Rain'))
  expect(element.querySelector('[role=grid]')!.contains(document.activeElement)).toBe(false)
})

it('lets go of a cell that is gone', async () => {
  const { page, cell, replace, element } = await open('Trips.xlsx', sheets)
  await act(async () => page.show({ page: 1, place: 'B7' }))
  await replace(withParts(sheets, rowsOf([1, 'Trail', 'Weather'], [2, 'Lake', 'Sun']), costs))
  await seen(() => expect(element.textContent).toContain('Lake'))
  expect(cell()).toBeUndefined()
  expect(page.file.selected).toBeUndefined()
  expect(page.quote!()).toBe(false)
  // The keys still belong to the file.
  expect(element.contains(document.activeElement)).toBe(true)
})

it('stays in its sheet when that has another place or name, and goes to the first one when it is gone', async () => {
  const { page, cell, replace, element } = await open('Trips.xlsx', sheets)
  const shown = () => element.querySelector('.doc-sheet-names [aria-pressed=true]')?.textContent
  const notes = { name: 'Notes', columns: ['A'], rows: [{ number: 1, cells: ['Pack light'] }] }
  await act(async () => page.show({ page: 1, place: 'B7' }))
  await replace(withParts(sheets, notes, trips, costs))
  await seen(() => expect(page.file.page).toBe(2))
  expect([shown(), cell()]).toEqual(['Trips', 'Rain'])
  await replace(withParts(sheets, notes, { ...trips, name: 'Hikes' }, costs))
  await seen(() => expect(shown()).toBe('Hikes'))
  expect([cell(), page.file.selected]).toEqual(['Rain', 'sheet Hikes, cell B7'])
  await replace(withParts(sheets, notes, costs))
  await seen(() => expect(page.file.page).toBe(1))
  expect([shown(), cell()]).toEqual(['Notes', undefined])
  expect(element.textContent).toContain('Pack light')
})

it('starts anew with another file', async () => {
  const { note, page, element, cell, find, fetched } = await open('Trips.xlsx', sheets)
  const openOther = async (id: string, answer: DocumentView) => {
    fetched.mockImplementation(async () => Response.json(answer))
    await act(() => openFile(note, { kind: 'asset', id, path: id, revision: 1, hash: '1', size: 9 }))
    await seen(() => expect(coverOf(note)!.element.textContent).toMatch(/Rid?ge|Rain/))
    return coverOf(note)!
  }
  await act(async () => page.show({ page: 1, place: 'B7' }))
  await find('ridge')
  expect([cell(), !!document.querySelector('[role=search]')]).toEqual(['Ridge', true])
  const next = await openOther('Other.xlsx', sheets)
  expect(next.element).not.toBe(element)
  expect(next.element.querySelector('[role=grid] [aria-selected=true]')).toBeNull()
  expect(next.file).toEqual({ id: 'Other.xlsx', page: 1, selected: undefined })
  expect(document.querySelector('[role=search]')).toBeNull()
  await act(async () => next.show({ page: 2, find: 'rain' }))
  const third = await openOther('Other.epub', book)
  expect(third.file.page).toBe(1)
  expect(document.querySelector('[role=search]')).toBeNull()
  expect(third.element.contains(document.activeElement)).toBe(true)
})
