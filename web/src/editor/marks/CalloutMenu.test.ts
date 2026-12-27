// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { describe, expect, it, vi } from 'vitest'
import { markup, type Context } from '../render/markup'
import { composing } from '../text/presentation'
import { openNote, settled } from '../testing/testNote'

const lines = (root: HTMLElement) => [...root.querySelectorAll('.cm-line')].map((line) => line.textContent)

describe('a callout in the note', () => {
  it('shows its title, or else the name of its type', async () => {
    const { view } = await openNote('> [!NOTE] Pack *light*\n> text\n\n> [!recipe]\n> text')
    expect(lines(view.contentDOM)).toEqual(['Pack light', 'text', '', 'recipe', 'text'])
    expect(view.contentDOM.querySelectorAll('.callout-icon svg')).toHaveLength(2)
    expect(view.contentDOM.querySelector('.callout-label')?.textContent).toBe('Pack light')
  })
  it('shows the name faintly while the caret is there, and drops it for a composed title', async () => {
    const { view } = await openNote('> [!NOTE]\n> text')
    const name = () => view.contentDOM.querySelector('.callout-name')?.parentElement
    expect(name()?.className).toBe('callout-label')
    view.focus()
    view.dispatch({ selection: { anchor: 9 } })
    await settled()
    expect(name()?.className).toBe('callout-label is-faint')
    view.dispatch({ effects: composing.of(true) })
    view.dispatch({ changes: { from: 9, insert: 'に' }, userEvent: 'input.type.compose' })
    expect(name()).toBeUndefined()
  })
  it('stays as it is written in Source', async () => {
    const { view } = await openNote('> [!NOTE] Pack\n> text', { source: true })
    expect(lines(view.contentDOM)).toEqual(['> [!NOTE] Pack', '> text'])
  })
})

describe('the icon of a callout', () => {
  async function open(text: string) {
    const note = await openNote(text)
    const button = () => note.view.contentDOM.querySelector<HTMLElement>('.callout-icon')!
    const items = () => [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
    const press = async (element: HTMLElement, shown: number) => {
      element.click()
      await vi.waitFor(() => expect(items()).toHaveLength(shown))
    }
    return { ...note, button, items, press }
  }
  it('lists the types and changes only the name', async () => {
    const { button, items, press, text, view } = await open('> [!Tip] Pack\r\n> text')
    await press(button(), 5)
    expect(items().map((item) => item.textContent)).toEqual(['Note', 'Tip', 'Important', 'Warning', 'Error'])
    expect(items().map((item) => item.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
    ])
    await press(items()[4], 0)
    expect(text()).toBe('> [!ERROR] Pack\r\n> text')
    undo(view)
    expect(text()).toBe('> [!Tip] Pack\r\n> text')
  })
  it('closes the list on a second press', async () => {
    const { button, press } = await open('> [!NOTE]')
    await press(button(), 5)
    expect(button().getAttribute('aria-expanded')).toBe('true')
    await press(button(), 0)
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })
})

describe('a callout in shown Markdown', () => {
  function shown(html: string) {
    const host = document.createElement('div')
    markup(host, html, { entries: [], path: 'Note.md' } as unknown as Context, true)
    const label = host.querySelector('.callout-label')!
    return {
      label: label.textContent,
      icon: !!label.querySelector('svg'),
      text: host.textContent,
      label_: label,
    }
  }
  it.each([
    ['<p>[!NOTE] My <strong>own</strong> title<br>text</p>', 'My own title', 'My own titletext'],
    ['<p>[!NOTE] Title\ntext</p>', 'Title', 'Titletext'],
    ['<p>[!NOTE]<br>text</p><p>more</p>', 'NOTE', 'NOTEtextmore'],
    ['<p>[!NOTE]</p><p>text</p>', 'NOTE', 'NOTEtext'],
  ])('reads %j', (html, label, text) => {
    expect(shown(`<blockquote>${html}</blockquote>`)).toMatchObject({ label, icon: true, text })
  })
})
