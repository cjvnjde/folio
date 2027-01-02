// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { compile } from '../../editor/render/compile'
import { renderChart } from '../../editor/charts/drawChart'
import { renderView } from '../../editor/views/drawView'
import { whiteboard } from '../../editor/whiteboard/whiteboard'
import '../../ui/testingDom'
import { DrawnAnswer, type Around } from './drawAnswer'
import { file } from '../testing'

vi.mock('../../editor/render/compile', () => ({ limits: {}, compile: vi.fn() }))
vi.mock('../../editor/charts/drawChart', () => ({ renderChart: vi.fn() }))
vi.mock('../../editor/views/drawView', () => ({ renderView: vi.fn() }))
vi.mock('../../editor/whiteboard/whiteboard', () => ({ whiteboard: vi.fn() }))

const settle = () => new Promise((done) => setTimeout(done))

beforeEach(() => {
  vi.mocked(compile)
    .mockReset()
    .mockImplementation(async (kind, source) => {
      if (source === 'broken') throw new Error('No')
      return kind === 'mermaid' ? `<svg viewBox="0 0 9 9">${source}</svg>` : `<b>${source}</b>`
    })
  vi.mocked(renderChart)
    .mockReset()
    .mockImplementation(async (host) => host.replaceChildren('chart'))
  vi.mocked(renderView).mockReset()
  URL.createObjectURL = vi.fn(() => 'blob:x')
  URL.revokeObjectURL = vi.fn()
})

const around = (fields: Partial<Around> = {}): Around => ({
  doc: { id: 'page', path: 'Trips/Page.md' },
  dark: false,
  entries: [],
  read: vi.fn(),
  assetURL: vi.fn(async (id) => `/files/${id}`),
  onLink: vi.fn(),
  onTag: vi.fn(),
  onError: vi.fn(),
  ...fields,
})

function answer(fields?: Partial<Around>) {
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  const drawn = DrawnAnswer.in(host)
  drawn.follow(around(fields))
  return { host, drawn }
}

function partial(text: string) {
  const { host, drawn } = answer()
  drawn.show(text, true)
  return host.textContent.trim()
}

