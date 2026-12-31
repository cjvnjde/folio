// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getChats, type ChatInfo, type Entry, type Hit } from '../api'
import type { Vault } from '../sync/types'
import { render, type } from '../ui/testing'
import { Finder } from './Finder'
import { organize } from './tree'

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({
  Modal: ({ children, waits }: { children: ReactNode; waits?: boolean }) => (
    <div data-waits={waits || undefined}>{children}</div>
  ),
}))

vi.mock('../api', async (original) => ({ ...(await original<object>()), getChats: vi.fn() }))

const note = (path: string): Entry => ({
  id: path,
  path,
  kind: /\.md$|^[^.]*$/.test(path) ? 'note' : 'asset',
  revision: 1,
  size: 1,
  hash: '',
})
type Found = Awaited<ReturnType<Vault['tagged']>>
const search = vi.fn<(query: string) => Hit[]>(() => [])
const searchSemantic = vi.fn<(query: string) => Hit[]>(() => [])

function open(
  paths: string[],
  recent = paths,
  onChat?: (chat: ChatInfo) => void,
  {
    tag,
    tagged,
    hidden = [],
    semanticModel,
    aiEnabled = true,
    priority,
    activeChat,
    online = true,
  }: {
    tag?: string
    tagged?: Vault['tagged']
    hidden?: string[]
    semanticModel?: string
    aiEnabled?: boolean
    priority?: 'files' | 'chats'
    activeChat?: string
    online?: boolean
  } = {},
) {
  const entries = paths.map(note)
  const vault = {
    ai: semanticModel ? { search: { webBackend: 'auto', papersEnabled: true, semanticModel } } : undefined,
    entries,
    online,
    search: async (query: string) => ({ hits: search(query), partial: false }),
    searchSemantic: async (query: string) => searchSemantic(query),
    tags: () => Promise.reject(new Error('The disk is broken')),
    tagged,
  }
  const actions = { close: vi.fn(), onOpen: vi.fn(), onFolder: vi.fn(), onCreate: vi.fn() }
  const { host, unmount } = render(
    <Finder
      tree={organize(entries, '', { choices: new Map(hidden.map((id) => [id, true])) })}
      vault={vault as unknown as Vault}
      aiEnabled={aiEnabled}
      recent={recent.map(note)}
      priority={priority}
      activeChat={activeChat}
      tag={tag}
      {...actions}
      onChat={onChat}
    />,
  )
  const input = host.querySelector('input')!
  return {
    ...actions,
    input,
    unmount,
    async type(value: string, wait = 200) {
      type(input, value)
      await act(() => vi.advanceTimersByTimeAsync(wait))
    },
    press(key: string) {
      act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    },
    results: () => [...host.querySelectorAll('[role=option] strong')].map((title) => title.textContent),
    sections: () => [...host.querySelectorAll('.fn-section')].map((section) => section.textContent),
    marked: () => [...host.querySelectorAll('mark')].map((mark) => mark.textContent),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  search.mockReset().mockReturnValue([])
  searchSemantic.mockReset().mockReturnValue([])
  vi.mocked(getChats).mockReset().mockResolvedValue({ chats: [] })
  Element.prototype.scrollIntoView = () => {}
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('starts with recent notes', async () => {
  const finder = open(['A.md', 'B.md', 'C.md'], ['C.md', 'A.md'])
  expect(finder.results()).toEqual(['C', 'A'])
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledWith('C.md')
})

it('has what the owner hid at the end, however well it matches', async () => {
  const finder = open(['Rome.md', 'Roman food.md', 'Trains.md'], undefined, undefined, {
    hidden: ['Rome.md'],
  })
  expect(finder.results()).toEqual(['Roman food', 'Trains', 'Rome'])
  search.mockReturnValue([{ id: 'Trains.md', path: 'Trains.md', from: 0, excerpt: 'To Rome' }])
  await finder.type('rom')
  expect(finder.results()).toEqual(['Roman food', 'Trains', 'Rome'])
  const rows = [...document.querySelectorAll('[role=option]')]
  expect(rows.map((row) => row.ariaDescription ?? row.getAttribute('aria-description'))).toEqual([
    null,
    null,
    'Hidden',
  ])
})

it('finds documents by their name and their text', async () => {
  const finder = open(['Notes.md', 'Budget.xlsx', 'Report.docx', 'Paper.pdf', 'Photo.png'])
  await finder.type('budget')
  expect(finder.results()).toEqual(['Budget.xlsx'])
  search.mockReturnValue([
    { id: 'Report.docx', path: 'Report.docx', from: 0, excerpt: 'The costs of 2026' },
    { id: 'Paper.pdf', path: 'Paper.pdf', from: 0, page: 3, excerpt: 'The costs of 2025' },
    { id: 'Photo.png', path: 'Photo.png', from: 0, excerpt: 'The costs' },
  ])
  await finder.type('costs')
  expect(finder.results()).toEqual(['Report.docx', 'Paper.pdfp. 3'])
})

it('says where in a file it found something, and opens it there', async () => {
  const finder = open(['Report.docx', 'Talk.pptx', 'Origin.epub', 'Trips.xlsx'])
  const hit = (path: string, page: number) => ({ id: path, path, from: 0, page, excerpt: 'Rain' })
  search.mockReturnValue([
    hit('Talk.pptx', 3),
    hit('Report.docx', 4),
    hit('Origin.epub', 2),
    hit('Trips.xlsx', 1),
  ])
  await finder.type('rain')
  // The sections of a Word file have no numbers there.
  expect(finder.results()).toEqual([
    'Talk.pptxslide 3',
    'Report.docx',
    'Origin.epubchapter 2',
    'Trips.xlsxsheet 1',
  ])
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledExactlyOnceWith('Talk.pptx', 'page=3', true, 'rain')
})

it('waits with a tag for its notes, and shows no other ones meanwhile', async () => {
  let answer = (_: Found) => {}
  const tagged = () => new Promise<Found>((resolve) => (answer = resolve))
  const finder = open(['A.md', 'B.md', 'C.md'], undefined, undefined, { tag: 'trip', tagged })
  const waits = () => !!document.querySelector('[data-waits]')
  expect([finder.results(), waits()]).toEqual([[], true])
  expect(document.body.textContent).not.toContain('No matches')
  await act(async () =>
    answer({ hits: [{ id: 'B.md', path: 'B.md', from: 0, excerpt: 'A #trip' }], partial: false }),
  )
  expect([finder.results(), waits()]).toEqual([['B'], false])
})

it('has one row for Enter, which the mouse moves as well', async () => {
  const finder = open(['A.md', 'B.md', 'C.md'])
  const rows = () => [...document.querySelectorAll('[role=option]')]
  const marked = () => rows().flatMap((row, i) => (row.ariaSelected === 'true' ? [i] : []))
  finder.press('ArrowDown')
  act(() => void rows()[2].dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
  expect(marked()).toEqual([2])
  finder.press('ArrowUp')
  expect(marked()).toEqual([1])
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledWith('B.md')
})

it('finds and marks what has its accents in another form', async () => {
  const finder = open(['U\u0308bung.md', 'Plan.md'])
  const hit = { id: 'Plan.md', path: 'Plan.md', from: 0, excerpt: 'Eine U\u0308bung fu\u0308r alle' }
  search.mockReturnValue([hit])
  await finder.type('\u00fcbung')
  expect(finder.results()).toEqual(['\u00dcbung', 'Plan'])
  expect(finder.marked()).toEqual(['\u00dcbung', '\u00dcbung'])
})

it('finds names with all words in any order', async () => {
  const finder = open(['Lemon cake.md', 'The risotto lemon.md', 'Lemon risotto.md', 'Risotto.md'])
  await finder.type('risotto lemon')
  expect(finder.results()).toEqual(['The risotto lemon', 'Lemon risotto'])
  expect(finder.marked()).toEqual(['risotto', 'lemon', 'Lemon', 'risotto'])
})

it('puts names with typos behind the texts that have the words, but not behind texts with typos', async () => {
  const finder = open(['Rides.md', 'The ridge.md', 'Alps.md', 'Ridge.md'])
  const alps = { id: 'Alps.md', path: 'Alps.md', from: 0 }
  search.mockReturnValue([{ ...alps, excerpt: 'Up to the ridge' }])
  await finder.type('ridge')
  expect(finder.results()).toEqual(['Ridge', 'The ridge', 'Alps', 'Rides'])
  search.mockReturnValue([{ ...alps, excerpt: 'Up to the bridges' }])
  await finder.type('ridges')
  expect(finder.results()).toEqual(['Alps', 'Rides', 'Ridge', 'The ridge'])
  search.mockReturnValue([{ ...alps, excerpt: 'Up to the ridge' }])
  await finder.type('ridgee')
  expect(finder.results()).toEqual(['Ridge', 'The ridge', 'Rides', 'Alps'])
})

it('opens the first result once it is there', async () => {
  const finder = open(['Risotto.md', 'Dinner.md'])
  await finder.type('rissoto', 50)
  // The recent notes stay until then, but Enter means what is typed.
  expect(finder.results()).toEqual(['Risotto', 'Dinner'])
  finder.press('Enter')
  expect(finder.onOpen).not.toHaveBeenCalled()
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(finder.onOpen).toHaveBeenCalledWith('Risotto.md')
})

it('keeps what was found while someone types on', async () => {
  const finder = open(['Alps.md', 'Dinner.md', 'Plans.md'])
  const busy = () => document.querySelector('[role=listbox]')!.ariaBusy
  search.mockReturnValue([{ id: 'Dinner.md', path: 'Dinner.md', from: 0, excerpt: 'Make risotto' }])
  await finder.type('riso')
  expect([finder.results(), busy()]).toEqual([['Dinner'], 'false'])
  search.mockReturnValue([{ id: 'Plans.md', path: 'Plans.md', from: 0, excerpt: 'Risotto with lemon' }])
  await finder.type('risotto with', 50)
  expect([finder.results(), busy()]).toEqual([['Dinner'], 'true'])
  // That row is about to go, so Enter waits for the one that takes its place.
  finder.press('Enter')
  expect(finder.onOpen).not.toHaveBeenCalled()
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(finder.onOpen).toHaveBeenCalledExactlyOnceWith('Plans.md', 0)
})

it('keeps its height until the answer is there', async () => {
  const finder = open(['Lake.md', 'Alps.md', 'Trail.md'])
  const list = document.querySelector<HTMLElement>('[role=listbox]')!
  let height = 500
  vi.spyOn(list, 'offsetHeight', 'get').mockImplementation(() => height)
  await finder.type('lak', 50)
  height = 60
  await finder.type('lake', 50)
  // Only the names are there so far.
  expect(finder.results()).toEqual(['Lake'])
  expect(list.style.minHeight).toBe('500px')
  await finder.type('lake', 200)
  expect(list.style.minHeight).toBe('')
})

it('opens a note by its name at once', async () => {
  const finder = open(['Risotto.md', 'Dinner.md'])
  await finder.type('riso', 50)
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledWith('Risotto.md')
})

it('puts notes first and chats below a divider on the files tab', async () => {
  const onChat = vi.fn()
  const chat = (title: string, more: Partial<ChatInfo> = {}) => ({
    id: title,
    title,
    at: '2020-05-01',
    ...more,
  })
  const plan = chat('Dinner for two', { excerpt: 'A **risotto** for Kim', documentId: 'Plans.md' })
  const named = chat('Creamy risotto')
  const finder = open(['Risotto.md', 'Plans.md', 'Dinner.md'], [], onChat)
  expect(finder.input.placeholder).toBe('Search notes and chats, or # for tags…')
  vi.mocked(getChats).mockResolvedValue({ chats: [plan, named] })
  search.mockReturnValue([{ id: 'Dinner.md', path: 'Dinner.md', from: 0, excerpt: 'Make risotto' }])
  await finder.type('risotto')
  expect(finder.results()).toEqual(['Risotto', 'Dinner', 'Creamy risotto', 'Dinner for two'])
  expect(finder.sections()).toEqual(['Chats'])
  const items = [...document.querySelectorAll('[role=listbox] > *')].map(
    (el) => el.querySelector('strong')?.textContent ?? el.textContent,
  )
  expect(items).toEqual(['Risotto', 'Dinner', 'Chats', 'Creamy risotto', 'Dinner for two'])
  const places = [...document.querySelectorAll('[role=option] small')].map((place) => place.textContent)
  expect(places[2]).toMatch(/^Chat · /)
  expect(places[3]).toMatch(/^Chat in Plans · /)
  finder.press('ArrowDown')
  finder.press('ArrowDown')
  finder.press('Enter')
  expect(finder.close).toHaveBeenCalled()
  expect(onChat).toHaveBeenCalledWith(named)
})

it('starts with recent chats and puts chats before notes on the chats tab', async () => {
  const onChat = vi.fn()
  const chat = (id: string, title: string, more: Partial<ChatInfo> = {}): ChatInfo => ({
    id,
    title,
    at: '2020-05-01',
    ...more,
  })
  const current = chat('c-open', 'Active chat')
  const prev = chat('c-prev', 'Slow films')
  const plan = chat('c-plan', 'Dinner for two', { excerpt: 'A **risotto** for Kim', documentId: 'Plans.md' })
  const named = chat('c-named', 'Creamy risotto')
  vi.mocked(getChats).mockResolvedValueOnce({ chats: [current, prev] })
  const finder = open(['Risotto.md', 'Plans.md', 'Dinner.md'], ['Dinner.md'], onChat, {
    priority: 'chats',
    activeChat: 'c-open',
  })
  expect(finder.input.placeholder).toBe('Search chats and notes, or # for tags…')
  expect(document.querySelector('[data-waits]')).not.toBeNull()
  await act(async () => {})
  expect(document.querySelector('[data-waits]')).toBeNull()
  expect(finder.results()).toEqual(['Slow films'])
  expect(finder.sections()).toEqual([])

  // Typing does not flash note titles ahead of chats while the server search is in flight.
  vi.mocked(getChats).mockResolvedValue({ chats: [plan, named] })
  search.mockReturnValue([{ id: 'Dinner.md', path: 'Dinner.md', from: 0, excerpt: 'Make risotto' }])
  await finder.type('risotto', 50)
  expect(finder.results()).toEqual(['Slow films'])
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(finder.results()).toEqual(['Creamy risotto', 'Dinner for two', 'Risotto', 'Dinner'])
  const items = [...document.querySelectorAll('[role=listbox] > *')].map(
    (el) => el.querySelector('strong')?.textContent ?? el.textContent,
  )
  expect(items).toEqual(['Creamy risotto', 'Dinner for two', 'Notes', 'Risotto', 'Dinner'])

  // Keeping section dividers steady while typing a query with no immediate matches.
  vi.mocked(getChats).mockResolvedValue({ chats: [named] })
  search.mockReturnValue([])
  await finder.type('risotto xyz', 50)
  expect(finder.sections()).toEqual(['Notes'])

  // Enter during search waits for the chat results instead of opening the note by name.
  finder.press('Enter')
  expect(finder.onOpen).not.toHaveBeenCalled()
  expect(onChat).not.toHaveBeenCalled()
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(onChat).toHaveBeenCalledExactlyOnceWith(named)
})

it('opens the latest other chat with Enter on an empty chats-tab search', async () => {
  const onChat = vi.fn()
  const prev: ChatInfo = { id: 'c-prev', title: 'Previous chat', at: '2020-05-01' }
  vi.mocked(getChats).mockResolvedValueOnce({
    chats: [{ id: 'c-open', title: 'Open', at: '2020-05-02' }, prev],
  })
  const finder = open(['A.md'], ['A.md'], onChat, { priority: 'chats', activeChat: 'c-open' })
  await act(async () => {})
  finder.press('Enter')
  expect(finder.close).toHaveBeenCalled()
  expect(onChat).toHaveBeenCalledWith(prev)
})

it('shows the secondary section label even when only the secondary kind matches', async () => {
  const onChat = vi.fn()
  vi.mocked(getChats).mockResolvedValueOnce({ chats: [] })
  const chatFinder = open(['Alpine.md'], [], onChat, { priority: 'chats' })
  await act(async () => {})
  vi.mocked(getChats).mockResolvedValue({ chats: [] })
  await chatFinder.type('alpine')
  expect(chatFinder.results()).toEqual(['Alpine'])
  expect(chatFinder.sections()).toEqual(['Notes'])
  chatFinder.unmount()

  const onlyChat: ChatInfo = { id: 'c1', title: 'Slow films', at: '2020-05-01' }
  vi.mocked(getChats).mockResolvedValue({ chats: [onlyChat] })
  const fileFinder = open(['Alpine.md'], [], onChat, { priority: 'files' })
  await fileFinder.type('slow')
  expect(fileFinder.results()).toEqual(['Slow films'])
  expect(fileFinder.sections()).toEqual(['Chats'])
})

it('keeps tag search on notes even when opened from the chats tab', async () => {
  const tagged = vi.fn(async () => ({
    hits: [{ id: 'B.md', path: 'B.md', from: 0, excerpt: 'A #trip' }],
    partial: false,
  }))
  const finder = open(['A.md', 'B.md'], ['A.md'], vi.fn(), {
    priority: 'chats',
    tag: 'trip',
    tagged,
  })
  await act(async () => {})
  expect(getChats).not.toHaveBeenCalled()
  expect(finder.input.placeholder).toBe('Search in these notes…')
  expect(finder.results()).toEqual(['B'])
})

it('falls back to notes with an offline notice when opened on the chats tab offline', async () => {
  const finder = open(['A.md', 'B.md'], ['B.md'], vi.fn(), {
    priority: 'chats',
    online: false,
  })
  expect(getChats).not.toHaveBeenCalled()
  expect(document.querySelector('[role=status]')?.textContent).toBe('Chats need a connection.')
  expect(finder.results()).toEqual(['B'])
  expect(finder.sections()).toEqual(['Notes'])
})

it('shows Related after the Notes section on the chats tab', async () => {
  const chat: ChatInfo = { id: 'c-riso', title: 'Creamy risotto', at: '2020-05-01' }
  vi.mocked(getChats).mockResolvedValueOnce({ chats: [chat] })
  const finder = open(['Risotto.md', 'Pantry.md'], [], vi.fn(), {
    priority: 'chats',
    semanticModel: 'p1::text-embedding-3-small',
  })
  await act(async () => {})
  vi.mocked(getChats).mockResolvedValue({ chats: [chat] })
  searchSemantic.mockReturnValue([
    { id: 'Pantry.md', path: 'Pantry.md', from: 0, excerpt: 'Carnaroli rice', semantic: true },
  ])
  await finder.type('risotto')
  await act(() => vi.advanceTimersByTimeAsync(300))
  const items = [...document.querySelectorAll('[role=listbox] > *')].map(
    (el) => el.querySelector('strong')?.textContent ?? el.textContent,
  )
  expect(items).toEqual(['Creamy risotto', 'Notes', 'Risotto', 'Related', 'Pantry'])
})

it('finds notes when the chats fail, and looks for none while the assistant is off', async () => {
  vi.mocked(getChats).mockRejectedValue(new Error('Offline'))
  const finder = open(['Risotto.md'], [], vi.fn())
  await finder.type('risotto')
  expect(finder.results()).toEqual(['Risotto'])
  expect(getChats).toHaveBeenCalledOnce()
})

it('marks every word in a text', async () => {
  const finder = open(['Dinner.md'])
  search.mockReturnValue([
    { id: 'Dinner.md', path: 'Dinner.md', from: 0, excerpt: 'Add lemon to **risotto** and lemons' },
  ])
  await finder.type('risotto to lemon')
  expect(finder.marked()).toEqual(['lemon', 'to', 'risotto', 'lemon'])
})

it('offers to create a note when nothing matches', async () => {
  const finder = open(['Dinner.md'])
  await finder.type('Paella ')
  expect(finder.results()).toEqual(['Create “Paella”'])
  finder.press('Enter')
  expect(finder.close).toHaveBeenCalled()
  expect(finder.onCreate).toHaveBeenCalledWith('Paella')
})

it('keeps the offer to create a note with the name that is typed by now', async () => {
  const finder = open(['Dinner.md'])
  await finder.type('Paell')
  await finder.type('Paella', 50)
  expect(finder.results()).toEqual(['Create “Paella”'])
  finder.press('Enter')
  expect(finder.onCreate).not.toHaveBeenCalled()
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(finder.onCreate).toHaveBeenCalledWith('Paella')
})

it('creates nothing before the search is done or with a name that is not allowed', async () => {
  const finder = open(['Dinner.md'])
  await finder.type('Paella', 100)
  finder.press('Enter')
  await finder.type('Paella', 200)
  expect(finder.onCreate).not.toHaveBeenCalled()
  await finder.type('Paella: the best/worst')
  expect(finder.results()).toEqual([])
})

it('says why it has no tags to show', async () => {
  const finder = open(['A.md'])
  await finder.type('#')
  expect(document.querySelector('[role=alert]')?.textContent).toBe('The disk is broken')
  expect(document.body.textContent).not.toContain('No tags yet')
})

it('does not call semantic search when semantic model is off', async () => {
  const finder = open(['Alpha.md', 'Beta.md'])
  await finder.type('astronomy', 600)
  expect(searchSemantic).not.toHaveBeenCalled()
})

it('waits until scrolled to the bottom before calling semantic search when lexical results overflow', async () => {
  const finder = open(['Alpha.md', 'Beta.md', 'Gamma.md'], [], undefined, {
    semanticModel: 'p1::text-embedding-3-small',
  })
  const list = document.querySelector<HTMLElement>('[role=listbox]')!
  vi.spyOn(list, 'scrollHeight', 'get').mockReturnValue(800)
  vi.spyOn(list, 'clientHeight', 'get').mockReturnValue(300)
  let scrollTop = 0
  vi.spyOn(list, 'scrollTop', 'get').mockImplementation(() => scrollTop)

  search.mockReturnValue([{ id: 'Alpha.md', path: 'Alpha.md', from: 0, excerpt: 'Focus here' }])
  searchSemantic.mockReturnValue([
    { id: 'Alpha.md', path: 'Alpha.md', from: 0, excerpt: 'Duplicate lexical', semantic: true },
    { id: 'Gamma.md', path: 'Gamma.md', from: 0, excerpt: 'Related concept', semantic: true },
  ])

  await finder.type('focus')
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(finder.results()).toEqual(['Alpha'])
  expect(searchSemantic).not.toHaveBeenCalled()

  // Scroll to the bottom -> triggers semantic search immediately.
  scrollTop = 500
  await act(async () => {
    list.dispatchEvent(new Event('scroll'))
  })
  expect(searchSemantic).toHaveBeenCalledExactlyOnceWith('focus')
  expect(finder.results()).toEqual(['Alpha', 'Gamma'])
  expect(document.querySelector('.fn-section')?.textContent).toBe('Related')

  // Keyboard navigation moves smoothly into the Related section.
  finder.press('ArrowDown')
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledWith('Gamma.md', 0)
})

it('does not call semantic search when AI features are disabled', async () => {
  const finder = open(['Stars.md', 'Soup.md'], [], undefined, {
    semanticModel: 'p1::text-embedding-3-small',
    aiEnabled: false,
  })
  await finder.type('astronomy', 600)
  expect(searchSemantic).not.toHaveBeenCalled()
})

it('keeps Related while someone types on, until its own answer is there', async () => {
  const finder = open(['Stars.md', 'Soup.md', 'Moon.md'], [], undefined, {
    semanticModel: 'p1::text-embedding-3-small',
  })
  const about = (path: string) => ({ id: path, path, from: 0, excerpt: 'Orion', semantic: true })
  const shown = () => [
    finder.results().slice(1),
    finder.sections(),
    !!document.querySelector('.fn-section-loading'),
  ]
  searchSemantic.mockReturnValue([about('Stars.md')])
  await finder.type('astrono')
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(shown()).toEqual([['Stars'], ['Related'], false])

  searchSemantic.mockReturnValue([about('Moon.md')])
  await finder.type('astronomy', 0)
  for (let ms = 0; ms < 390; ms += 30) {
    expect(shown()).toEqual([['Stars'], ['Related'], false])
    await act(() => vi.advanceTimersByTimeAsync(30))
  }
  await act(() => vi.advanceTimersByTimeAsync(30))
  expect(shown()).toEqual([['Moon'], ['Related'], false])

  // Now the matches fill the list, so nothing is asked before the end of it is in view.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(0, this.matches('.fn-section') ? 500 : 0)
  })
  search.mockReturnValue([{ id: 'Soup.md', path: 'Soup.md', from: 0, excerpt: 'The astronomer' }])
  await finder.type('astronomer', 600)
  expect([finder.results(), finder.sections()]).toEqual([['Soup'], []])
  expect(searchSemantic).toHaveBeenCalledTimes(2)
})

it('keeps Create note above Related when lexical search has no matches', async () => {
  const finder = open(['Stars.md', 'Soup.md'], [], undefined, {
    semanticModel: 'p1::text-embedding-3-small',
  })
  searchSemantic.mockReturnValue([
    { id: 'Stars.md', path: 'Stars.md', from: 0, excerpt: 'Orion telescope', semantic: true },
  ])

  await finder.type('astronomy')
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(searchSemantic).toHaveBeenCalledExactlyOnceWith('astronomy')
  expect(finder.results()).toEqual(['Create “astronomy”', 'Stars'])
  expect(document.querySelector('.fn-section')?.textContent).toBe('Related')

  // Enter creates the new note instead of opening the Related hit.
  finder.press('Enter')
  expect(finder.onCreate).toHaveBeenCalledExactlyOnceWith('astronomy')
  expect(finder.onOpen).not.toHaveBeenCalled()

  // ArrowDown selects the Related hit below Create note.
  finder.press('ArrowDown')
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledWith('Stars.md', 0)

  // When semantic also finds nothing, offers to create the note.
  searchSemantic.mockReturnValue([])
  await finder.type('Paella')
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(finder.results()).toEqual(['Create “Paella”'])
})
