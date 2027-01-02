// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Source } from '../../api'
import { render } from '../../ui/testingDom'
import { Messages } from '../answer/Messages'
import { file, note, workspace } from '../testing'

const answer =
  'Slow films calm [Site](https://www.site.example/a?b=1 "They *really* calm  people"), so I noted it [Films](Films/Slow%20ones.md "Stalker is slow"). See [this](https://site.example).'
const sources: Source[] = [
  {
    url: 'https://www.site.example/a?b=1',
    quote: 'They *really* calm people',
    check: 'found',
    title: 'On films',
    icon: true,
  },
  { url: 'Films/Slow%20ones.md', quote: 'Stalker is slow', check: 'missing', title: 'Films/Slow ones' },
]

const scan = file('Films/Scan.pdf', { id: 'scan', kind: 'asset' })
const subs = file('Films/Movie.srt', { id: 'subs', kind: 'asset' })

async function show(text: string, sources?: Source[]) {
  const doc = note('hello')
  const { options } = workspace(doc, [
    doc,
    { ...note(''), id: 'films', path: 'Films/Slow ones.md' },
    scan,
    subs,
  ])
  const items = [{ id: 'a', author: 'ai' as const, text, sources, at: '' }]
  return render(<Messages chat {...{ doc, options, items }} />)
}

afterEach(() => vi.useRealTimers())

const move = (on: Element, x: number) =>
  act(() => {
    on.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 5 }))
    vi.advanceTimersByTime(1000)
  })
const card = () => document.querySelector('.source-card')

it('makes labels of cited pages and notes', async () => {
  vi.useFakeTimers()
  const { host } = await show(answer, sources)
  const [site, films] = host.querySelectorAll<HTMLAnchorElement>('a.source-label')
  expect(host.querySelectorAll('a')).toHaveLength(3)
  expect(site.href).toBe('https://www.site.example/a?b=1#:~:text=They%20really%20calm%20people')
  expect(site.target).toBe('_blank')
  expect(site.title).toBe('')
  expect(site.textContent).toBe('Site')
  expect(site.querySelector('img')!.getAttribute('src')).toBe('/api/ai/icons/www.site.example')
  expect(films.getAttribute('href')).toBe('/n/films')
  expect(films.querySelector('svg')).not.toBeNull()
  expect([site, films].map((link) => link.hasAttribute('data-missing'))).toEqual([false, true])

  move(site, 5)
  expect(card()!.textContent).toBe('site.exampleOn filmsThey really calm people')
  move(host.querySelector('p')!, 50)
  expect(card()).toBeNull()
  move(films, 90)
  expect(card()!.textContent).toBe(
    'Films/Slow onesStalker is slowThese words are not there. Check this source yourself.',
  )
})

it('names a note that the assistant calls by its address', async () => {
  const { host } = await show('Slow [Films/Slow%20ones.md](Films/Slow%20ones.md "Stalker is slow").', sources)
  const label = host.querySelector('a.source-label')!
  expect(label.textContent).toBe('Slow ones')
  act(() => (label as HTMLElement).focus())
  expect(card()!.textContent).toContain('Films/Slow onesStalker is slow')
})

it('opens a PDF at the page with the words', async () => {
  const cited =
    'They calm [Paper](https://site.example/a.pdf "it is slow") and [Scan](Films/Scan.pdf#page=9 "so slow").'
  const { host } = await show(cited, [
    { url: 'https://site.example/a.pdf', quote: 'it is slow', check: 'found', page: 4 },
    { url: 'Films/Scan.pdf#page=9', quote: 'so slow', check: 'found', title: 'Films/Scan.pdf', page: 2 },
  ])
  const [paper, scan] = host.querySelectorAll<HTMLAnchorElement>('a.source-label')
  expect(paper.href).toBe('https://site.example/a.pdf#page=4')
  expect(scan.getAttribute('href')).toBe('/n/scan#page=2')
  act(() => scan.focus())
  expect(card()!.textContent).toBe('Films/Scan.pdf, page 2so slow')
})

it('opens a text file or note at the line with the words, keeping a heading anchor', async () => {
  const cited =
    'In [Movie.srt](Films/Movie.srt "forged in the crucible") and [Slow](Films/Slow%20ones.md#Best "Stalker is slow").'
  const { host } = await show(cited, [
    {
      url: 'Films/Movie.srt',
      quote: 'forged in the crucible',
      check: 'found',
      title: 'Films/Movie.srt',
      line: 408,
    },
    {
      url: 'Films/Slow%20ones.md#Best',
      quote: 'Stalker is slow',
      check: 'found',
      title: 'Films/Slow ones',
      line: 2,
    },
  ])
  const [movie, slow] = host.querySelectorAll<HTMLAnchorElement>('a.source-label')
  expect(movie.getAttribute('href')).toBe('/n/subs#line=408')
  expect(slow.getAttribute('href')).toBe('/n/films#Best')
  act(() => movie.focus())
  expect(card()!.textContent).toBe('Films/Movie.srt, line 408forged in the crucible')
})

it('shows the card of a label with the keyboard, and only one of them', async () => {
  const { host } = await show(answer, sources)
  const films = host.querySelectorAll<HTMLAnchorElement>('a.source-label')[1]
  expect(films.matches('.ai-markdown a[data-preview]')).toBe(true)
  act(() => films.focus())
  expect(card()!.textContent).toContain('Stalker is slow')
  act(() => films.blur())
  expect(card()).toBeNull()
})

it('shows what is cited without a check, as in a comment', async () => {
  vi.useFakeTimers()
  const { host } = await show(answer)
  const [site, films] = host.querySelectorAll('a.source-label')
  expect(host.querySelector('.source-label img')).toBeNull()
  move(films, 5)
  expect(card()!.textContent).toBe('Films/Slow onesStalker is slow')
  move(site, 50)
  expect(card()!.textContent).toBe('site.exampleThey really calm people')
})

it('keeps the card with the link after a tap', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('coarse') || query.includes('hover: none'),
    addEventListener() {},
    removeEventListener() {},
  }))
  const { host } = await show(answer, sources)
  const tap = new MouseEvent('click', { bubbles: true, cancelable: true })
  await act(() => host.querySelector('a.source-label')!.dispatchEvent(tap))
  expect(tap.defaultPrevented).toBe(true)
  expect(card()!.querySelector('a')!.href).toContain('https://www.site.example/a?b=1#:~:text=')
  await act(() => host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(card()).toBeNull()
  vi.unstubAllGlobals()
})

it('marks unsupported quotes distinctly and shows a calm warning note in the source card', async () => {
  vi.useFakeTimers()
  const { host } = await show('OCR ships in Q3 [Roadmap](Projects/Roadmap.md "explored OCR for Q3").', [
    {
      url: 'Projects/Roadmap.md',
      quote: 'explored OCR for Q3',
      check: 'unsupported',
      title: 'Projects/Roadmap',
    },
  ])
  const label = host.querySelector<HTMLAnchorElement>('a.source-label')!
  expect(label.hasAttribute('data-unsupported')).toBe(true)
  expect(label.hasAttribute('data-missing')).toBe(false)
  move(label, 10)
  const noteEl = card()!.querySelector('em')!
  expect(noteEl.hasAttribute('data-warn')).toBe(true)
  expect(noteEl.textContent).toBe('The words are there, but they may not support this claim.')
})
