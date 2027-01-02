// @vitest-environment jsdom
import { redraw } from '../text/reveal'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { renderChart } from '../charts/drawChart'
import { previewTemplate } from '../insert/templateCommands'
import { openNote, settled } from '../testing/testNote'
import type { EditorProps } from '../types'
import { renderVersion } from './render'
import renderCss from './render.css?raw'

vi.mock('../charts/drawChart', () => ({ renderChart: vi.fn() }))
// No page loads here.
vi.mock('../media/htmlPreview', () => ({ htmlPreview: () => document.createElement('iframe') }))

const note = (path: string, revision = 1) =>
  ({ id: path, path, kind: 'note', size: 1, hash: `${path} ${revision}`, revision }) as unknown as Entry
const block = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``

const chart = `| A | B |\n| --- | --- |\n| x | 1 |\n\n${block('folio-chart', 'type: bar')}`
const page = '<p id="out"></p><script>out.textContent = 1</script>'
const all = [
  '---\nstatus: open\n---',
  'Seen %%hidden%% words.[^1]',
  chart,
  block('folio-view', 'layout: list\nfolder: Trips'),
  block('html-embed', page),
  block('ts', 'const a = 1'),
  '[^1]: What it says',
].join('\n\n')

const texts: Record<string, string> = {
  'Trips/Plan.md': all,
  'Trips/Lake.md': 'A lake.',
  'Trips/Hill.md': 'A hill.',
  'Parts.md':
    '# One %%not yet%%\n\nFirst.[^a] 10<sup>2</sup>\n\n# Two[^2]\n\nSecond.\n\n[^a]: Text A\n\n[^2]: Text 2',
}
const entries = [note('Trips/Plan.md'), note('Trips/Lake.md'), note('Parts.md')]
const read = async (id: string) => ({ ...note(id), text: texts[id], threads: [] })
const props = { entries, read, editNote: vi.fn() } as unknown as Partial<EditorProps>

beforeEach(() => {
  vi.mocked(renderChart)
    .mockReset()
    .mockImplementation(async (host, _source, signal, follow) =>
      follow!(
        () => '',
        (table) => host.replaceChildren(JSON.stringify(table)),
        signal,
      ),
    )
})

const rows = (host: Element) =>
  [...host.querySelectorAll('.fr-view li .fr-link')].map((row) => row.textContent)

/** What there is of a note with everything in it, once its view is there. */
async function parts(host: Element) {
  await vi.waitUntil(() => rows(host).length)
  const text = (selector: string) =>
    [...host.querySelectorAll(selector)].map((one) => one.textContent.replace(/\s+/g, ' ').trim())
  return {
    text: text('p, sup, footer'),
    chart: text('.fr-chart'),
    view: rows(host),
    code: text('pre'),
    pages: host.querySelectorAll('iframe').length,
    // Nothing changes another note.
    active: host.querySelectorAll('.fr-view :is(input, .view-new)').length,
  }
}
const drawn = {
  text: ['Seen words.1', '1', '1 What it says', 'What it says'],
  chart: ['{"headers":["A","B"],"rows":[["x","1"]]}'],
  view: ['Lake'],
  code: ['const a = 1'],
  pages: 1,
  active: 0,
}
// The text of an old version can be from anywhen, so its pages don't run.
const old = { ...drawn, code: [page, 'const a = 1'], pages: 0 }

it('draws in a note that another one shows what that note draws itself', async () => {
  const { view } = await openNote('![[Plan]]', props)
  expect(await parts(view.dom.querySelector('.fr-projection')!)).toEqual(drawn)
})

it('draws an old version and the preview of a template without running a page', async () => {
  const doc = { ...note('Trips/Plan.md'), text: all, threads: [] }
  const rest = {
    ...props,
    dark: false,
    pageTitle: () => '',
    onLink() {},
    onTag() {},
  } as unknown as EditorProps
  const host = document.createElement('div')
  const stop = renderVersion(host, { ...rest, doc })
  expect(await parts(host)).toEqual(old)
  stop()

  const preview = document.createElement('div')
  const end = previewTemplate(preview, note('Trips/Plan.md'), { ...rest, doc: { ...doc, id: 'new' } })
  // It is about the note that the text would go to.
  expect(await parts(preview)).toEqual({ ...old, view: ['Lake', 'Plan'] })
  end()
})

it('runs the HTML files that an embedded note shows itself, but none of an old version', async () => {
  const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('<p>Hello</p>'))
  const files = ['a.html', 'b.html', 'c.html'].map((path) => ({ ...note(path), kind: 'asset' as const }))
  const text = '![[a.html]]\n\n![Two](b.html)\n\n<img src="c.html">\n\n| ![[a.html]] |\n| --- |\n| x |'
  const given = {
    ...props,
    entries: [note('Tools.md'), ...files],
    assetURL: async (id: string) => `blob:${id}`,
    read: async (id: string) => ({ ...note(id), text, threads: [] }),
  } as unknown as EditorProps
  const { view } = await openNote('![[Tools]]', given)
  const pages = (host: Element) => [...host.querySelectorAll('iframe')].map((frame) => frame.title)
  await vi.waitFor(() => expect(pages(view.dom)).toEqual(['a.html', 'Two']))
  expect([...view.dom.querySelectorAll('.fr-file')]).toHaveLength(2)

  const host = document.createElement('div')
  const doc = { ...note('Old.md'), text: '![[Tools]]', threads: [] }
  const stop = renderVersion(host, { ...given, doc, onLink() {}, onTag() {} })
  await vi.waitFor(() => expect(host.querySelectorAll('.fr-file')).toHaveLength(4))
  expect(pages(host)).toEqual([])
  stop()
  fetched.mockRestore()
})