it.each([
  [
    'a source',
    'Calm [Berg (2019)](a/Berg%20one.pdf#page=1 "At two lakes (B, C), \\"calm\\" [here]") until ten.',
  ],
  [
    'a source with backslashes',
    'Calm [Berg (2019)](https://b.org/x \\"At two lakes (B, C), \\"calm\\" [here]\\") until ten, [Lind](a.pdf \\"late\\").',
  ],
  [
    'a cell',
    '| Paper | Calm |\n| --- | --- |\n| Berg | early [Berg](a%20b.pdf "At two lakes") |\n| Lind | late |',
  ],
  ['two links', 'First [A](a.pdf "one"), then **[B](https://b.org/x_(y))** and [C](<c d.pdf>).'],
  ['a picture', 'Look: ![A lake](https://x.org/a%20b.png "Lake") nice.'],
  ['links of notes', 'See [[Alpine escape|the trip]], [[Plan#goals]] and ![[lake.png]].'],
])('shows only the name of %s at any moment', (_, text) => {
  // The name in brackets can turn out to be ordinary text, so it stays until the next character.
  const raw = /\]\(|\[\[|%20|"|<|\[[^\]]*$/
  const seen = Array.from(text, (_, i) => partial(text.slice(0, i + 1)))
  expect(seen.filter((text) => raw.test(text))).toEqual([])
})

it.each([
  ['The interval [0, 1) is half open', 'The interval [0, 1) is half open'],
  ['As [1] says, and [A](my file.pdf) too', 'As [1] says, and [A](my file.pdf) too'],
  ['Use `a[0](b` and `[[ -f x`', 'Use a[0](b and [[ -f x'],
  ['```js\na[0](b "c', 'a[0](b "c'],
])('leaves brackets alone that begin no link: %s', (text, expected) => {
  expect(partial(text)).toBe(expected)
})

it.each([
  'So $\\frac{a}{b}$ holds',
  'So $x$ holds',
  'So \\(x_1\\) holds',
  'So\n\n$$\nE = mc^2\n$$\n\nholds',
  'So\n\n\\[\nE = mc^2\n\\]\n\nholds',
  'So ==marked== and <kbd>K</kbd>',
  '> [!NOTE] Title\n> Text[^1]',
])('never shows the marks of what is still being written: %j', (text) => {
  const seen = Array.from(text, (_, i) => partial(text.slice(0, i + 1)))
  expect(seen.filter((text) => /[$\\=[\]<>^]/.test(text))).toEqual([])
})

it('leads to other chats, and draws one with an "@" as the owner sees it', () => {
  const { host, drawn } = answer()
  drawn.show('As in @[Slow films](/chat/a-1), or [Bread](/n/n-1#chat-b-2).')
  expect(host.textContent.trim()).toBe('As in @Slow films, or Bread.')
  const links = [...host.querySelectorAll('a')]
  expect(links.map((link) => [link.className, link.getAttribute('href'), link.dataset.note])).toEqual([
    ['ai-mention', '/chat/a-1', undefined],
    ['', '/n/n-1#chat-b-2', undefined],
  ])
})

it('marks a highlight with an equation before its end is there', () => {
  for (const end of ['', '=', '==']) expect(partial('So ==a = b' + end)).toBe('So a = b')
})

it('keeps money while it is written', () => {
  expect(partial('It costs $5 and')).toBe('It costs $5 and')
  expect(partial('It costs $5 and $6')).toBe('It costs $5 and $6')
})

const chart = '| A | B |\n| --- | --- |\n| x | 1 |\n\n```folio-chart\ntype: bar\n```'

it('draws a chart once, as soon as all of it is there, and keeps it in the finished answer', async () => {
  const { host, drawn } = answer()
  drawn.show(chart.slice(0, -5), true)
  expect(host.querySelector('.ai-making')!.textContent).toBe('Making a chart…')
  expect(host.textContent).not.toContain('type')
  drawn.show(chart, true)
  await settle()
  const block = host.querySelector('.fr-widget.fr-chart')!
  expect(block.textContent).toBe('chart')
  expect(host.querySelector('.ai-making')).toBeNull()
  drawn.show(chart + '\n\nMore [here](https://x.org).', true)
  expect(host.querySelector('.fr-chart')).toBe(block)

  drawn.leave()
  const { host: finished, drawn: next } = answer()
  expect(next).toBe(drawn)
  next.show(chart + '\n\nMore [here](https://x.org).')
  await settle()
  expect(finished.querySelector('.fr-chart')).toBe(block)
  expect(finished.querySelector('a')!.href).toBe('https://x.org/')
  expect(renderChart).toHaveBeenCalledOnce()
  expect(vi.mocked(renderChart).mock.lastCall![2].aborted).toBe(false)
  next.stop()
  expect(vi.mocked(renderChart).mock.lastCall![2].aborted).toBe(true)
})

it('ends an answer that goes away before it is finished', async () => {
  const { drawn } = answer()
  drawn.show(chart, true)
  await settle()
  drawn.leave()
  await settle()
  expect(vi.mocked(renderChart).mock.lastCall![2].aborted).toBe(true)
  expect(answer().drawn).not.toBe(drawn)
})

it('draws formulas and diagrams, and shows the source of those that are wrong', async () => {
  const { host, drawn } = answer()
  drawn.show('So $x$, $broken$.\n\n```mermaid\nflowchart TD\n```\n\n```mermaid\nbroken\n```')
  // The first formula loads the styles of KaTeX.
  await vi.waitFor(() => expect(host.querySelector('.fr-inlineMath b')!.textContent).toBe('x'))
  expect(host.querySelector('.fr-inlineMath > code')!.textContent).toBe('broken')
  expect(host.querySelectorAll('.fr-mermaid img')).toHaveLength(1)
  expect(host.querySelector('.fr-mermaid pre')!.textContent).toBe('broken')
  expect(host.querySelector('.fr-error')).toBeNull()
})

it('draws only diagrams again in another theme', async () => {
  const { host, drawn } = answer()
  drawn.show('$x$\n\n```mermaid\nflowchart TD\n```')
  await settle()
  const block = host.querySelector('.fr-mermaid')
  vi.mocked(compile).mockClear()
  drawn.follow(around({ dark: true }))
  await settle()
  expect(vi.mocked(compile).mock.calls.map(([kind, , , dark]) => [kind, dark])).toEqual([['mermaid', true]])
  expect(host.querySelector('.fr-mermaid')).toBe(block)
})

it('shows a diagram in the latest theme, whichever drawing is there first', async () => {
  const done: Record<string, (svg: string) => void> = {}
  vi.mocked(compile).mockImplementation(
    (_, __, ___, dark) => new Promise<never>((resolve) => (done[String(dark)] = resolve as () => void)),
  )
  const blobs: Blob[] = []
  URL.createObjectURL = vi.fn((blob) => `blob:${blobs.push(blob as Blob)}`)
  const { host, drawn } = answer()
  drawn.show('```mermaid\nflowchart TD\n```')
  drawn.follow(around({ dark: true }))
  done.true('<svg viewBox="0 0 9 9">dark</svg>')
  await settle()
  done.false('<svg viewBox="0 0 9 9">light</svg>')
  await settle()
  const shown = Number(host.querySelector('.fr-mermaid img')!.getAttribute('src')!.replace('blob:', ''))
  expect(await blobs[shown - 1].text()).toContain('dark')
})

it('shows callouts, tasks, highlights and code as a note does', async () => {
  const { host, drawn } = answer()
  drawn.show('> [!TIP] Rest\n> Often\n\n- [x] Pack\n\n==Yes==\n\n```js\nconst a = 1\n```')
  await settle()
  expect(host.querySelector('.callout-tip .callout-label')!.textContent).toBe('Rest')
  expect(host.querySelector<HTMLInputElement>('.folio-task')).toMatchObject({ checked: true, disabled: true })
  expect(host.querySelector('mark')!.textContent).toBe('Yes')
  expect(host.querySelector('pre button')!.ariaLabel).toBe('Copy code')
  expect(host.querySelector('pre code')!.textContent).toBe('const a = 1')
  await vi.waitFor(() => expect(host.querySelector('pre .tok-keyword')!.textContent).toBe('const'))
})

it('shows notes in a view, without a way to change them', async () => {
  const { host, drawn } = answer()
  drawn.show('```folio-view\nsource: tasks\n```')
  const [body, source, props] = vi.mocked(renderView).mock.lastCall!
  expect(host.querySelector('.fr-view')!.firstChild).toBe(body)
  expect(source).toBe('source: tasks')
  expect(props).not.toHaveProperty('editNote')
  expect(props).not.toHaveProperty('createNote')
})

it('starts a page only once the answer is finished', () => {
  const { host, drawn } = answer()
  const text = '```html-embed\n<button>1</button>\n```\n\nThere'
  drawn.show(text, true)
  expect(host.querySelector('iframe')).toBeNull()
  expect(host.textContent.trim()).toBe('Making a page…There')
  drawn.show(text)
  expect(host.querySelector('.fr-interactive iframe')).not.toBeNull()
})

it('shows the pictures of the vault once they are there, and only the name until then', async () => {
  const text = 'Look:\n\n![A lake](lake.png)'
  const { host, drawn } = answer()
  drawn.show(text)
  await settle()
  expect(host.querySelector('img')).toBeNull()
  expect(host.querySelector('.ai-gone')!.textContent).toBe('A lake')
  const lake: Entry = file('Trips/lake.png', { id: 'lake', kind: 'asset' })
  drawn.follow(around({ entries: [lake] }))
  await settle()
  expect(host.querySelector('.fr-picture img')!.getAttribute('src')).toBe('/files/lake')
  const picture = host.querySelector('img')
  drawn.follow(around({ entries: [lake, file('Other.md')] }))
  await settle()
  expect(host.querySelector('img')).toBe(picture)
})

it('shows a canvas with the button that fits it, and none that opens the editor', async () => {
  vi.mocked(whiteboard).mockImplementation(async (host, _, { showTools }) => {
    host.replaceChildren('canvas')
    showTools!('canvas', document.createElement('button'))
  })
  const { host, drawn } = answer({ entries: [file('Plan.excalidraw', { id: 'plan', kind: 'asset' })] })
  drawn.show('![[Plan.excalidraw]]')
  await settle()
  expect(host.querySelectorAll('[aria-label="Canvas actions"] button')).toHaveLength(1)
  expect(vi.mocked(whiteboard).mock.lastCall![2]).not.toHaveProperty('editEmbed')
  expect(host.textContent).toContain('canvas')
})

it('never loads an address of Folio, or one with a password, as a picture', async () => {
  const { host, drawn } = answer()
  drawn.show(`![a](${location.origin}/api/x) ![b](https://x.org/b.png) ![c](https://me:pass@x.org/c.png)`)
  await settle()
  const sources = [...host.querySelectorAll('img')].map((image) => image.getAttribute('src'))
  expect(sources).toEqual(['https://x.org/b.png'])
})

it('renders inline audio pills, table pills, vault-root paths, standalone players, and remote audio in answers', async () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  onTestFinished(() => {
    pause.mockRestore()
    load.mockRestore()
  })
  const entries: Entry[] = [
    file('Trips/assets/scramble.mp3', { id: 'scramble', kind: 'asset' }),
    file('Trips/assets/memo.m4a', { id: 'memo', kind: 'asset' }),
  ]
  const { host, drawn } = answer({ entries })
  await act(async () => {
    drawn.show(
      [
        "/'skræm.bəl/ ![[scramble.mp3]] · *verb*",
        'Root path: ![scramble](Trips/assets/scramble.mp3) inline.',
        '| Word | Audio |\n| --- | --- |\n| scramble | ![[scramble.mp3]] |',
        '![[memo.m4a]]',
        'Remote ![bonjour](https://audio.example/bonjour.mp3) clip.',
        '![](https://audio.example/talk.mp3)',
      ].join('\n\n'),
    )
    await settle()
  })
  const players = [...host.querySelectorAll('.audio-pill, .audio-row')].map((el) => [
    el.className.split(' ')[0],
    el.closest('.fr-widget')?.classList.contains('fr-inlineAudio') ?? false,
    el.querySelector('audio')?.getAttribute('src'),
  ])
  expect(players).toEqual([
    ['audio-pill', true, '/files/scramble'],
    ['audio-pill', true, '/files/scramble'],
    ['audio-pill', true, '/files/scramble'],
    ['audio-row', false, '/files/memo'],
    ['audio-pill', true, 'https://audio.example/bonjour.mp3'],
    ['audio-row', false, 'https://audio.example/talk.mp3'],
  ])
  expect(host.querySelectorAll('img')).toHaveLength(0)
  await act(async () => {
    drawn.stop()
    await settle()
  })
})
