// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Document, Entry } from '../api'
import { compilePrint } from '../editor/render/compile'
import { drawNote } from './draw'

vi.mock('../editor/render/compile', () => ({ compile: vi.fn(), compilePrint: vi.fn() }))

const entry = (path: string) =>
  ({ id: path, path, kind: path.endsWith('.md') ? 'note' : 'asset', size: 9 }) as Entry
const entries = [
  'interview.mp3',
  'trip.mp4',
  'loan.html',
  'data.zip',
  'people.csv',
  'run.py',
  'Other.md',
].map(entry)
const doc = { ...entry('Work/🏔 Plan.md'), text: 'Text', threads: [] } as unknown as Document

const files: Record<string, string> = {}
const read = vi.fn(async (id: string) => ({ ...entry(id), text: 'Inside' }) as Document)
beforeEach(() => {
  vi.stubGlobal('fetch', async (url: string) => new Response(files[url]))
})

async function draw(...parts: string[]) {
  vi.mocked(compilePrint).mockResolvedValueOnce(parts)
  const page = document.createElement('article')
  await drawNote(page, doc, { entries, read, assetURL: async (id) => id }, new AbortController().signal)
  return page
}
const lines = (page: HTMLElement) => [...page.querySelectorAll('.pdf-name')].map((line) => line.textContent)

it('starts with the title, without its icon, and has all parts', async () => {
  const page = await draw('<p>One</p>', '<p>Two</p>')
  expect(page.textContent).toBe('PlanOneTwo')
  expect(page.querySelector('h1')!.textContent).toBe('Plan')
})

it('has the names of what paper can not show', async () => {
  const embeds = ['interview.mp3', 'trip.mp4', 'loan.html', 'data.zip', 'Nowhere.md']
  const page = await draw(embeds.map((path) => `<p><img data-wiki src="${path}"></p>`).join(''))
  expect(lines(page)).toEqual(embeds)
  expect(page.querySelector('audio, video, iframe, a, button')).toBeNull()
})

it('draws inline audio as a compact pill label without extension when unnamed', async () => {
  const page = await draw(
    '<p>Say <img data-wiki src="interview.mp3"> here.</p><p><img data-wiki src="interview.mp3"></p>',
  )
  const badges = [...page.querySelectorAll('.pdf-name')]
  expect(badges.map((el) => [el.classList.contains('is-inline'), el.textContent])).toEqual([
    [true, 'interview'],
    [false, 'interview.mp3'],
  ])
})

it('links to the videos of other sites', async () => {
  const page = await draw('<img alt="A film" src="https://www.youtube.com/watch?v=dQw4w9WgXcQ">')
  expect(lines(page)).toEqual(['A film'])
  expect(page.querySelector('a')!.href).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
})

it('has the rows of a table file, and says when there are more', async () => {
  files['people.csv'] = ['Name,Age', ...Array.from({ length: 1200 }, (_, i) => `P${i},${i}`)].join('\n')
  const page = await draw('<img data-wiki src="people.csv">')
  const rows = page.querySelectorAll('tr')
  expect([rows.length, rows[0].innerHTML, rows[1000].textContent]).toEqual([
    1001,
    '<th>Name</th><th>Age</th>',
    'P999999',
  ])
  expect(page.textContent).toContain('The first 1,000 of 1,200 rows.')
})

it('has the names of files that it can not open', async () => {
  vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')))
  const page = await draw('<img data-wiki src="people.csv"><img data-wiki src="run.py" alt="The script">')
  expect(lines(page)).toEqual(['people.csv', 'The script'])
})

it('has the text of another note, and only its name where notes contain each other', async () => {
  vi.mocked(compilePrint).mockImplementation(async () => ['<p>Inside</p><img data-wiki src="Other">'])
  const page = await draw('<img data-wiki src="Other">')
  expect(page.textContent).toContain('Inside')
  expect(lines(page)).toEqual(['Other'])
})

it('has the lines of a view with a mistake', async () => {
  const json = JSON.stringify({ source: 'source: nothing' })
  const page = await draw(`<span data-fence="drawn-view">${json.replaceAll('"', '&quot;')}</span>`)
  expect(page.querySelector('pre')!.textContent).toBe('source: nothing')
})

it('leaves the note of a view out of its rows, also where that note is part of another one', async () => {
  const json = JSON.stringify({ source: 'layout: list' }).replaceAll('"', '&quot;')
  vi.mocked(compilePrint).mockImplementation(async () => [`<span data-fence="drawn-view">${json}</span>`])
  const plan = { ...entry('Work/🏔 Plan.md'), id: doc.id }
  const page = document.createElement('article')
  vi.mocked(compilePrint).mockResolvedValueOnce(['<img data-wiki src="Other">'])
  const source = { entries: [...entries, plan], read, assetURL: async (id: string) => id }
  await drawNote(page, doc, source, new AbortController().signal)
  expect([...page.querySelectorAll('.view-rows li')].map((row) => row.textContent)).toEqual(['🏔 Plan'])
})
