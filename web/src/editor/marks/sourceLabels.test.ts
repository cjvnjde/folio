// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { openEditor } from '../testing/testMount'
import { openNote } from '../testing/testNote'

afterEach(() => vi.useRealTimers())

const words = 'Our model achieves 28.4 BLEU'
const paper = `[arXiv](https://arxiv.org/abs/1 "${words}")`
const entries = [
  { id: 'l', path: 'Trips/Lisbon.md', kind: 'note', hash: '', size: 0, revision: 1 },
] as Entry[]
const label = (host: ParentNode) => host.querySelector<HTMLElement>('.source-label')

it('shows a link with the words of its page as a label', async () => {
  const { view } = await openNote(`It is better ${paper}.\n\nOther`)
  const { dataset, textContent } = label(view.dom)!
  expect(textContent).toBe('arXiv')
  expect(dataset.quote).toBe(words)
  expect(dataset.folioLink).toBe('https://arxiv.org/abs/1#:~:text=Our%20model%20achieves%2028.4%20BLEU')
  // The icon belongs to the label, and moves to the next line with it.
  expect(label(view.dom)!.querySelector('img:not(.cm-widgetBuffer), svg')).not.toBeNull()
})

it('leaves other links as they are', async () => {
  const { view } = await openNote('See [a](https://a.example "The name") and [b](https://b.example).')
  expect(label(view.dom)).toBeNull()
  // Its title showed nowhere before.
  expect(view.dom.querySelector<HTMLElement>('[data-quote]')!.dataset.quote).toBe('The name')
})

it('shows the text of a link in Markdown', async () => {
  const { view, close } = await openEditor(`It is better ${paper}.`, { source: true })
  expect(label(view.dom)).toBeNull()
  expect(view.dom.querySelector('[data-quote]')).toBeNull()
  expect(view.contentDOM.textContent).toContain(words)
  await close()
})

it('shows labels in tables', async () => {
  const { view } = await openNote(
    `| A |\n| --- |\n| Better ${paper} |\n| [a](https://a.example "Name") |\n| [b/A%20b.md](b/A%20b.md "${words}") |`,
  )
  const link = view.dom.querySelector<HTMLAnchorElement>('td a.source-label')!
  expect(link.dataset.quote).toBe(words)
  expect(link.title).toBe('')
  expect(link.href).toBe('https://arxiv.org/abs/1#:~:text=Our%20model%20achieves%2028.4%20BLEU')
  const labels = [...view.dom.querySelectorAll('.source-label')]
  expect(labels.map(({ textContent }) => textContent)).toEqual(['arXiv', 'A b'])
})

it.each([false, true])(
  'names a note whose label is only its address, until the caret is there',
  async (raw) => {
    const link = '[Trips/Old%20town.md](Trips/Old%20town.md "It is warm there in May")'
    const { view, do: run, close } = await openEditor(`Warm ${link}.\n\nEnd`, { revealMarkup: raw })
    const line = () => view.contentDOM.querySelector('.cm-line')!.textContent
    expect(line()).toBe('Warm Old town.')
    await run((view) => {
      view.focus()
      view.dispatch({ selection: { anchor: 'Warm [Tr'.length } })
    })
    expect(line()).toContain('Trips/Old%20town.md')
    await run((view) => view.dispatch({ selection: { anchor: view.state.doc.length } }))
    expect(line()).toBe('Warm Old town.')
    await close()
  },
)

it('tells the place and the words while the mouse rests on a label', async () => {
  const { view, close } = await openEditor(
    `Warm [Lisbon](Trips/Lisbon.md "It is warm there in May") and ${paper}`,
    { entries },
  )
  const [note, page] = view.dom.querySelectorAll<HTMLElement>('.source-label')
  const rest = (on: HTMLElement, x: number) => {
    vi.useFakeTimers()
    on.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x }))
    vi.advanceTimersByTime(500)
    vi.useRealTimers()
    const card = document.querySelector('.source-card')!
    return [card.querySelector('small')!.textContent, card.querySelector('q')!.textContent]
  }
  expect(rest(note, 10)).toEqual(['Trips/Lisbon', 'It is warm there in May'])
  expect(rest(page, 200)).toEqual(['arxiv.org', words])
  await close()
})

it('shows the words at the caret, and opens the page at them', async () => {
  const onLink = vi.fn()
  const { view, host, do: run, close } = await openEditor(`It is better ${paper}.`, { onLink })
  await run((view) => {
    view.focus()
    view.dispatch({ selection: { anchor: 'It is better [ar'.length } })
  })
  const tools = host.querySelector('.folio-link-tools')!
  expect(tools.querySelector('q')!.textContent).toBe(words)
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  await act(async () => tools.querySelector('button')!.click())
  const address = opened.mock.lastCall?.[0] ?? onLink.mock.lastCall?.[0]
  expect(String(address)).toContain('#:~:text=Our%20model')
  expect(view.state.doc.toString()).toContain(`"${words}"`)
  await close()
})