it('keeps the place of what is still on its way, and none below the row of a file without a preview', async () => {
  const [, keeping] = /\n([^{}]+)\{\s*min-height: var\(--preview-height/.exec(
    renderCss.replace(/\/\*[^]*?\*\//g, ''),
  )!
  const files = ['Budget.xlsx', 'Backup.zip', 'Data.abc', 'Study.pdf'].map((path) => ({
    ...note(path),
    kind: 'asset' as const,
  }))
  const given = { ...props, entries: files, assetURL: () => new Promise(() => {}) } as unknown as EditorProps
  const { view } = await openNote(files.map(({ path }) => `![](${path})`).join('\n\n'), given)
  await vi.waitFor(() => expect(view.dom.querySelectorAll('.fr-media')).toHaveLength(4))
  const kept = [...view.dom.querySelectorAll('.folio-rendered')].map((block) => block.matches(keeping))
  expect(kept).toEqual([false, false, false, true])
})

it('keeps a view in an embedded note up to date, and leaves the rest of it alone', async () => {
  const { view, update } = await openNote('![[Plan]]', props)
  const shown = view.dom.querySelector('.fr-projection')!
  await vi.waitFor(() => expect(rows(shown)).toEqual(['Lake']))
  const [paragraph] = shown.children
  update({ entries: [...entries, note('Trips/Hill.md')] })
  view.dispatch({ effects: redraw.of(null) })
  await vi.waitFor(() => expect(rows(shown)).toEqual(['Hill', 'Lake']))
  expect(shown.children[0]).toBe(paragraph)
  expect(shown.isConnected).toBe(true)
})

it.each([
  ['one-not-yet', 'One First.a 102 a Text A'],
  ['two2', 'Two2 Second. 2 Text 2'],
])('shows a part of a note with the footnotes that it names, by the anchor %s', async (anchor, expected) => {
  const { view } = await openNote(`![[Parts#${anchor}]]`, props)
  await settled()
  const shown = view.dom.querySelector('.fr-projection')!
  expect(shown.textContent.replace(/\s+/g, ' ').trim()).toBe(expected)
})

it('shows a recording on a line of its own as the note does, and a small one in a line of text', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const text = [
    '![[a.mp3]]\n![[a.mp3]]',
    'words\n![[a.mp3]]\nwords',
    'words ![[a.mp3]]\nwords',
    '![[a.mp3]] ![[a.mp3]]',
  ].join('\n\n')
  const shown = async (markdown: string) => {
    const { view } = await openNote(`${markdown}\n\nafter`, {
      entries: [{ ...note('a.mp3'), kind: 'asset' }, note('Heard.md')],
      assetURL: async () => 'blob:a',
      read: async (id) => ({ ...note(id), text, threads: [] }),
    })
    const players = () => [...view.dom.querySelectorAll('.audio-row, .audio-pill')]
    await vi.waitUntil(() => players().length === 6)
    return players().map((player) => player.className.split(' ')[0])
  }
  const looks = ['audio-row', 'audio-row', 'audio-row', 'audio-pill', 'audio-pill', 'audio-pill']
  expect(await shown(text)).toEqual(looks)
  expect(await shown('![[Heard]]')).toEqual(looks)
})

it('renders aligned blocks and safe inline colors in embedded notes while rejecting unsafe CSS', async () => {
  const text = [
    '<div align="center">',
    '',
    '## Centered title',
    '',
    '</div>',
    '',
    'Some <span style="color:#c43343">red</span>, <mark style="background:#dcebff">blue</mark>, <span style="color:#123456">hex</span>, and <span style="color:red;position:fixed">bad</span> text.',
    '',
    '> [!NOTE] <span style="color:#c43343">Red callout title</span>',
    '> Body line',
  ].join('\n')
  const { view } = await openNote('![[Styled]]', {
    ...props,
    entries: [note('Styled.md')],
    read: async (id) => ({ ...note(id), text, threads: [] }),
  })
  await settled()
  const shown = view.dom.querySelector('.fr-projection')!
  const aligned = shown.querySelector<HTMLElement>('div[data-align="center"]')
  expect(aligned).not.toBeNull()
  expect(aligned!.style.textAlign).toBe('center')
  expect(aligned!.querySelector('h2')?.textContent).toBe('Centered title')

  const spans = [...shown.querySelectorAll<HTMLElement>('span')]
  expect(spans.some((el) => el.classList.contains('folio-ink-red') && el.textContent === 'red')).toBe(true)
  expect(spans.some((el) => el.style.color && el.textContent === 'hex')).toBe(true)
  const bad = spans.find((el) => el.textContent === 'bad')
  expect(bad?.getAttribute('style')).toBeNull()

  const mark = shown.querySelector<HTMLElement>('mark.folio-hl-blue')
  expect(mark?.textContent).toBe('blue')

  const calloutRed = shown.querySelector<HTMLElement>('.callout-label .folio-ink-red')
  expect(calloutRed?.textContent).toBe('Red callout title')
})
